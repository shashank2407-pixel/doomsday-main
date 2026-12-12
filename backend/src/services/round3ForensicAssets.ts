import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { pool } from '../db/pool';
import { env } from '../config/env';
import { onSnapshotInvalidate } from './shared/stateMachineService';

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
let bundlesInFlight: Promise<{
  ORIGINAL: ForensicAssetBundle;
  ALTERED: ForensicAssetBundle;
  DIFF: ForensicAssetBundle;
}> | null = null;

const forensicAssetCache = new Map<string, { bundle: ForensicAssetBundle; expiresAtMs: number }>();
const forensicAssetInFlight = new Map<string, Promise<ForensicAssetBundle>>();
let forensicCacheGen = 0;

onSnapshotInvalidate(() => {
  forensicCacheGen += 1;
  forensicAssetCache.clear();
  forensicAssetInFlight.clear();
});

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
  if (bundlesInFlight) {
    return bundlesInFlight;
  }
  bundlesInFlight = (async () => {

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
  })().finally(() => {
    bundlesInFlight = null;
  });
  return bundlesInFlight;
}

export async function getForensicVisualAsset(
  evidenceCode: string,
  options?: { requesterRole?: string }
): Promise<ForensicAssetBundle> {
  const key = evidenceCode.trim().toUpperCase();
  const isPrivileged = ['ADMIN', 'SUPER_ADMIN', 'JUDGE'].includes(String(options?.requesterRole || ''));
  const cacheKey = `${isPrivileged ? 'PRIV' : 'PUB'}:${key}`;
  const now = Date.now();
  const hit = forensicAssetCache.get(cacheKey);
  if (hit && now < hit.expiresAtMs) {
    return hit.bundle;
  }
  const pending = forensicAssetInFlight.get(cacheKey);
  if (pending) {
    return pending;
  }

  const gen = forensicCacheGen;
  const loader = (async () => {
    // 1. Check Managed Media Manifest (handles uploaded replacements & supplemental Satellite Recon assets)
    const manifestRow = await pool
      .query(
        `SELECT m.*, a.storage_rel_path AS up_rel_path, a.mime_type AS up_mime
           FROM r3_bureau_media_assets m
           LEFT JOIN uploaded_assets a ON a.id = m.uploaded_asset_id
          WHERE UPPER(m.asset_key) = UPPER($1)`,
        [evidenceCode]
      )
      .then((r) => r.rows[0])
      .catch(() => null);

    if (manifestRow) {
      if (!isPrivileged && manifestRow.participant_visible === false) {
        throw Object.assign(new Error('This classified media asset is currently restricted by Command.'), {
          statusCode: 403,
          code: 'ASSET_RESTRICTED',
        });
      }
      if (manifestRow.uploaded_asset_id && manifestRow.up_rel_path) {
        const abs = path.resolve(env.UPLOAD_ROOT, manifestRow.up_rel_path);
        if (abs.startsWith(path.resolve(env.UPLOAD_ROOT)) && fs.existsSync(abs)) {
          const buf = await fs.promises.readFile(abs);
          const meta = await sharp(buf).metadata();
          const b: ForensicAssetBundle = {
            variant: (manifestRow.evidence_code === 'EV-1B' ? 'ALTERED' : manifestRow.evidence_code === 'EV-1DIFF' ? 'DIFF' : 'ORIGINAL') as any,
            buffer: buf,
            mimeType: manifestRow.up_mime || 'image/png',
            sha256: crypto.createHash('sha256').update(buf).digest('hex'),
            width: meta.width ?? 0,
            height: meta.height ?? 0,
            metadata: { source: 'cms_manifest_upload', version: manifestRow.current_version ?? 1 },
          };
          if (forensicCacheGen === gen) {
            forensicAssetCache.set(cacheKey, { bundle: b, expiresAtMs: Date.now() + 30_000 });
          }
          return b;
        }
      }
      if (
        manifestRow.fallback_rel_path &&
        !['EV-1A', 'EV-1B', 'EV-1DIFF'].includes(key)
      ) {
        const backendRoot = path.resolve(__dirname, '../..');
        const abs = path.resolve(backendRoot, String(manifestRow.fallback_rel_path));
        if (abs.startsWith(backendRoot) && fs.existsSync(abs)) {
          const buf = await fs.promises.readFile(abs);
          const meta = await sharp(buf).metadata();
          const b: ForensicAssetBundle = {
            variant: 'ORIGINAL',
            buffer: buf,
            mimeType: manifestRow.file_type || 'image/jpeg',
            sha256: crypto.createHash('sha256').update(buf).digest('hex'),
            width: meta.width ?? 0,
            height: meta.height ?? 0,
            metadata: { source: 'competition_manifest_asset', assetKey: manifestRow.asset_key },
          };
          if (forensicCacheGen === gen) {
            forensicAssetCache.set(cacheKey, { bundle: b, expiresAtMs: Date.now() + 30_000 });
          }
          return b;
        }
      }
    }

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

    let resolvedBundle: ForensicAssetBundle | null = null;
    if (row.asset_id && row.storage_rel_path) {
      const abs = path.resolve(env.UPLOAD_ROOT, row.storage_rel_path);
      if (abs.startsWith(path.resolve(env.UPLOAD_ROOT)) && fs.existsSync(abs)) {
        const buf = await fs.promises.readFile(abs);
        const meta = await sharp(buf).metadata();
        resolvedBundle = {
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

    if (!resolvedBundle) {
      const bundles = await generateCanonicalBundles();
      if (row.programmatic_variant === 'ALTERED' || key === 'EV-1B') resolvedBundle = bundles.ALTERED;
      else if (row.programmatic_variant === 'DIFF' || key === 'EV-1DIFF') resolvedBundle = bundles.DIFF;
      else resolvedBundle = bundles.ORIGINAL;
    }

    if (forensicCacheGen === gen) {
      forensicAssetCache.set(cacheKey, { bundle: resolvedBundle, expiresAtMs: Date.now() + 30_000 });
    }
    return resolvedBundle;
  })().finally(() => {
    if (forensicAssetInFlight.get(cacheKey) === loader) forensicAssetInFlight.delete(cacheKey);
  });

  forensicAssetInFlight.set(cacheKey, loader);
  return loader;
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

export interface DefaultR3DossierRecordSpec {
  dossierCode: string;
  dossierTitle: string;
  dossierDifficulty: 'MODERATE' | 'HARD' | 'EXPERT';
  dossierOrder: number;
  displayCode: string;
  displayOrder: number;
  requiresExplanation: boolean;
  correctClassification: 'AUTHENTIC' | 'COMPROMISED';
  anomalyCategory: string | null;
  canonicalDescription: string;
  acceptedKeywords: string[][];
}

export const DEFAULT_R3_10_RECORDS: DefaultR3DossierRecordSpec[] = [
  {
    dossierCode: 'ARCHIVE-A',
    dossierTitle: 'AVENGERS HANGAR & LAB FEEDS',
    dossierDifficulty: 'MODERATE',
    dossierOrder: 1,
    displayCode: 'REC-01',
    displayOrder: 1,
    requiresExplanation: true,
    correctClassification: 'COMPROMISED',
    anomalyCategory: 'CLOCK_AND_EMBLEM_TAMPER',
    canonicalDescription: 'Inverted red crossed chest emblem replaces the gold upright triangle, and wall clock stamp reads impossible time 13:75.',
    acceptedKeywords: [['clock', '13:75', 'minute', 'time'], ['crest', 'emblem', 'triangle', 'red', 'crimson']],
  },
  {
    dossierCode: 'ARCHIVE-A',
    dossierTitle: 'AVENGERS HANGAR & LAB FEEDS',
    dossierDifficulty: 'MODERATE',
    dossierOrder: 1,
    displayCode: 'REC-02',
    displayOrder: 2,
    requiresExplanation: false,
    correctClassification: 'AUTHENTIC',
    anomalyCategory: null,
    canonicalDescription: 'Authentic Command Tower helipad still: Pod 07 decal upright, three storm drones, consistent shadows.',
    acceptedKeywords: [],
  },
  {
    dossierCode: 'ARCHIVE-A',
    dossierTitle: 'AVENGERS HANGAR & LAB FEEDS',
    dossierDifficulty: 'MODERATE',
    dossierOrder: 1,
    displayCode: 'REC-03',
    displayOrder: 3,
    requiresExplanation: true,
    correctClassification: 'COMPROMISED',
    anomalyCategory: 'MIRRORED_DECAL_AND_LIGHTING',
    canonicalDescription: 'Pod hull stencil "07" is altered/mirrored to "70" alongside an artificial inverted spotlight strip across deck shadow.',
    acceptedKeywords: [['70', '07', 'pod', 'decal', 'reversed', 'mirror'], ['shadow', 'light', 'spot']],
  },
  {
    dossierCode: 'ARCHIVE-A',
    dossierTitle: 'AVENGERS HANGAR & LAB FEEDS',
    dossierDifficulty: 'MODERATE',
    dossierOrder: 1,
    displayCode: 'REC-04',
    displayOrder: 4,
    requiresExplanation: false,
    correctClassification: 'AUTHENTIC',
    anomalyCategory: null,
    canonicalDescription: 'Authentic Sunset Workshop still: blue stabilizer ring centered on brass tripod with matching window glare.',
    acceptedKeywords: [],
  },
  {
    dossierCode: 'ARCHIVE-A',
    dossierTitle: 'AVENGERS HANGAR & LAB FEEDS',
    dossierDifficulty: 'MODERATE',
    dossierOrder: 1,
    displayCode: 'REC-05',
    displayOrder: 5,
    requiresExplanation: true,
    correctClassification: 'COMPROMISED',
    anomalyCategory: 'CLONE_STAMP_AND_REDACTION',
    canonicalDescription: 'Identical duplicated coffee mug clone-stamped on floor tile and redacted black patch obscuring chalkboard equations.',
    acceptedKeywords: [['mug', 'cup', 'duplicate', 'clone'], ['black', 'patch', 'chalkboard', 'redact']],
  },
  {
    dossierCode: 'ARCHIVE-B',
    dossierTitle: 'ATRIUM & TECHNICAL SCHEMATICS',
    dossierDifficulty: 'HARD',
    dossierOrder: 2,
    displayCode: 'REC-06',
    displayOrder: 6,
    requiresExplanation: false,
    correctClassification: 'AUTHENTIC',
    anomalyCategory: null,
    canonicalDescription: 'Authentic Citadel Atrium camera frame: timestamp 21:38 CET matches left mirror reflection and intact Solaris Sphere.',
    acceptedKeywords: [],
  },
  {
    dossierCode: 'ARCHIVE-B',
    dossierTitle: 'ATRIUM & TECHNICAL SCHEMATICS',
    dossierDifficulty: 'HARD',
    dossierOrder: 2,
    displayCode: 'REC-07',
    displayOrder: 7,
    requiresExplanation: true,
    correctClassification: 'COMPROMISED',
    anomalyCategory: 'TIMESTAMP_CONFLICT',
    canonicalDescription: 'Frame header reports 21:38 CET while spliced overlay badge burns conflicting 04:15 CET and occludes wall reflection.',
    acceptedKeywords: [['04:15', '21:38', 'time', 'timestamp', 'clock', 'conflict']],
  },
  {
    dossierCode: 'ARCHIVE-B',
    dossierTitle: 'ATRIUM & TECHNICAL SCHEMATICS',
    dossierDifficulty: 'HARD',
    dossierOrder: 2,
    displayCode: 'REC-08',
    displayOrder: 8,
    requiresExplanation: false,
    correctClassification: 'AUTHENTIC',
    anomalyCategory: null,
    canonicalDescription: 'Authentic 6-coil Reactor schematic: symmetric 60-degree sectors sum strictly to 360 degrees at uniform R=120mm.',
    acceptedKeywords: [],
  },
  {
    dossierCode: 'ARCHIVE-B',
    dossierTitle: 'ATRIUM & TECHNICAL SCHEMATICS',
    dossierDifficulty: 'HARD',
    dossierOrder: 2,
    displayCode: 'REC-09',
    displayOrder: 9,
    requiresExplanation: true,
    correctClassification: 'COMPROMISED',
    anomalyCategory: 'IMPOSSIBLE_GEOMETRY',
    canonicalDescription: 'Tampered reactor blueprint: sector angle callouts sum to 395 degrees instead of 360 and Coil #4 sits off-axis outside the ring.',
    acceptedKeywords: [['395', '360', 'angle', 'degree', 'coil', 'offset', 'sum']],
  },
  {
    dossierCode: 'ARCHIVE-B',
    dossierTitle: 'ATRIUM & TECHNICAL SCHEMATICS',
    dossierDifficulty: 'HARD',
    dossierOrder: 2,
    displayCode: 'REC-10',
    displayOrder: 10,
    requiresExplanation: false,
    correctClassification: 'AUTHENTIC',
    anomalyCategory: null,
    canonicalDescription: 'Authentic Sector-2 Security Turnstile Badge scan with consistent badge ID AIB-408, UTC stamp, and valid CRC.',
    acceptedKeywords: [],
  },
];

async function loadCompetitionPhotoOrFallback(relFile: string, fallbackBg: { r: number; g: number; b: number }): Promise<Buffer> {
  const full = path.resolve(__dirname, '../../assets/competition', relFile);
  if (fs.existsSync(full)) {
    return sharp(full).resize(960, 540, { fit: 'inside' }).png().toBuffer();
  }
  return sharp({
    create: { width: 960, height: 540, channels: 4, background: { ...fallbackBg, alpha: 1 } },
  })
    .png()
    .toBuffer();
}

export async function renderDossier10RecordPng(displayCode: string): Promise<Buffer> {
  const code = displayCode.toUpperCase();
  const width = 960;
  const height = 640;

  let photoFile = '';
  let headerTitle = `AIB ARCHIVE // ${code}`;
  let footerNote = 'SOURCE VERIFIED BUFFER • DO NOT DISTRIBUTE';
  let extraSvg = '';

  if (code === 'REC-01' || code === 'EV-1B') {
    photoFile = 'r3_case1_base.png';
    headerTitle = `${code} // HANGAR CAM-04 // CHECKSUM REVIEW`;
    footerNote = 'CLOCK OVERLAY: 13:75 UTC | STAMP: CHK-9B42';
    extraSvg = `
      <g transform="translate(480, 266)">
        <polygon points="0,16 -18,-11 18,-11" fill="#DC2626" stroke="#FCA5A5" stroke-width="2.5"/>
        <line x1="-10" y1="-5" x2="10" y2="9" stroke="#0F172A" stroke-width="3"/>
        <line x1="10" y1="-5" x2="-10" y2="9" stroke="#0F172A" stroke-width="3"/>
      </g>
      <rect x="64" y="64" width="128" height="44" rx="6" fill="#090D16" stroke="#EF4444" stroke-width="2.5"/>
      <text x="128" y="92" text-anchor="middle" fill="#FCA5A5" font-family="monospace" font-size="22" font-weight="bold">13:75</text>`;
  } else if (code === 'REC-02') {
    photoFile = 'r1_scene_rooftop.webp';
    headerTitle = `${code} // TOWER HELIPAD FEED // CAM-02`;
    footerNote = 'POD 07 TELEMETRY • STORM FRONT 20:14 UTC';
  } else if (code === 'REC-03') {
    photoFile = 'r1_scene_rooftop.webp';
    headerTitle = `${code} // TOWER HELIPAD FEED // CAM-02B`;
    footerNote = 'POD 70 REVERSED HULL STAMP • SHADOW CONFLICT';
    extraSvg = `
      <rect x="598" y="340" width="96" height="42" rx="6" fill="#1E293B" stroke="#E2E8F0" stroke-width="2"/>
      <text x="646" y="369" text-anchor="middle" fill="#FDE047" font-family="monospace" font-size="24" font-weight="bold">70</text>
      <polygon points="295,120 435,510 185,510" fill="#22C55E" opacity="0.22" stroke="#4ADE80" stroke-width="2"/>`;
  } else if (code === 'REC-04') {
    photoFile = 'r1_scene_lab.webp';
    headerTitle = `${code} // STARK WORKSHOP // CAM-07`;
    footerNote = 'ORBIT WORKBENCH • LIGHT VECTOR RIGHT WINDOW 17:42 UTC';
  } else if (code === 'REC-05') {
    photoFile = 'r1_scene_lab.webp';
    headerTitle = `${code} // STARK WORKSHOP // CAM-07B`;
    footerNote = 'WORKBENCH FRAME • INSPECT RIGHT BOARD &amp; FLOOR TILE';
    extraSvg = `
      <rect x="44" y="90" width="230" height="150" rx="6" fill="#020617" stroke="#475569" stroke-width="2"/>
      <rect x="290" y="472" width="54" height="58" rx="8" fill="#CBD5E1" stroke="#0F172A" stroke-width="2"/>
      <rect x="366" y="472" width="54" height="58" rx="8" fill="#CBD5E1" stroke="#0F172A" stroke-width="2"/>
      <path d="M344,486 c14,0 14,28 0,28" fill="none" stroke="#CBD5E1" stroke-width="4"/>
      <path d="M420,486 c14,0 14,28 0,28" fill="none" stroke="#CBD5E1" stroke-width="4"/>`;
  } else if (code === 'REC-06') {
    photoFile = 'r5_ch1_atrium.png';
    headerTitle = `${code} // CITADEL ATRIUM // CAM-01 • 21:38 CET`;
    footerNote = 'MIRROR VERIFIED • ATRIUM ARCHIVES • CRC VALID';
  } else if (code === 'REC-07') {
    photoFile = 'r5_ch1_atrium.png';
    headerTitle = `${code} // CITADEL ATRIUM // CAM-01 • 21:38 CET`;
    footerNote = 'SPLICED FRAME CHECK • INSPECT WALL CLOCK &amp; PILLAR';
    extraSvg = `
      <rect x="78" y="130" width="160" height="44" rx="6" fill="#0F172A" stroke="#F59E0B" stroke-width="2.5"/>
      <text x="158" y="158" text-anchor="middle" fill="#FEF08A" font-family="monospace" font-size="18" font-weight="bold">04:15 CET</text>
      <rect x="715" y="120" width="120" height="340" fill="#090D16" stroke="#334155" stroke-width="2"/>`;
  } else if (code === 'REC-08' || code === 'REC-09') {
    const isBroken = code === 'REC-09';
    headerTitle = `${code} // REACTOR 6-COIL BLUEPRINT v4.2`;
    footerNote = isBroken ? 'ANGULAR CHECK: 75 + 70 + 65 + 65 + 60 + 60 = 395 DEG' : 'ANGULAR CHECK: 6 x 60 DEG = 360 DEG | R = 120MM';
    const angles = isBroken ? ['75°', '70°', '65°', '65°', '60°', '60°'] : ['60°', '60°', '60°', '60°', '60°', '60°'];
    const coils = [0, 60, 120, 180, 240, 300]
      .map((deg, idx) => {
        const rad = (deg * Math.PI) / 180;
        const r = isBroken && idx === 3 ? 185 : 130;
        const cx = Math.round(480 + r * Math.cos(rad));
        const cy = Math.round(305 + r * Math.sin(rad));
        const lx = Math.round(480 + 78 * Math.cos(rad + Math.PI / 6));
        const ly = Math.round(305 + 78 * Math.sin(rad + Math.PI / 6));
        return `
          <line x1="480" y1="305" x2="${cx}" y2="${cy}" stroke="#38BDF8" stroke-width="2" stroke-dasharray="5,4"/>
          <circle cx="${cx}" cy="${cy}" r="24" fill="#0F172A" stroke="${isBroken && idx === 3 ? '#EF4444' : '#38BDF8'}" stroke-width="3"/>
          <text x="${cx}" y="${cy + 5}" text-anchor="middle" fill="#E2E8F0" font-family="monospace" font-size="13" font-weight="bold">C${idx + 1}</text>
          <text x="${lx}" y="${ly}" text-anchor="middle" fill="${isBroken ? '#FCA5A5' : '#FDE68A'}" font-family="monospace" font-size="15" font-weight="bold">${angles[idx]}</text>`;
      })
      .join('');
    const svgBlueprint = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
      <rect width="960" height="640" fill="#081326"/>
      <rect x="0" y="0" width="960" height="42" fill="#050B16"/>
      <text x="24" y="27" fill="#93C5FD" font-family="monospace" font-size="15" font-weight="bold">${headerTitle}</text>
      <circle cx="480" cy="305" r="130" fill="none" stroke="#1D4ED8" stroke-width="3"/>
      <circle cx="480" cy="305" r="38" fill="#1E293B" stroke="#FBBF24" stroke-width="3"/>
      <text x="480" y="310" text-anchor="middle" fill="#FEF08A" font-family="monospace" font-size="13" font-weight="bold">CORE</text>
      ${coils}
      <rect x="0" y="582" width="960" height="58" fill="#050B16"/>
      <text x="24" y="617" fill="#E2E8F0" font-family="monospace" font-size="15" font-weight="bold">${footerNote}</text>
    </svg>`;
    return sharp(Buffer.from(svgBlueprint)).png({ compressionLevel: 9 }).toBuffer();
  } else {
    headerTitle = `${code} // SECTOR-2 GATE LOG &amp; CREDENTIAL SCAN`;
    footerNote = 'TURNSTILE GATE 02 • 14:12:08 UTC • CRC32: 88F1C2A9 [OK]';
    const svgBadge = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
      <rect width="960" height="640" fill="#090F1E"/>
      <rect x="0" y="0" width="960" height="42" fill="#050812"/>
      <text x="24" y="27" fill="#93C5FD" font-family="monospace" font-size="15" font-weight="bold">${headerTitle}</text>
      <rect x="190" y="105" width="580" height="415" rx="18" fill="#0F172A" stroke="#38BDF8" stroke-width="3"/>
      <rect x="230" y="145" width="160" height="190" rx="10" fill="#1E293B" stroke="#94A3B8" stroke-width="2"/>
      <circle cx="310" cy="215" r="42" fill="#334155"/>
      <path d="M258,315 C258,275 362,275 362,315" fill="#475569"/>
      <text x="430" y="185" fill="#FDE047" font-family="monospace" font-size="22" font-weight="bold">CLEARANCE: LEVEL 4</text>
      <text x="430" y="225" fill="#FFFFFF" font-family="monospace" font-size="18">BADGE ID: AIB-408</text>
      <text x="430" y="260" fill="#CBD5E1" font-family="monospace" font-size="16">ZONE: SECTOR-2 TUNNEL</text>
      <text x="430" y="295" fill="#CBD5E1" font-family="monospace" font-size="16">STAMP: 2026-11-18 14:12:08 UTC</text>
      <text x="430" y="330" fill="#4ADE80" font-family="monospace" font-size="16" font-weight="bold">CHECKSUM: VALID (AIB-OK)</text>
      <rect x="230" y="385" width="500" height="80" rx="8" fill="#070B14" stroke="#1E293B" stroke-width="2"/>
      <text x="255" y="420" fill="#94A3B8" font-family="monospace" font-size="14">GATE LOG #408: ENTRY CONFIRMED AT SENSOR 02 • 0 ANOMALIES</text>
      <text x="255" y="448" fill="#4ADE80" font-family="monospace" font-size="14">SIGNATURE VERIFIED BY CENTRAL HUB</text>
      <rect x="0" y="582" width="960" height="58" fill="#050812"/>
      <text x="24" y="617" fill="#E2E8F0" font-family="monospace" font-size="15" font-weight="bold">${footerNote}</text>
    </svg>`;
    return sharp(Buffer.from(svgBadge)).png({ compressionLevel: 9 }).toBuffer();
  }

  const photoLayer = await loadCompetitionPhotoOrFallback(photoFile, { r: 16, g: 24, b: 42 });
  const frameSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect x="0" y="0" width="960" height="42" fill="#070B16"/>
    <text x="24" y="27" fill="#93C5FD" font-family="monospace" font-size="15" font-weight="bold">${headerTitle}</text>
    <text x="735" y="27" fill="#CBD5E1" font-family="monospace" font-size="13">960x640 • ARCHIVE PNG</text>
    ${extraSvg}
    <rect x="0" y="582" width="960" height="58" fill="#070B16"/>
    <line x1="0" y1="582" x2="960" y2="582" stroke="#1E3A8A" stroke-width="2"/>
    <text x="24" y="617" fill="#E2E8F0" font-family="monospace" font-size="15" font-weight="bold">${footerNote}</text>
  </svg>`;

  return sharp({
    create: { width, height, channels: 4, background: { r: 7, g: 11, b: 22, alpha: 1 } },
  })
    .composite([
      { input: photoLayer, top: 42, left: 0 },
      { input: Buffer.from(frameSvg), top: 0, left: 0 },
    ])
    .png({ compressionLevel: 9 })
    .toBuffer();
}
