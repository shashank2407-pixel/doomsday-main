import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import sharp from 'sharp';
import { env } from '../config/env';
import { pool } from '../db/pool';

export interface StoredR1ImagePair {
  fullAssetId: string;
  thumbnailAssetId: string;
  widthPx: number;
  heightPx: number;
  fullBytes: number;
  thumbBytes: number;
}

/**
 * Validates raw image bytes via Sharp, strips all metadata/EXIF, writes both a full-resolution
 * WebP and a lightweight 384px gallery thumbnail WebP to UPLOAD_ROOT/private/r1-generated,
 * and registers both records in uploaded_assets (never storing large binaries in Postgres).
 */
export async function ingestRound1GeneratedImage(params: {
  rawBuffer: Buffer;
  uploadedBy: string;
  teamId: string;
}): Promise<StoredR1ImagePair> {
  if (!params.rawBuffer || params.rawBuffer.byteLength === 0) {
    throw Object.assign(new Error('Image payload was empty.'), {
      statusCode: 502,
      code: 'EMPTY_IMAGE_PAYLOAD',
    });
  }

  let fullPipeline: { data: Buffer; info: sharp.OutputInfo };
  let thumbPipeline: { data: Buffer; info: sharp.OutputInfo };

  try {
    const baseImg = sharp(params.rawBuffer, { failOn: 'truncated', limitInputPixels: 40_000_000 });
    const meta = await baseImg.metadata();
    if (!meta.width || !meta.height) {
      throw new Error('Corrupt or unsupported image dimensions');
    }

    fullPipeline = await sharp(params.rawBuffer, { limitInputPixels: 40_000_000 })
      .rotate()
      .resize({ width: 1536, height: 1536, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 88 })
      .toBuffer({ resolveWithObject: true });

    thumbPipeline = await sharp(params.rawBuffer, { limitInputPixels: 40_000_000 })
      .rotate()
      .resize({ width: 384, height: 384, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 78 })
      .toBuffer({ resolveWithObject: true });
  } catch (err: any) {
    throw Object.assign(new Error(`Invalid or corrupted generated image output: ${err?.message || 'decode failed'}`), {
      statusCode: 502,
      code: 'IMAGE_DECODE_FAILED',
    });
  }

  const subDir = path.join('private', 'r1-generated', params.teamId);
  const absDir = path.join(env.UPLOAD_ROOT, subDir);
  await fs.mkdir(absDir, { recursive: true });

  const baseId = crypto.randomUUID();
  const fullName = `${baseId}-full.webp`;
  const thumbName = `${baseId}-thumb.webp`;
  const fullRel = path.join(subDir, fullName).replace(/\\/g, '/');
  const thumbRel = path.join(subDir, thumbName).replace(/\\/g, '/');
  const fullAbs = path.join(env.UPLOAD_ROOT, fullRel);
  const thumbAbs = path.join(env.UPLOAD_ROOT, thumbRel);

  await Promise.all([
    fs.writeFile(fullAbs, fullPipeline.data),
    fs.writeFile(thumbAbs, thumbPipeline.data),
  ]);

  const fullSha = crypto.createHash('sha256').update(fullPipeline.data).digest('hex');
  const thumbSha = crypto.createHash('sha256').update(thumbPipeline.data).digest('hex');

  try {
    const [fullRes, thumbRes] = await Promise.all([
      pool.query<{ id: string }>(
        `INSERT INTO uploaded_assets
           (asset_type, visibility, storage_rel_path, mime_type, file_size_bytes, sha256_hex, width_px, height_px, exif_stripped, uploaded_by)
         VALUES ('IMAGE', 'PRIVATE', $1, 'image/webp', $2, $3, $4, $5, TRUE, $6)
         RETURNING id`,
        [fullRel, fullPipeline.info.size, fullSha, fullPipeline.info.width, fullPipeline.info.height, params.uploadedBy]
      ),
      pool.query<{ id: string }>(
        `INSERT INTO uploaded_assets
           (asset_type, visibility, storage_rel_path, mime_type, file_size_bytes, sha256_hex, width_px, height_px, exif_stripped, uploaded_by)
         VALUES ('IMAGE', 'PRIVATE', $1, 'image/webp', $2, $3, $4, $5, TRUE, $6)
         RETURNING id`,
        [thumbRel, thumbPipeline.info.size, thumbSha, thumbPipeline.info.width, thumbPipeline.info.height, params.uploadedBy]
      ),
    ]);

    return {
      fullAssetId: fullRes.rows[0].id,
      thumbnailAssetId: thumbRes.rows[0].id,
      widthPx: fullPipeline.info.width,
      heightPx: fullPipeline.info.height,
      fullBytes: fullPipeline.info.size,
      thumbBytes: thumbPipeline.info.size,
    };
  } catch (err) {
    await Promise.all([fs.unlink(fullAbs).catch(() => {}), fs.unlink(thumbAbs).catch(() => {})]);
    throw err;
  }
}

/**
 * Reads an internal private asset directly from UPLOAD_ROOT (scaled cleanly for AI multimodal inspection).
 */
export async function readAssetForAiInspection(assetId: string): Promise<{ mimeType: string; base64: string } | null> {
  const { rows } = await pool.query<{ storage_rel_path: string; mime_type: string }>(
    `SELECT storage_rel_path, mime_type FROM uploaded_assets WHERE id = $1`,
    [assetId]
  );
  if (rows.length === 0) return null;

  const absPath = path.resolve(env.UPLOAD_ROOT, rows[0].storage_rel_path);
  if (!absPath.startsWith(path.resolve(env.UPLOAD_ROOT))) return null;

  try {
    const raw = await fs.readFile(absPath);
    // Keep multimodal inspection payload crisp & fast (< 768px WebP)
    const resized = await sharp(raw)
      .resize({ width: 768, height: 768, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
    return {
      mimeType: 'image/webp',
      base64: resized.toString('base64'),
    };
  } catch {
    return null;
  }
}
