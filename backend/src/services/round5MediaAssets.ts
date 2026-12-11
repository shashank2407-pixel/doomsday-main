import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';

export interface GeneratedRound5Asset {
  mediaKey: 'vault-img-01' | 'vault-aud-01';
  mimeType: 'image/png' | 'audio/wav';
  buffer: Buffer;
  sha256: string;
  byteLength: number;
  opaqueFilename: string;
  licenseNote: string;
}

const cachedAssets = new Map<string, GeneratedRound5Asset>();
const inFlightAssets = new Map<string, Promise<GeneratedRound5Asset | null>>();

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
 * Generates an uncompressed 8kHz 16-bit mono WAV (~99 KB) encoding a warm musical
 * 3-cluster Citadel emergency chime beacon: 4 chimes, pause, 1 chime, pause, 7 chimes (= 4-1-7).
 */
function buildVaultBeaconWav(): Buffer {
  const sampleRate = 8000;
  const durationSec = 6.2;
  const totalSamples = Math.floor(sampleRate * durationSec);
  const pcm = Buffer.alloc(totalSamples * 2);

  const pulses: Array<[number, number]> = [
    // Cluster A: 4 resonant chimes (0.40s - 1.75s)
    [0.42, 0.62],
    [0.74, 0.94],
    [1.06, 1.26],
    [1.38, 1.58],
    // Cluster B: 1 resonant chime (2.55s - 2.85s)
    [2.58, 2.82],
    // Cluster C: 7 resonant chimes (3.65s - 5.85s)
    [3.68, 3.86],
    [3.96, 4.14],
    [4.24, 4.42],
    [4.52, 4.70],
    [4.80, 4.98],
    [5.08, 5.26],
    [5.36, 5.54],
  ];

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    let sampleVal = Math.sin(2 * Math.PI * 196 * t) * 0.025; // gentle warm room hum

    for (const [s, e] of pulses) {
      if (t >= s && t <= e) {
        const localT = t - s;
        const len = e - s;
        // Bell chime attack + exponential harmonic tail (cleanly audible on laptop speakers)
        const attack = Math.min(1, localT / 0.012);
        const decay = Math.exp(-3.8 * (localT / Math.max(0.05, len)));
        const env = attack * decay * Math.min(1, (len - localT) / 0.015);
        const bell =
          Math.sin(2 * Math.PI * 523.25 * t) * 0.50 + // C5 fundamental
          Math.sin(2 * Math.PI * 783.99 * t) * 0.25 + // G5 harmonic fifth
          Math.sin(2 * Math.PI * 1046.5 * t) * 0.12;  // C6 shimmer
        sampleVal += bell * env * 0.72;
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

export async function getRound5NarrativeAsset(mediaKey: string): Promise<GeneratedRound5Asset | null> {
  if (mediaKey !== 'vault-img-01' && mediaKey !== 'vault-aud-01') return null;
  const cached = cachedAssets.get(mediaKey);
  if (cached) return cached;
  const pending = inFlightAssets.get(mediaKey);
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
      cachedAssets.set(mediaKey, asset);
      return asset;
    }

    const wavBuffer = buildVaultBeaconWav();
    const asset: GeneratedRound5Asset = {
      mediaKey: 'vault-aud-01',
      mimeType: 'audio/wav',
      buffer: wavBuffer,
      sha256: crypto.createHash('sha256').update(wavBuffer).digest('hex'),
      byteLength: wavBuffer.byteLength,
      opaqueFilename: 'vault-aud-01.wav',
      licenseNote: 'Programmatic 8kHz 16-bit mono harmonic chime beacon (~99 KB WAV, offline-capable).',
    };
    cachedAssets.set(mediaKey, asset);
    return asset;
  })().finally(() => {
    inFlightAssets.delete(mediaKey);
  });

  inFlightAssets.set(mediaKey, loader);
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
