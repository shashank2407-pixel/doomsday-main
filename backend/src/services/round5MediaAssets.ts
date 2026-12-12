import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { pool } from '../db/pool';

export interface GeneratedRound5Asset {
  mediaKey: 'vault-img-01' | 'vault-aud-01';
  mimeType: 'image/png' | 'audio/wav';
  buffer: Buffer;
  sha256: string;
  byteLength: number;
  opaqueFilename: string;
  licenseNote: string;
}

export const R5_KEYPAD_DIGIT_FREQUENCIES: Record<string, number> = {
  '0': 293.66, // D4
  '1': 329.63, // E4
  '2': 369.99, // F#4
  '3': 415.30, // G#4
  '4': 466.16, // A#4
  '5': 523.25, // C5
  '6': 587.33, // D5
  '7': 659.25, // E5
  '8': 739.99, // F#5
  '9': 830.61, // G#5
};
export const R5_KEYPAD_OPEN_FREQUENCY = 1174.66; // D6 confirmation chime

/** Single authoritative keypad + audio sequence frequency specification ('0'..'9' + 'OPEN'). */
export const R5_KEYPAD_AUDIO_SPEC: Record<string, number> = {
  ...R5_KEYPAD_DIGIT_FREQUENCIES,
  OPEN: R5_KEYPAD_OPEN_FREQUENCY,
};

export const R5_KEYPAD_WAV_TIMING = {
  sampleRate: 16000,
  startLeadSec: 0.35,
  toneDurSec: 0.52,
  gapDurSec: 0.24,
  openPauseSec: 0.45,
  openDurSec: 0.72,
  tailPadSec: 0.35,
} as const;

const cachedAssets = new Map<string, GeneratedRound5Asset>();
const inFlightAssets = new Map<string, Promise<GeneratedRound5Asset | null>>();

export function invalidateRound5MediaCache() {
  cachedAssets.clear();
}

function buildAtriumOverlaySvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="640" viewBox="0 0 960 640">
  <rect x="0" y="0" width="960" height="42" fill="#070B16"/>
  <text x="24" y="27" fill="#FDE68A" font-family="monospace" font-size="15" font-weight="bold">CITADEL MARBLE ATRIUM // CAM-01 // 21:38 CET (+01:00)</text>
  <text x="735" y="27" fill="#CBD5E1" font-family="monospace" font-size="13">960x640 • EVIDENCE EV5-C1</text>

  <!-- Crisp brass pedestal lock marker beside the mirror terminal without obscuring the crimson scarf -->
  <g transform="translate(154, 412)">
    <rect x="-26" y="-12" width="52" height="24" rx="4" fill="#090D16" stroke="#FBBF24" stroke-width="2"/>
    <text x="0" y="4" text-anchor="middle" fill="#FEF08A" font-family="monospace" font-size="13" font-weight="bold">#09</text>
  </g>

  <rect x="0" y="582" width="960" height="58" fill="#070B16"/>
  <line x1="0" y1="582" x2="960" y2="582" stroke="#F59E0B" stroke-width="2"/>
  <text x="24" y="617" fill="#E2E8F0" font-family="monospace" font-size="14" font-weight="bold">CAPTURE: 6 MIN BEFORE VAULT LOCKDOWN  |  GAUNTLET: UNTOUCHED  |  MIRROR TRACE: LEFT WALL</text>
</svg>`;
}

function buildFallbackAtriumSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="640" viewBox="0 0 960 640">
  <rect width="960" height="640" fill="#090D16"/>
  <rect x="44" y="96" width="170" height="310" rx="8" fill="#1E293B" stroke="#F59E0B" stroke-width="6"/>
  <rect x="115" y="205" width="42" height="65" fill="#DC2626"/>
  <circle cx="670" cy="295" r="95" fill="none" stroke="#FBBF24" stroke-width="5"/>
  <circle cx="670" cy="295" r="46" fill="#F59E0B" opacity="0.65"/>
</svg>`.replace('</svg>', `${buildAtriumOverlaySvg().replace(/^<svg[^>]*>|<\/svg>$/g, '')}</svg>`);
}

/**
 * Generates an uncompressed 16kHz 16-bit mono WAV encoding a 6-digit telephone/locker keypad sequence
 * (pure fundamental sine wave per key using the exact same R5_KEYPAD_AUDIO_SPEC as the UI keypad)
 * followed by a 7th pure-sine OPEN confirmation chime. Zero background hum or competing overtones.
 */
