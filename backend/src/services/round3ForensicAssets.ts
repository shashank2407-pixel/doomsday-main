import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { pool } from '../db/pool';
import { env } from '../config/env';

export interface ForensicAssetBundle {
  variant: 'ORIGINAL' | 'ALTERED' | 'DIFF';
  buffer: Buffer;
  mimeType: string;
  sha256: string;
  width: number;
  height: number;
  metadata: Record<string, unknown>;
}

const cachedGenerated = new Map<string, ForensicAssetBundle>();

function buildOverlayLayerSvg(variant: 'ORIGINAL' | 'ALTERED'): string {
  const isAltered = variant === 'ALTERED';
  const checksumText = isAltered ? 'CHK-9B42' : 'CHK-4A19';
  const crateSeal = isAltered ? 'BYPASS' : 'LOCKED';
  const crateColor = isAltered ? '#EF4444' : '#E2E8F0';
  const headerTag = isAltered ? 'EV-1B SUSPECT LEAKED STILL' : 'EV-1A AUTHENTICATED STILL';

  // Controlled chest emblem composited cleanly onto Commander's dark navy breastplate (center x=480, y=266 in 960x640 frame)
  const chestCrestSvg = isAltered
    ? `<g transform="translate(480, 266)">
         <polygon points="0,16 -18,-11 18,-11" fill="#DC2626" stroke="#FCA5A5" stroke-width="2.5"/>
         <line x1="-10" y1="-5" x2="10" y2="9" stroke="#0F172A" stroke-width="3"/>
         <line x1="10" y1="-5" x2="-10" y2="9" stroke="#0F172A" stroke-width="3"/>
       </g>`
    : `<g transform="translate(480, 266)">
         <polygon points="0,-16 -18,12 18,12" fill="#FBBF24" stroke="#FEF08A" stroke-width="2.5"/>
         <polygon points="0,-7 -6,6 6,6" fill="#0F172A"/>
       </g>`;

  // Controlled red supply crate tag composited cleanly onto lower-right crate face (x=822, y=462)
  const crateTagSvg = `<g transform="translate(822, 462)">
    <rect x="-42" y="-12" width="84" height="24" rx="4" fill="#090D16" stroke="${crateColor}" stroke-width="2"/>
    <text x="0" y="4" text-anchor="middle" fill="${crateColor}" font-family="monospace" font-size="13" font-weight="bold">${crateSeal}</text>
  </g>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="640" viewBox="0 0 960 640">
  <!-- Archival Top Header Strip -->
  <rect x="0" y="0" width="960" height="42" fill="#070B16"/>
  <text x="24" y="27" fill="#93C5FD" font-family="monospace" font-size="15" font-weight="bold">CITADEL BRIEFING HANGAR // CAM-04 // ${headerTag}</text>
  <text x="735" y="27" fill="#CBD5E1" font-family="monospace" font-size="13">960x640 • LOSSLESS PNG</text>

  <!-- Controlled Tamper Regions -->
  ${chestCrestSvg}
  ${crateTagSvg}

  <!-- Archival Bottom Timestamp Strip (fixed X positions so diff stays pinpoint clean!) -->
  <rect x="0" y="582" width="960" height="58" fill="#070B16"/>
  <line x1="0" y1="582" x2="960" y2="582" stroke="#1E3A8A" stroke-width="2"/>
  <text x="24" y="617" fill="#E2E8F0" font-family="monospace" font-size="15" font-weight="bold">STAMP: ${checksumText}</text>
  <text x="220" y="617" fill="#94A3B8" font-family="monospace" font-size="15">|   WALL CLOCK: 14:00 UTC   |</text>
  <text x="530" y="617" fill="#E2E8F0" font-family="monospace" font-size="15" font-weight="bold">CRATE SEAL: ${crateSeal}</text>
</svg>`;
}

function buildFallbackBaseSvg(variant: 'ORIGINAL' | 'ALTERED'): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="640" viewBox="0 0 960 640">
  <rect width="960" height="640" fill="#0B1324"/>
  <circle cx="480" cy="310" r="145" fill="none" stroke="#38BDF8" stroke-width="8"/>
  <rect x="435" y="200" width="90" height="160" rx="14" fill="#1E293B"/>
  <rect x="760" y="420" width="135" height="75" rx="8" fill="#991B1B"/>
