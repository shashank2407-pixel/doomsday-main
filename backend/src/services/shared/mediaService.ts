import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import sharp from 'sharp';
import { pool } from '../../db/pool';
import { env } from '../../config/env';

const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const ALLOWED_AUDIO_MIMES = new Set(['audio/mpeg', 'audio/mp3', 'audio/ogg', 'audio/wav', 'audio/webm']);

export async function ingestSanitizedImage(params: {
  buffer: Buffer;
  originalMime: string;
  assetType: 'IMAGE' | 'OVERLAY' | 'PORTRAIT';
  visibility: 'PUBLIC' | 'PRIVATE';
  subfolder: string;
  uploadedBy: string;
}) {
  if (!ALLOWED_IMAGE_MIMES.has(params.originalMime)) {
    throw Object.assign(new Error('Unsupported image MIME type.'), { statusCode: 400, code: 'INVALID_FILE_TYPE' });
  }

  // Strip ALL EXIF/IPTC/XMP metadata & encode identically in sRGB WebP
  const processed = await sharp(params.buffer)
    .rotate()
    .toColourspace('srgb')
    .webp({ quality: 92 })
    .toBuffer({ resolveWithObject: true });

  const sha256Hex = crypto.createHash('sha256').update(processed.data).digest('hex');
  const opaqueFileName = `${crypto.randomUUID()}.webp`;
  const relPath = path.posix.join(params.visibility.toLowerCase(), params.subfolder, opaqueFileName);
  const absPath = path.resolve(env.UPLOAD_ROOT, relPath);

  await fs.mkdir(path.dirname(absPath), { recursive: true });
  await fs.writeFile(absPath, processed.data);

  const { rows } = await pool.query(
    `INSERT INTO uploaded_assets
      (asset_type, visibility, storage_rel_path, mime_type, file_size_bytes, sha256_hex, width_px, height_px, exif_stripped, uploaded_by)
     VALUES ($1,$2,$3,'image/webp',$4,$5,$6,$7,TRUE,$8)
     RETURNING id, storage_rel_path, width_px, height_px, sha256_hex, visibility`,
    [params.assetType, params.visibility, relPath, processed.info.size, sha256Hex, processed.info.width, processed.info.height, params.uploadedBy]
  );
  return rows[0];
}

export async function ingestRawBufferImage(params: {
  buffer: Buffer;
  subfolder: string;
  uploadedBy: string | null;
}) {
  const processed = await sharp(params.buffer)
    .toColourspace('srgb')
    .webp({ quality: 92 })
    .toBuffer({ resolveWithObject: true });

  const sha256Hex = crypto.createHash('sha256').update(processed.data).digest('hex');
  const opaqueFileName = `${crypto.randomUUID()}.webp`;
  const relPath = path.posix.join('private', params.subfolder, opaqueFileName);
  const absPath = path.resolve(env.UPLOAD_ROOT, relPath);

  await fs.mkdir(path.dirname(absPath), { recursive: true });
  await fs.writeFile(absPath, processed.data);

  const { rows } = await pool.query(
    `INSERT INTO uploaded_assets
      (asset_type, visibility, storage_rel_path, mime_type, file_size_bytes, sha256_hex, width_px, height_px, exif_stripped, uploaded_by)
     VALUES ('IMAGE','PRIVATE',$1,'image/webp',$2,$3,$4,$5,TRUE,$6)
     RETURNING id, storage_rel_path`,
    [relPath, processed.info.size, sha256Hex, processed.info.width, processed.info.height, params.uploadedBy]
  );
  return rows[0];
}

export async function ingestAudioClip(params: {
  buffer: Buffer;
  originalMime: string;
  subfolder: string;
  uploadedBy: string;
}) {
  if (!ALLOWED_AUDIO_MIMES.has(params.originalMime)) {
    throw Object.assign(new Error('Unsupported audio MIME type.'), { statusCode: 400, code: 'INVALID_FILE_TYPE' });
  }
  const ext = params.originalMime.includes('ogg') ? 'ogg' : params.originalMime.includes('wav') ? 'wav' : 'mp3';
  const sha256Hex = crypto.createHash('sha256').update(params.buffer).digest('hex');
  const opaqueFileName = `${crypto.randomUUID()}.${ext}`;
  const relPath = path.posix.join('private', params.subfolder, opaqueFileName);
  const absPath = path.resolve(env.UPLOAD_ROOT, relPath);

  await fs.mkdir(path.dirname(absPath), { recursive: true });
  await fs.writeFile(absPath, params.buffer);

  const { rows } = await pool.query(
    `INSERT INTO uploaded_assets
      (asset_type, visibility, storage_rel_path, mime_type, file_size_bytes, sha256_hex, exif_stripped, uploaded_by)
     VALUES ('AUDIO','PRIVATE',$1,$2,$3,$4,TRUE,$5)
     RETURNING id, storage_rel_path, mime_type`,
    [relPath, params.originalMime, params.buffer.length, sha256Hex, params.uploadedBy]
  );
  return rows[0];
}
