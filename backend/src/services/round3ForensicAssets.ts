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

/**
 * Generates deterministic 960x640 Arc Reactor Schematic PNGs with controlled engineered alterations:
 * - ORIGINAL (EV-1A): Reactor Coolant Valve V-B3 horizontal (0 deg), nominal NE arc gap, checksum CHK-4A19.
 * - ALTERED  (EV-1B): Same 960x640 grid/coordinates, V-B3 rotated +45 deg open-bypass, NE arc gap widened +18px, footer CHK-9B42.
 */
function buildReactorSchematicSvg(variant: 'ORIGINAL' | 'ALTERED'): string {
  const isAltered = variant === 'ALTERED';
  const valveAngle = isAltered ? -45 : 0;
  const arcGapOffset = isAltered ? 18 : 0;
  const checksumText = isAltered ? 'CHK-9B42' : 'CHK-4A19';
  const bypassState = isAltered ? 'VALVE V-B3 • BYPASS ANGLE' : 'VALVE V-B3 • NOMINAL SEAL';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="640" viewBox="0 0 960 640">
  <rect width="960" height="640" fill="#070B16"/>
  <!-- Outer blueprint grid -->
  <g stroke="#16223D" stroke-width="1">
    ${Array.from({ length: 16 }, (_, i) => `<line x1="${(i + 1) * 60}" y1="0" x2="${(i + 1) * 60}" y2="640"/>`).join('')}
    ${Array.from({ length: 10 }, (_, i) => `<line x1="0" y1="${(i + 1) * 60}" x2="960" y2="${(i + 1) * 60}"/>`).join('')}
  </g>
  <!-- Border Frame -->
  <rect x="24" y="24" width="912" height="592" fill="none" stroke="#2D4A7C" stroke-width="2"/>
  <text x="44" y="54" fill="#93C5FD" font-family="monospace" font-size="16" font-weight="bold">AIB ORBITAL RELAY — MODULE B COOLANT SCHEMATIC (${variant === 'ORIGINAL' ? 'EV-1A BASELINE' : 'EV-1B BUS DUMP'})</text>
  <text x="44" y="76" fill="#64748B" font-family="monospace" font-size="12">SCALE: 1:1 STATIC GRID | 960x640 | NODE: REACTOR-BUS-02</text>

  <!-- Central Arc Core -->
  <g transform="translate(460,320)">
    <circle r="190" fill="none" stroke="#1E3A8A" stroke-width="3" stroke-dasharray="14 8"/>
    <circle r="150" fill="none" stroke="#38BDF8" stroke-width="4"/>
    <circle r="105" fill="#0B132B" stroke="#F59E0B" stroke-width="3"/>
    <circle r="52" fill="#0F172A" stroke="#38BDF8" stroke-width="2"/>
    <circle r="16" fill="#38BDF8"/>

    <!-- Left Cooling Loop (Identical in both A & B) -->
    <line x1="-260" y1="0" x2="-150" y2="0" stroke="#38BDF8" stroke-width="8"/>
    <rect x="-240" y="-22" width="44" height="44" fill="#0F172A" stroke="#38BDF8" stroke-width="2"/>
    <line x1="-232" y1="0" x2="-204" y2="0" stroke="#F59E0B" stroke-width="4"/>
    <text x="-290" y="-34" fill="#CBD5E1" font-family="monospace" font-size="11">VALVE V-A1</text>

    <!-- Lower Bus Feed (Identical) -->
    <line x1="0" y1="150" x2="0" y2="235" stroke="#38BDF8" stroke-width="8"/>
    <circle cx="0" cy="195" r="14" fill="#0F172A" stroke="#10B981" stroke-width="3"/>

    <!-- NE Quadrant Calibration Ring Arc (Exact deterministic 18px cutout difference in EV-1B) -->
    <path d="M ${96 + arcGapOffset} -112 A 148 148 0 0 1 148 0" fill="none" stroke="#F59E0B" stroke-width="6"/>
    <text x="118" y="-145" fill="#FBBF24" font-family="monospace" font-size="11">NE CALIBRATION ARC</text>

    <!-- Upper-Right Quadrant Valve V-B3 (Rotated +45 deg open bypass in EV-1B vs horizontal 0 deg in EV-1A) -->
    <g transform="translate(185,-95)">
      <line x1="-55" y1="30" x2="0" y2="0" stroke="#38BDF8" stroke-width="6"/>
      <line x1="0" y1="0" x2="80" y2="0" stroke="#38BDF8" stroke-width="6"/>
      <rect x="-26" y="-26" width="52" height="52" rx="6" fill="#0F172A" stroke="#F87171" stroke-width="2.5"/>
      <g transform="rotate(${valveAngle})">
        <rect x="-20" y="-5" width="40" height="10" rx="2" fill="#FBBF24"/>
      </g>
      <text x="-38" y="-36" fill="#FCA5A5" font-family="monospace" font-size="12" font-weight="bold">${bypassState}</text>
    </g>
  </g>

  <!-- Telemetry Footer Box -->
  <rect x="44" y="546" width="872" height="50" fill="#0B1222" stroke="#2D4A7C" stroke-width="1.5"/>
  <text x="64" y="576" fill="#E2E8F0" font-family="monospace" font-size="15">INTEGRITY STAMP: ${checksumText}   |   SECTOR: NORTH-ATLANTIC-04   |   TOLERANCE: +-0.25%</text>
</svg>`;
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
  const [bufA, bufB] = await Promise.all([
    sharp(Buffer.from(buildReactorSchematicSvg('ORIGINAL'))).png().toBuffer(),
    sharp(Buffer.from(buildReactorSchematicSvg('ALTERED'))).png().toBuffer(),
  ]);

  // Compute exact pixel-level |EV-1A - EV-1B| RGBA diff image
  const [rawA, rawB] = await Promise.all([
    sharp(bufA).ensureAlpha().raw().toBuffer(),
    sharp(bufB).ensureAlpha().raw().toBuffer(),
  ]);
  const diffRaw = Buffer.alloc(rawA.length);
  let changedPixels = 0;
  for (let i = 0; i < rawA.length; i += 4) {
    const dr = Math.abs(rawA[i] - rawB[i]);
    const dg = Math.abs(rawA[i + 1] - rawB[i + 1]);
    const db = Math.abs(rawA[i + 2] - rawB[i + 2]);
    const delta = dr + dg + db;
    if (delta > 12) {
      changedPixels += 1;
      diffRaw[i] = 255;
      diffRaw[i + 1] = 45;
      diffRaw[i + 2] = 140;
      diffRaw[i + 3] = 255;
    } else {
      // Dim context background so changed locations stand out cleanly
      diffRaw[i] = Math.floor(rawA[i] * 0.25);
      diffRaw[i + 1] = Math.floor(rawA[i + 1] * 0.25);
      diffRaw[i + 2] = Math.floor(rawA[i + 2] * 0.35);
      diffRaw[i + 3] = 255;
    }
  }
  const bufDiff = await sharp(diffRaw, { raw: { width, height, channels: 4 } }).png().toBuffer();

  const shaA = crypto.createHash('sha256').update(bufA).digest('hex');
  const shaB = crypto.createHash('sha256').update(bufB).digest('hex');
  const shaD = crypto.createHash('sha256').update(bufDiff).digest('hex');

  const bundleA: ForensicAssetBundle = {
    variant: 'ORIGINAL',
    buffer: bufA,
    mimeType: 'image/png',
    sha256: shaA,
    width,
    height,
    metadata: { dimensions: '960x640', checksumTag: 'CHK-4A19' },
  };
  const bundleB: ForensicAssetBundle = {
    variant: 'ALTERED',
    buffer: bufB,
    mimeType: 'image/png',
    sha256: shaB,
    width,
    height,
    metadata: { dimensions: '960x640', checksumTag: 'CHK-9B42' },
  };
  const bundleD: ForensicAssetBundle = {
    variant: 'DIFF',
    buffer: bufDiff,
    mimeType: 'image/png',
    sha256: shaD,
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

/**
 * Resolves visual asset bytes for a Round 3 evidence code (`EV-1A`, `EV-1B`, `EV-1DIFF`, or organizer-uploaded asset).
 * If custom organizer assets are uploaded for EV-1A & EV-1B, computes live diff from those actual files.
 */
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

  // If organizer linked a custom uploaded asset directly on EV-1A/EV-1B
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

  // Check if DIFF requested while organizer uploaded both custom EV-1A & EV-1B
  if (row.programmatic_variant === 'DIFF') {
    const customPair = (
      await pool.query(
        `SELECT e.evidence_code, a.storage_rel_path
           FROM r3_bureau_evidence e
           JOIN uploaded_assets a ON a.id = e.asset_id
          WHERE UPPER(e.evidence_code) IN ('EV-1A', 'EV-1B') AND e.is_active = TRUE`
      )
    ).rows;
    const pathA = customPair.find((r) => r.evidence_code.toUpperCase() === 'EV-1A')?.storage_rel_path;
    const pathB = customPair.find((r) => r.evidence_code.toUpperCase() === 'EV-1B')?.storage_rel_path;
    if (pathA && pathB) {
      const absA = path.resolve(env.UPLOAD_ROOT, pathA);
      const absB = path.resolve(env.UPLOAD_ROOT, pathB);
      if (fs.existsSync(absA) && fs.existsSync(absB)) {
        const metaA = await sharp(absA).metadata();
        const w = metaA.width ?? 960;
        const h = metaA.height ?? 640;
        const [rawA, rawB] = await Promise.all([
          sharp(absA).resize(w, h).ensureAlpha().raw().toBuffer(),
          sharp(absB).resize(w, h).ensureAlpha().raw().toBuffer(),
        ]);
        const diffRaw = Buffer.alloc(rawA.length);
        let changedPixels = 0;
        for (let i = 0; i < rawA.length; i += 4) {
          if (Math.abs(rawA[i] - rawB[i]) + Math.abs(rawA[i + 1] - rawB[i + 1]) + Math.abs(rawA[i + 2] - rawB[i + 2]) > 15) {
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
        const bufDiff = await sharp(diffRaw, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();
        return {
          variant: 'DIFF',
          buffer: bufDiff,
          mimeType: 'image/png',
          sha256: crypto.createHash('sha256').update(bufDiff).digest('hex'),
          width: w,
          height: h,
          metadata: { source: 'computed_from_organizer_uploads', changedPixels, totalPixels: w * h },
        };
      }
    }
  }

  const bundles = await generateCanonicalBundles();
  if (row.programmatic_variant === 'ALTERED') return bundles.ALTERED;
  if (row.programmatic_variant === 'DIFF') return bundles.DIFF;
  return bundles.ORIGINAL;
}

/**
 * Validates that Case 1 EV-1A & EV-1B assets exist, have valid dimensions, and exhibit non-zero deterministic pixel differences.
 */
export async function validateCase1ForensicPair(): Promise<{ valid: boolean; reason?: string; changedPixels: number }> {
  try {
    const [a, b, d] = await Promise.all([
      getForensicVisualAsset('EV-1A'),
      getForensicVisualAsset('EV-1B'),
      getForensicVisualAsset('EV-1DIFF'),
    ]);
    if (a.width < 100 || b.width < 100) {
      return { valid: false, reason: 'Case 1 images have invalid dimensions.', changedPixels: 0 };
    }
    const changed = Number(d.metadata?.changedPixels ?? 0);
    if (a.sha256 === b.sha256 || changed === 0) {
      return { valid: false, reason: 'Case 1 Image A and Image B are pixel-identical (no verifiable alteration).', changedPixels: 0 };
    }
    return { valid: true, changedPixels: changed };
  } catch (err: any) {
    return { valid: false, reason: err?.message || 'Failed to validate Case 1 images.', changedPixels: 0 };
  }
}
