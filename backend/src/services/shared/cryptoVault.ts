import crypto from 'crypto';
import { env } from '../../config/env';

export interface EncryptedSecretPayload {
  encryptedSecret: string;
  ivHex: string;
  authTagHex: string;
  fingerprintHex: string;
}

export function scrubProviderSecrets(text: string, extraSecrets: Array<string | null | undefined> = []): string {
  let clean = text
    .replace(/AIza[0-9A-Za-z\-_]{10,}/g, '[REDACTED_KEY]')
    .replace(/Bearer\s+[0-9A-Za-z\-_.]{12,}/gi, 'Bearer [REDACTED_TOKEN]');
  for (const s of extraSecrets) {
    if (typeof s === 'string' && s.trim().length >= 8) {
      clean = clean.split(s.trim()).join('[REDACTED]');
    }
  }
  return clean;
}

function getDerivedVaultKey(): Buffer {
  const masterSecret = env.GEMINI_KEY_ENCRYPTION_SECRET || env.SESSION_SECRET;
  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      Buffer.from(masterSecret, 'utf8'),
      Buffer.from('operation-doomsday-gemini-key-v1', 'utf8'),
      Buffer.from('aes-256-gcm', 'utf8'),
      32
    )
  );
}

export function encryptVaultSecret(rawSecret: string): EncryptedSecretPayload {
  const key = getDerivedVaultKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(rawSecret, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const fingerprintHex = crypto.createHmac('sha256', key).update(rawSecret, 'utf8').digest('hex');

  return {
    encryptedSecret: encrypted.toString('base64'),
    ivHex: iv.toString('hex'),
    authTagHex: authTag.toString('hex'),
    fingerprintHex,
  };
}

export function decryptVaultSecret(payload: {
  encryptedSecret: string;
  ivHex: string;
  authTagHex: string;
}): string {
  const key = getDerivedVaultKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(payload.ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(payload.authTagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(payload.encryptedSecret, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}