export function buildVaultBeaconWav(pinCode = '417925'): Buffer {
  const digits = String(pinCode || '417925')
    .replace(/[^0-9]/g, '')
    .slice(0, 6)
    .padEnd(6, '0')
    .split('');

  const {
    sampleRate,
    startLeadSec: startLead,
    toneDurSec: toneDur,
    gapDurSec: gapDur,
    openPauseSec: openPause,
    openDurSec: openDur,
    tailPadSec,
  } = R5_KEYPAD_WAV_TIMING;
  const durationSec = startLead + digits.length * (toneDur + gapDur) + openPause + openDur + tailPadSec;
  const totalSamples = Math.floor(sampleRate * durationSec);
  const pcm = Buffer.alloc(totalSamples * 2);

  const segments: Array<{ start: number; end: number; freq: number; isOpen: boolean }> = [];
  let cursor = startLead;
  for (const d of digits) {
    segments.push({
      start: cursor,
      end: cursor + toneDur,
      freq: R5_KEYPAD_AUDIO_SPEC[d],
      isOpen: false,
    });
    cursor += toneDur + gapDur;
  }
  cursor += openPause;
  segments.push({
    start: cursor,
    end: cursor + openDur,
    freq: R5_KEYPAD_AUDIO_SPEC.OPEN,
    isOpen: true,
  });

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    let sampleVal = 0;

    for (const seg of segments) {
      if (t >= seg.start && t <= seg.end) {
        const localT = t - seg.start;
        const len = seg.end - seg.start;
        const attack = Math.min(1, localT / 0.012);
        const release = Math.min(1, (len - localT) / 0.018);
        const decay = Math.exp((seg.isOpen ? -1.4 : -1.8) * (localT / Math.max(0.05, len)));
        const env = attack * decay * release;
        // Pure fundamental sine wave at exact R5_KEYPAD_AUDIO_SPEC frequency matching WebAudio keypad
        sampleVal = Math.sin(2 * Math.PI * seg.freq * localT) * env * 0.72;
        break;
      }
    }

    const clamped = Math.max(-1, Math.min(1, sampleVal));
    pcm.writeInt16LE(Math.round(clamped * 32767), i * 2);
  }

  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);

  return Buffer.concat([header, pcm]);
}

async function resolveConfiguredGate3Pin(): Promise<string> {
  try {
    const res = await pool.query<{ correct_answer_json: any }>(
      `SELECT correct_answer_json
         FROM r5_questions
        WHERE gate_number = 3 AND COALESCE(question_role, 'CORE') = 'CORE' AND is_active = TRUE
        ORDER BY display_order ASC LIMIT 1`
    );
    const raw = String(res.rows[0]?.correct_answer_json ?? '');
    const digits = raw.replace(/[^0-9]/g, '');
    return digits.length >= 6 ? digits.slice(0, 6) : '417925';
  } catch {
    return '417925';
  }
}

export async function getRound5NarrativeAsset(mediaKey: string): Promise<GeneratedRound5Asset | null> {
  if (mediaKey !== 'vault-img-01' && mediaKey !== 'vault-aud-01') return null;

  const pinCode = mediaKey === 'vault-aud-01' ? await resolveConfiguredGate3Pin() : '';
  const cacheKey = mediaKey === 'vault-aud-01' ? `vault-aud-01:${pinCode}` : 'vault-img-01';

  const cached = cachedAssets.get(cacheKey);
  if (cached) return cached;
  const pending = inFlightAssets.get(cacheKey);
  if (pending) return pending;

  const loader = (async (): Promise<GeneratedRound5Asset | null> => {
    if (mediaKey === 'vault-img-01') {
      const atriumPath = path.resolve(__dirname, '../../assets/competition/r5_ch1_atrium.png');
      let pngBuffer: Buffer;
      if (fs.existsSync(atriumPath)) {
        const photoLayer = await sharp(atriumPath).resize(960, 540, { fit: 'inside' }).png().toBuffer();
        pngBuffer = await sharp({
          create: { width: 960, height: 640, channels: 4, background: { r: 7, g: 11, b: 22, alpha: 1 } },
        })
          .composite([
            { input: photoLayer, top: 42, left: 0 },
            { input: Buffer.from(buildAtriumOverlaySvg()), top: 0, left: 0 },
          ])
          .png({ compressionLevel: 9 })
          .toBuffer();
      } else {
        pngBuffer = await sharp(Buffer.from(buildFallbackAtriumSvg())).png({ compressionLevel: 9 }).toBuffer();
      }
      const asset: GeneratedRound5Asset = {
        mediaKey: 'vault-img-01',
        mimeType: 'image/png',
        buffer: pngBuffer,
        sha256: crypto.createHash('sha256').update(pngBuffer).digest('hex'),
        byteLength: pngBuffer.byteLength,
        opaqueFilename: 'vault-img-01.png',
        licenseNote: 'Original generated Citadel Atrium mystery scene (960x640 lossless PNG, zero external deps).',
      };
      cachedAssets.set(cacheKey, asset);
      return asset;
    }

    const wavBuffer = buildVaultBeaconWav(pinCode);
    const asset: GeneratedRound5Asset = {
      mediaKey: 'vault-aud-01',
      mimeType: 'audio/wav',
      buffer: wavBuffer,
      sha256: crypto.createHash('sha256').update(wavBuffer).digest('hex'),
      byteLength: wavBuffer.byteLength,
      opaqueFilename: 'vault-aud-01.wav',
      licenseNote: 'Programmatic 16kHz 16-bit mono 7-tone Pure-Sine Locker Keypad WAV (exact match to keypad frequency table).',
    };
    cachedAssets.set(cacheKey, asset);
    return asset;
  })().finally(() => {
    inFlightAssets.delete(cacheKey);
  });

  inFlightAssets.set(cacheKey, loader);
  return loader;
}

export async function getRound5AssetInventorySummary() {
  const [img, aud] = await Promise.all([
    getRound5NarrativeAsset('vault-img-01'),
    getRound5NarrativeAsset('vault-aud-01'),
  ]);
  return [img, aud].filter(Boolean).map((a) => ({
    mediaKey: a!.mediaKey,
    mimeType: a!.mimeType,
    byteLength: a!.byteLength,
    sha256: a!.sha256,
    opaqueFilename: a!.opaqueFilename,
    licenseNote: a!.licenseNote,
  }));
}