</svg>`.replace('</svg>', `${buildOverlayLayerSvg(variant).replace(/^<svg[^>]*>|<\/svg>$/g, '')}</svg>`);
}

async function generateCanonicalBundles(): Promise<{
  ORIGINAL: ForensicAssetBundle;
  ALTERED: ForensicAssetBundle;
  DIFF: ForensicAssetBundle;
}> {
  const cachedA = cachedGenerated.get('ORIGINAL');
  const cachedB = cachedGenerated.get('ALTERED');
  const cachedD = cachedGenerated.get('DIFF');
  if (cachedA && cachedB && cachedD) {
    return { ORIGINAL: cachedA, ALTERED: cachedB, DIFF: cachedD };
  }

  const width = 960;
  const height = 640;
  const basePath = path.resolve(__dirname, '../../assets/competition/r3_case1_base.png');

  let bufA: Buffer;
  let bufB: Buffer;
  if (fs.existsSync(basePath)) {
    const photoLayer = await sharp(basePath).resize(960, 540, { fit: 'inside' }).png().toBuffer();
    const renderVariant = async (v: 'ORIGINAL' | 'ALTERED') =>
      sharp({
        create: { width, height, channels: 4, background: { r: 7, g: 11, b: 22, alpha: 1 } },
      })
        .composite([
          { input: photoLayer, top: 42, left: 0 },
          { input: Buffer.from(buildOverlayLayerSvg(v)), top: 0, left: 0 },
        ])
        .png({ compressionLevel: 9 })
        .toBuffer();

    [bufA, bufB] = await Promise.all([renderVariant('ORIGINAL'), renderVariant('ALTERED')]);
  } else {
    [bufA, bufB] = await Promise.all([
      sharp(Buffer.from(buildFallbackBaseSvg('ORIGINAL'))).png().toBuffer(),
      sharp(Buffer.from(buildFallbackBaseSvg('ALTERED'))).png().toBuffer(),
    ]);
  }

  // Exact pixel-level |EV-1A - EV-1B| RGBA delta highlighting ONLY deterministic tamper regions
  const [rawA, rawB] = await Promise.all([
    sharp(bufA).ensureAlpha().raw().toBuffer(),
    sharp(bufB).ensureAlpha().raw().toBuffer(),
  ]);
  const diffRaw = Buffer.alloc(rawA.length);
  let changedPixels = 0;
  for (let i = 0; i < rawA.length; i += 4) {
    const delta = Math.abs(rawA[i] - rawB[i]) + Math.abs(rawA[i + 1] - rawB[i + 1]) + Math.abs(rawA[i + 2] - rawB[i + 2]);
    if (delta > 12) {
      changedPixels += 1;
      diffRaw[i] = 255;
      diffRaw[i + 1] = 45;
      diffRaw[i + 2] = 140;
      diffRaw[i + 3] = 255;
    } else {
      diffRaw[i] = Math.floor(rawA[i] * 0.25);
      diffRaw[i + 1] = Math.floor(rawA[i + 1] * 0.25);
      diffRaw[i + 2] = Math.floor(rawA[i + 2] * 0.35);
      diffRaw[i + 3] = 255;
    }
  }
  const bufDiff = await sharp(diffRaw, { raw: { width, height, channels: 4 } }).png().toBuffer();

  const bundleA: ForensicAssetBundle = {
    variant: 'ORIGINAL',
    buffer: bufA,
    mimeType: 'image/png',
    sha256: crypto.createHash('sha256').update(bufA).digest('hex'),
    width,
    height,
    metadata: { dimensions: '960x640', checksumTag: 'CHK-4A19' },
  };
  const bundleB: ForensicAssetBundle = {
    variant: 'ALTERED',
    buffer: bufB,
    mimeType: 'image/png',
    sha256: crypto.createHash('sha256').update(bufB).digest('hex'),
    width,
    height,
    metadata: { dimensions: '960x640', checksumTag: 'CHK-9B42' },
  };
  const bundleD: ForensicAssetBundle = {
    variant: 'DIFF',
    buffer: bufDiff,
    mimeType: 'image/png',
    sha256: crypto.createHash('sha256').update(bufDiff).digest('hex'),
    width,
    height,
    metadata: {
      dimensions: '960x640',
      changedPixels,
      totalPixels: width * height,
      diffRatioPct: Number(((changedPixels / (width * height)) * 100).toFixed(3)),
    },
  };

  cachedGenerated.set('ORIGINAL', bundleA);
  cachedGenerated.set('ALTERED', bundleB);
  cachedGenerated.set('DIFF', bundleD);
  return { ORIGINAL: bundleA, ALTERED: bundleB, DIFF: bundleD };
}

export async function getForensicVisualAsset(evidenceCode: string): Promise<ForensicAssetBundle> {
  const row = (
    await pool.query(
      `SELECT e.evidence_code, e.programmatic_variant, e.asset_id, a.storage_rel_path, a.mime_type
         FROM r3_bureau_evidence e
         LEFT JOIN uploaded_assets a ON a.id = e.asset_id
        WHERE UPPER(e.evidence_code) = UPPER($1) AND e.is_active = TRUE`,
      [evidenceCode]
    )
  ).rows[0];

  if (!row) {
    throw Object.assign(new Error(`Evidence visual asset "${evidenceCode}" not found.`), {
      statusCode: 404,
      code: 'EVIDENCE_NOT_FOUND',
    });
  }

  if (row.asset_id && row.storage_rel_path) {
    const abs = path.resolve(env.UPLOAD_ROOT, row.storage_rel_path);
    if (abs.startsWith(path.resolve(env.UPLOAD_ROOT)) && fs.existsSync(abs)) {
      const buf = fs.readFileSync(abs);
      const meta = await sharp(buf).metadata();
      return {
        variant: (row.programmatic_variant || 'ORIGINAL') as any,
        buffer: buf,
        mimeType: row.mime_type || 'image/png',
        sha256: crypto.createHash('sha256').update(buf).digest('hex'),
        width: meta.width ?? 0,
        height: meta.height ?? 0,
        metadata: { source: 'organizer_upload', dimensions: `${meta.width ?? 0}x${meta.height ?? 0}` },
      };
    }
  }

  const bundles = await generateCanonicalBundles();
  if (row.programmatic_variant === 'ALTERED' || evidenceCode.toUpperCase() === 'EV-1B') return bundles.ALTERED;
  if (row.programmatic_variant === 'DIFF' || evidenceCode.toUpperCase() === 'EV-1DIFF') return bundles.DIFF;
  return bundles.ORIGINAL;
}

export async function validateCase1ForensicPair(): Promise<{
  ok: boolean;
  valid: boolean;
  dimensionsMatch: boolean;
  identicalFail: boolean;
  diffPixels: number;
  changedPixels: number;
  checksumA: string;
  checksumB: string;
  reason?: string;
}> {
  const bundles = await generateCanonicalBundles();
  const evA = await getForensicVisualAsset('EV-1A').catch(() => bundles.ORIGINAL);
  const evB = await getForensicVisualAsset('EV-1B').catch(() => bundles.ALTERED);

  if (evA.sha256 === evB.sha256) {
    return {
      ok: false,
      valid: false,
      dimensionsMatch: true,
      identicalFail: true,
      diffPixels: 0,
      changedPixels: 0,
      checksumA: evA.sha256,
      checksumB: evB.sha256,
      reason: 'EV-1A and EV-1B are byte-for-byte identical.',
    };
  }

  const metaA = await sharp(evA.buffer).metadata();
  const metaB = await sharp(evB.buffer).metadata();
  const dimensionsMatch = metaA.width === metaB.width && metaA.height === metaB.height && (metaA.width ?? 0) > 100;

  const w = metaA.width ?? 960;
  const h = metaA.height ?? 640;
  const [rawA, rawB] = await Promise.all([
    sharp(evA.buffer).resize(w, h).ensureAlpha().raw().toBuffer(),
    sharp(evB.buffer).resize(w, h).ensureAlpha().raw().toBuffer(),
  ]);
  let diffPixels = 0;
  for (let i = 0; i < rawA.length; i += 4) {
    if (Math.abs(rawA[i] - rawB[i]) + Math.abs(rawA[i + 1] - rawB[i + 1]) + Math.abs(rawA[i + 2] - rawB[i + 2]) > 12) {
      diffPixels += 1;
    }
  }

  const valid = dimensionsMatch && diffPixels > 150;
  return {
    ok: valid,
    valid,
    dimensionsMatch,
    identicalFail: false,
    diffPixels,
    changedPixels: diffPixels,
    checksumA: evA.sha256,
    checksumB: evB.sha256,
    reason: valid ? undefined : !dimensionsMatch ? 'Image dimensions do not match.' : 'Insufficient pixel difference between EV-1A and EV-1B.',
  };
}
