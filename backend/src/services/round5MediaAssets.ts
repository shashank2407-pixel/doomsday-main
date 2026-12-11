import crypto from 'crypto';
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

function buildCorridorStillSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="640" viewBox="0 0 960 640">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#050811"/>
      <stop offset="100%" stop-color="#0c1528"/>
    </linearGradient>
    <radialGradient id="thermalGlow" cx="62%" cy="46%" r="28%">
      <stop offset="0%" stop-color="#f59e0b" stop-opacity="0.45"/>
      <stop offset="65%" stop-color="#dc2626" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="#050811" stop-opacity="0"/>
    </radialGradient>
  </defs>

  <rect width="960" height="640" fill="url(#bg)"/>
  <rect width="960" height="640" fill="url(#thermalGlow)"/>

  <!-- Subtle optical grid -->
  <g stroke="#1e293b" stroke-width="1" opacity="0.45">
    <line x1="0" y1="120" x2="960" y2="120"/><line x1="0" y1="240" x2="960" y2="240"/>
    <line x1="0" y1="360" x2="960" y2="360"/><line x1="0" y1="480" x2="960" y2="480"/>
    <line x1="160" y1="0" x2="160" y2="640"/><line x1="320" y1="0" x2="320" y2="640"/>
    <line x1="480" y1="0" x2="480" y2="640"/><line x1="640" y1="0" x2="640" y2="640"/>
    <line x1="800" y1="0" x2="800" y2="640"/>
  </g>

  <!-- Header HUD -->
  <rect x="28" y="24" width="904" height="50" rx="6" fill="#091020" stroke="#334155" stroke-width="1.5"/>
  <text x="46" y="54" fill="#94a3b8" font-family="monospace" font-size="16" font-weight="bold">OPTICAL FEED // CAM-07B // SECTOR 7 CORRIDOR</text>
  <text x="690" y="54" fill="#38bdf8" font-family="monospace" font-size="16" font-weight="bold">22:38:00 CET (+01:00)</text>

  <!-- Upper-Left Reflected Console Glass Panel (LAT-WEST-02 + Badge #009 glow) -->
  <g transform="translate(46, 102)">
    <rect width="278" height="196" rx="8" fill="#081224" stroke="#38bdf8" stroke-width="2" opacity="0.95"/>
    <text x="16" y="28" fill="#7dd3fc" font-family="monospace" font-size="13" font-weight="bold">GLASS REFLECTION TRACE</text>
    <text x="16" y="48" fill="#94a3b8" font-family="monospace" font-size="12">WORKSTATION: LAT-WEST-02</text>
    <rect x="16" y="64" width="246" height="112" rx="6" fill="#040914" stroke="#0ea5e9" stroke-dasharray="4 4" stroke-width="1.5"/>
    <text x="34" y="96" fill="#bae6fd" font-family="monospace" font-size="13">OPTICAL BADGE MIRROR</text>
    <text x="44" y="148" fill="#38bdf8" font-family="monospace" font-size="44" font-weight="bold" letter-spacing="4">#009</text>
    <text x="168" y="142" fill="#22c55e" font-family="monospace" font-size="12">AUTH OK</text>
  </g>

  <!-- Central Vault B Bulkhead & Overheated Coolant Conduit C Schematic -->
  <g transform="translate(360, 102)">
    <rect width="572" height="398" rx="10" fill="#070d1b" stroke="#475569" stroke-width="2"/>
    <text x="20" y="30" fill="#cbd5e1" font-family="monospace" font-size="14" font-weight="bold">AETHER-IX VAULT CORRIDOR THERMAL SCHEMATIC</text>

    <!-- Vault Core Ring -->
    <circle cx="290" cy="205" r="118" fill="none" stroke="#334155" stroke-width="16"/>
    <circle cx="290" cy="205" r="118" fill="none" stroke="#f59e0b" stroke-width="6" stroke-dasharray="42 18"/>
    <circle cx="290" cy="205" r="68" fill="#1e1b0a" stroke="#ef4444" stroke-width="3"/>
    <text x="290" y="198" text-anchor="middle" fill="#fef08a" font-family="monospace" font-size="28" font-weight="bold">445 K</text>
    <text x="290" y="222" text-anchor="middle" fill="#fca5a5" font-family="monospace" font-size="12">SAFE CAP: 380 K</text>

    <!-- Coolant Conduit C -->
    <rect x="34" y="182" width="128" height="46" rx="4" fill="#1f1408" stroke="#f59e0b" stroke-width="2"/>
    <text x="46" y="202" fill="#fde68a" font-family="monospace" font-size="12" font-weight="bold">CONDUIT C</text>
    <text x="46" y="218" fill="#fbbf24" font-family="monospace" font-size="11">DELTA-09 ACTIVE</text>

    <!-- Valve Marker -->
    <rect x="424" y="182" width="124" height="46" rx="4" fill="#172033" stroke="#64748b" stroke-width="1.5"/>
    <text x="436" y="202" fill="#e2e8f0" font-family="monospace" font-size="12">VAULT SEAL</text>
    <text x="436" y="218" fill="#94a3b8" font-family="monospace" font-size="11">PENDING (-6m)</text>
  </g>

  <!-- Corridor Status Panel left-lower -->
  <g transform="translate(46, 322)">
    <rect width="278" height="178" rx="8" fill="#091020" stroke="#334155" stroke-width="1.5"/>
    <text x="16" y="28" fill="#cbd5e1" font-family="monospace" font-size="13" font-weight="bold">OPTICAL SENSOR METADATA</text>
    <text x="16" y="56" fill="#94a3b8" font-family="monospace" font-size="12">BASELINE FIRMWARE: FW-40S</text>
    <text x="16" y="80" fill="#fbbf24" font-family="monospace" font-size="12">ACTIVE RUNNING:    FW-88R</text>
    <text x="16" y="104" fill="#fca5a5" font-family="monospace" font-size="12">SCRAM INTERRUPT:   SUPPRESSED</text>
    <text x="16" y="128" fill="#94a3b8" font-family="monospace" font-size="12">OUTER BULKHEAD-N:  OPEN</text>
    <text x="16" y="152" fill="#94a3b8" font-family="monospace" font-size="12">HASH: 960x640-LOSSLESS</text>
  </g>

  <!-- Bottom Burn-In Telemetry Footer -->
  <rect x="28" y="524" width="904" height="84" rx="8" fill="#140c08" stroke="#f59e0b" stroke-width="2"/>
  <text x="48" y="556" fill="#fbbf24" font-family="monospace" font-size="16" font-weight="bold">CORE TELEMETRY BURN-IN // LIMITER OVERRIDE DETECTED</text>
  <text x="48" y="588" fill="#fef3c7" font-family="monospace" font-size="20" font-weight="bold">THERMAL CAP OVERRIDDEN BY: FW-88R  |  BYPASS: DELTA-09  |  TEMP: 445 K</text>
</svg>`;
}

/**
 * Generates an uncompressed 8kHz 16-bit mono WAV (~99 KB) encoding a repeating
 * 3-cluster acoustic pulse beacon: 4 pulses, silence, 1 pulse, silence, 7 pulses (= 4-1-7).
 */
function buildVaultBeaconWav(): Buffer {
  const sampleRate = 8000;
  const durationSec = 6.2;
  const totalSamples = Math.floor(sampleRate * durationSec);
  const pcm = Buffer.alloc(totalSamples * 2);

  // Define tone intervals in [startSec, endSec] matching accessibility_json pulse clusters!
  const pulses: Array<[number, number]> = [
    // Cluster A: 4 clear pulses (0.40s - 1.75s)
    [0.42, 0.62],
    [0.74, 0.94],
    [1.06, 1.26],
    [1.38, 1.58],
    // Cluster B: 1 clear pulse (2.55s - 2.85s)
    [2.58, 2.80],
    // Cluster C: 7 clear pulses (3.65s - 5.85s)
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
    let sampleVal = Math.sin(2 * Math.PI * 220 * t) * 0.03; // faint carrier floor

    for (const [s, e] of pulses) {
      if (t >= s && t <= e) {
        const localT = t - s;
        const len = e - s;
        // 15ms smooth attack/release envelope to prevent clicking
        const env = Math.min(1, localT / 0.015, (len - localT) / 0.015);
        sampleVal += Math.sin(2 * Math.PI * 660 * t) * 0.65 * Math.max(0, env);
        break;
      }
    }

    const clamped = Math.max(-1, Math.min(1, sampleVal));
    pcm.writeInt16LE(Math.round(clamped * 32767), i * 2);
  }

  // Standard 44-byte RIFF/WAVE header
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // PCM linear
  header.writeUInt16LE(1, 22); // mono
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

  if (mediaKey === 'vault-img-01') {
    const pngBuffer = await sharp(Buffer.from(buildCorridorStillSvg()))
      .png({ compressionLevel: 9, palette: true })
      .toBuffer();
    const asset: GeneratedRound5Asset = {
      mediaKey: 'vault-img-01',
      mimeType: 'image/png',
      buffer: pngBuffer,
      sha256: crypto.createHash('sha256').update(pngBuffer).digest('hex'),
      byteLength: pngBuffer.byteLength,
      opaqueFilename: 'vault-img-01.png',
      licenseNote: 'Programmatic deterministic SVG->PNG telemetry frame (0 external deps, EXIF stripped).',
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
    licenseNote: 'Programmatic 8kHz 16-bit mono PCM synthesized beacon (~99 KB, offline-capable).',
  };
  cachedAssets.set(mediaKey, asset);
  return asset;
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
