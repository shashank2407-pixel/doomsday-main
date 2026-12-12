import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { pool } from '../db/pool';

export interface GeneratedRound5Asset {
  mediaKey: 'vault-img-01' | 'vault-aud-01' | 'vault-docv-01';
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
  // Positioned over the 1024x576 abandoned lab photo resized to 960x540 at top=42
  return `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="640" viewBox="0 0 960 640">
  <defs>
    <radialGradient id="wallPatch" cx="48%" cy="48%" r="54%">
      <stop offset="0%" stop-color="#7c786e" stop-opacity="0.99"/>
      <stop offset="68%" stop-color="#726e64" stop-opacity="0.97"/>
      <stop offset="92%" stop-color="#69655c" stop-opacity="0.72"/>
      <stop offset="100%" stop-color="#636058" stop-opacity="0"/>
    </radialGradient>
    <clipPath id="mirrorGlassClip">
      <polygon points="116,214 198,236 198,396 122,428"/>
    </clipPath>
    <linearGradient id="mirrorGlass" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#2e3431" stop-opacity="0.88"/>
      <stop offset="55%" stop-color="#262b29" stop-opacity="0.82"/>
      <stop offset="100%" stop-color="#1f2422" stop-opacity="0.90"/>
    </linearGradient>
  </defs>

  <!-- Top Archive Header -->
  <rect x="0" y="0" width="960" height="42" fill="#070B16"/>
  <text x="24" y="27" fill="#FDE68A" font-family="monospace" font-size="15" font-weight="bold">ABANDONED RESEARCH FACILITY // LAB B-02 // POWER: ACTIVE</text>
  <text x="735" y="27" fill="#CBD5E1" font-family="monospace" font-size="13">960x640 • EVIDENCE EV5-01</text>

  <!-- Right Wall: weathered concrete plaster masking previous chalk completely, leaving parts obscured -->
  <ellipse cx="786" cy="276" rx="116" ry="136" fill="url(#wallPatch)"/>
  <g transform="translate(705, 224) skewY(6)" fill="#e7e5dd" font-family="serif" opacity="0.65">
    <text x="12" y="24" font-size="22" font-style="italic">det</text>
    <text x="50" y="18" font-size="19">[ 8  _ ]</text>
    <text x="50" y="42" font-size="19">[ 2  5 ]</text>
    <text x="8" y="78" font-size="21">+ 4! + _² + √81 = ?</text>
    <!-- Concrete flaking over missing values -->
    <polygon points="88,4 106,0 109,21 90,23" fill="#6f6b61" opacity="0.92"/>
    <polygon points="62,60 84,56 87,79 64,82" fill="#6d695f" opacity="0.90"/>
  </g>

  <!-- Tall Standing Mirror on Left: strictly clipped inside mirror glass -->
  <polygon points="116,214 198,236 198,396 122,428" fill="url(#mirrorGlass)"/>
  <g clip-path="url(#mirrorGlassClip)">
    <g transform="translate(121, 246) skewY(11)">
      <text x="3" y="18" font-family="serif" font-size="12.5" font-weight="bold" fill="#e2e8f0" opacity="0.9">det [ 8  3 ]</text>
      <text x="22" y="34" font-family="serif" font-size="12.5" font-weight="bold" fill="#e2e8f0" opacity="0.9">[ 2  5 ]</text>
      <text x="3" y="58" font-family="serif" font-size="12" font-weight="bold" fill="#fde68a" opacity="0.92">+ 4! + 5² + √81</text>
      <!-- Subtle dust scratch lines across mirror glass -->
      <line x1="2" y1="68" x2="72" y2="66" stroke="#94a3b8" stroke-width="0.6" opacity="0.35"/>
      <!-- Subtle partially obscured V-01 research badge reflection near bottom glass edge -->
      <g transform="translate(10, 96) rotate(-5)" opacity="0.58">
        <rect x="0" y="0" width="44" height="19" rx="2" fill="#1e293b" stroke="#94a3b8" stroke-width="0.9" stroke-dasharray="3,2"/>
        <text x="6" y="13.5" font-family="monospace" font-size="10.5" font-weight="bold" fill="#cbd5e1">V-01</text>
      </g>
    </g>
  </g>

  <!-- Bottom Evidence Footer -->
  <rect x="0" y="582" width="960" height="58" fill="#070B16"/>
  <line x1="0" y1="582" x2="960" y2="582" stroke="#F59E0B" stroke-width="2"/>
  <text x="24" y="617" fill="#E2E8F0" font-family="monospace" font-size="14" font-weight="bold">LEGACY TERMINAL: IDENTITY VERIFICATION REQUIRED  |  WALL FORMULA OBSCURED — CHECK REFLECTION</text>
</svg>`;
}

function buildFallbackAtriumSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="640" viewBox="0 0 960 640">
  <rect width="960" height="640" fill="#090D16"/>
  <rect x="110" y="210" width="120" height="230" rx="6" fill="#1E293B" stroke="#F59E0B" stroke-width="4"/>
  <rect x="290" y="295" width="180" height="130" rx="6" fill="#111827" stroke="#10B981" stroke-width="3"/>
</svg>`.replace('</svg>', `${buildAtriumOverlaySvg().replace(/^<svg[^>]*>|<\/svg>$/g, '')}</svg>`);
}

/**
 * Generates an atmospheric 10-second 16kHz 16-bit mono WAV representing Doctor V's sealed archive tape recording
 * (played during Scene 7 alongside synchronized monologue text; locked until CANON EVENT verification).
 */
export function buildDoctorVFinalRecordingWav(): Buffer {
  const sampleRate = 16000;
  const durationSec = 10.0;
  const totalSamples = Math.floor(sampleRate * durationSec);
  const pcm = Buffer.alloc(totalSamples * 2);

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const fadeIn = Math.min(1, t / 0.8);
    const fadeOut = Math.min(1, Math.max(0, (durationSec - t) / 1.2));
    // Warm sombre harmonic drone + subtle tape flutter + slow cadence pulses
    const drone =
      Math.sin(2 * Math.PI * 110 * t) * 0.24 +
      Math.sin(2 * Math.PI * 164.81 * t) * 0.14 +
      Math.sin(2 * Math.PI * 220 * t) * 0.08 * (0.6 + 0.4 * Math.sin(2 * Math.PI * 0.35 * t));
    // Soft archive chime punctuation at 1.2s, 4.4s, 7.6s
    let chime = 0;
    for (const mark of [1.2, 4.4, 7.6]) {
      const dt = t - mark;
      if (dt >= 0 && dt <= 1.1) {
        chime += Math.sin(2 * Math.PI * 440 * dt) * Math.exp(-3.4 * dt) * 0.16;
      }
    }
    const sample = Math.max(-1, Math.min(1, (drone + chime) * fadeIn * fadeOut));
    pcm.writeInt16LE(Math.round(sample * 32767), i * 2);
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
  if (mediaKey !== 'vault-img-01' && mediaKey !== 'vault-aud-01' && mediaKey !== 'vault-docv-01') return null;

  const pinCode = mediaKey === 'vault-aud-01' ? await resolveConfiguredGate3Pin() : '';
  const cacheKey = mediaKey === 'vault-aud-01' ? `vault-aud-01:${pinCode}` : mediaKey;

  const cached = cachedAssets.get(cacheKey);
  if (cached) return cached;
  const pending = inFlightAssets.get(cacheKey);
  if (pending) return pending;

  const loader = (async (): Promise<GeneratedRound5Asset | null> => {
    if (mediaKey === 'vault-img-01') {
      const labPath = path.resolve(__dirname, '../../assets/competition/r5_ch1_lab.jpg');
      const fallbackPath = path.resolve(__dirname, '../../assets/competition/r5_ch1_atrium.png');
      const srcPath = fs.existsSync(labPath) ? labPath : fallbackPath;
      let pngBuffer: Buffer;
      if (fs.existsSync(srcPath)) {
        const photoLayer = await sharp(srcPath).resize(960, 540, { fit: 'inside' }).png().toBuffer();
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
        licenseNote: 'Abandoned research facility still with mirror mathematical reflection and V-01 trace (960x640 lossless PNG).',
      };
      cachedAssets.set(cacheKey, asset);
      return asset;
    }

    if (mediaKey === 'vault-docv-01') {
      const wavBuffer = buildDoctorVFinalRecordingWav();
      const asset: GeneratedRound5Asset = {
        mediaKey: 'vault-docv-01',
        mimeType: 'audio/wav',
        buffer: wavBuffer,
        sha256: crypto.createHash('sha256').update(wavBuffer).digest('hex'),
        byteLength: wavBuffer.byteLength,
        opaqueFilename: 'vault-docv-01.wav',
        licenseNote: 'Pre-rendered 10s 16kHz Doctor V archive recording audio bed (unlocked strictly after CANON EVENT reveal).',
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
  const [img, aud, docv] = await Promise.all([
    getRound5NarrativeAsset('vault-img-01'),
    getRound5NarrativeAsset('vault-aud-01'),
    getRound5NarrativeAsset('vault-docv-01'),
  ]);
  return [img, aud, docv].filter(Boolean).map((a) => ({
    mediaKey: a!.mediaKey,
    mimeType: a!.mimeType,
    byteLength: a!.byteLength,
    sha256: a!.sha256,
    opaqueFilename: a!.opaqueFilename,
    licenseNote: a!.licenseNote,
  }));
}
