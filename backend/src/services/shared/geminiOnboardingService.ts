import crypto from 'crypto';
import { env } from '../../config/env';
import { pool, withTransaction } from '../../db/pool';
import { clearSessionCache } from '../../middleware/authMiddleware';
import { writeAuditLog } from './auditService';

export const REQUIRED_GEMINI_MODEL = env.GEMINI_MODEL;

function getDerivedAesKey(): Buffer {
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

export function encryptGeminiApiKey(rawKey: string): {
  encryptedKey: string;
  ivHex: string;
  authTagHex: string;
  fingerprintHex: string;
} {
  const key = getDerivedAesKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(rawKey, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const fingerprintHex = crypto.createHmac('sha256', key).update(rawKey, 'utf8').digest('hex');

  return {
    encryptedKey: encrypted.toString('base64'),
    ivHex: iv.toString('hex'),
    authTagHex: authTag.toString('hex'),
    fingerprintHex,
  };
}

export function decryptGeminiApiKey(payload: {
  encryptedKey: string;
  ivHex: string;
  authTagHex: string;
}): string {
  const key = getDerivedAesKey();
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(payload.ivHex, 'hex')
  );
  decipher.setAuthTag(Buffer.from(payload.authTagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(payload.encryptedKey, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

function classifyGoogleVerificationFailure(status: number, rawBodyText: string, model: string): {
  statusCode: number;
  code: string;
  message: string;
} {
  let googleStatus = '';
  let googleReason = '';
  let googleMessage = '';

  try {
    const parsed = JSON.parse(rawBodyText);
    googleStatus = String(parsed?.error?.status ?? '');
    googleMessage = String(parsed?.error?.message ?? '');
    const details = Array.isArray(parsed?.error?.details) ? parsed.error.details : [];
    for (const d of details) {
      if (d?.reason) googleReason = String(d.reason);
    }
  } catch {
    googleMessage = rawBodyText.slice(0, 200);
  }

  const combined = `${googleStatus} ${googleReason} ${googleMessage}`.toUpperCase();

  if (status === 429 || combined.includes('RESOURCE_EXHAUSTED') || combined.includes('QUOTA') || combined.includes('RATE_LIMIT')) {
    return {
      statusCode: 429,
      code: 'API_QUOTA_EXHAUSTED',
      message: `API quota is exhausted for this Gemini key. Check your Google AI Studio quota or generate a fresh key with available quota.`,
    };
  }

  if (
    status === 404 ||
    combined.includes('NOT_FOUND') ||
    (combined.includes('MODEL') && (combined.includes('NOT SUPPORTED') || combined.includes('NOT FOUND') || combined.includes('UNAVAILABLE')))
  ) {
    return {
      statusCode: 403,
      code: 'MODEL_ACCESS_DENIED',
      message: `This API key does not have access to the required Gemini 2.5 model (${model}).`,
    };
  }

  if (
    combined.includes('API_KEY_INVALID') ||
    combined.includes('API KEY NOT VALID') ||
    combined.includes('EXPIRED') ||
    combined.includes('REVOKED') ||
    (status === 400 && (combined.includes('API KEY') || combined.includes('INVALID_ARGUMENT')))
  ) {
    return {
      statusCode: 400,
      code: 'INVALID_API_KEY',
      message: 'This Gemini API key is invalid, expired, or revoked. Generate a valid key in Google AI Studio and try again.',
    };
  }

  if (status === 401 || status === 403 || combined.includes('PERMISSION_DENIED') || combined.includes('API_KEY_SERVICE_BLOCKED')) {
    return {
      statusCode: 403,
      code: 'API_KEY_RESTRICTED',
      message: `This API key is restricted or lacks permission for Gemini 2.5 (${model}). Verify key restrictions and Generative Language API access in Google AI Studio.`,
    };
  }

  if (status >= 500) {
    return {
      statusCode: 502,
      code: 'VERIFICATION_SERVICE_ERROR',
      message: `Google Gemini verification service is temporarily unavailable (HTTP ${status}). Please retry in a moment.`,
    };
  }

  return {
    statusCode: 400,
    code: 'VERIFICATION_FAILED',
    message: `Could not verify this Gemini API key for ${model} (HTTP ${status}). Check the key and try again.`,
  };
}

/**
 * Performs an authentic server-side verification call against Google's Gemini 2.5 API
 * without ever embedding the secret in URLs or logs.
 */
async function verifyKeyWithGoogleGemini(cleanKey: string): Promise<{ model: string }> {
  const model = REQUIRED_GEMINI_MODEL;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': cleanKey,
      },
      signal: AbortSignal.timeout(12_000),
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: 'Reply with OK' }] }],
        generationConfig: {
          maxOutputTokens: 4,
          temperature: 0,
        },
      }),
    });
  } catch {
    throw Object.assign(
      new Error('Unable to reach Google Gemini verification servers. Please check network connectivity and retry.'),
      { statusCode: 502, code: 'VERIFICATION_NETWORK_ERROR' }
    );
  }

  if (!res.ok) {
    const bodyText = await res.text().catch(() => '');
    const classified = classifyGoogleVerificationFailure(res.status, bodyText, model);
    throw Object.assign(new Error(classified.message), {
      statusCode: classified.statusCode,
      code: classified.code,
    });
  }

  const data = (await res.json().catch(() => null)) as any;
  const hasCandidate =
    Array.isArray(data?.candidates) &&
    data.candidates.length > 0 &&
    Boolean(data.candidates[0]?.content);

  if (!hasCandidate) {
    throw Object.assign(
      new Error(`Gemini verification returned an unexpected response for ${model}. Please retry.`),
      { statusCode: 502, code: 'VERIFICATION_SERVICE_ERROR' }
    );
  }

  return { model };
}

export async function getParticipantOnboardingStatus(userId: string) {
  const { rows } = await pool.query(
    `SELECT u.api_onboarding_completed, u.api_key_status, u.api_key_verified_at,
            u.api_key_updated_at, u.api_key_last_error, u.api_key_replacement_count,
            k.verified_model, k.key_version
       FROM users u
       LEFT JOIN participant_gemini_keys k ON k.user_id = u.id
      WHERE u.id = $1`,
    [userId]
  );
  const row = rows[0];
  if (!row) {
    throw Object.assign(new Error('Participant account not found.'), { statusCode: 404, code: 'NOT_FOUND' });
  }
  return {
    onboardingCompleted: Boolean(row.api_onboarding_completed),
    verificationStatus: row.api_key_status as 'NOT_SUBMITTED' | 'FAILED' | 'VERIFIED',
    verifiedAt: row.api_key_verified_at,
    updatedAt: row.api_key_updated_at,
    lastErrorCode: row.api_key_last_error,
    replacementCount: Number(row.api_key_replacement_count ?? 0),
    requiredModel: REQUIRED_GEMINI_MODEL,
    verifiedModel: row.verified_model ?? null,
    keyVersion: row.key_version ? Number(row.key_version) : 0,
  };
}

export async function submitAndVerifyParticipantGeminiKey(params: {
  userId: string;
  role: string;
  rawApiKey: string;
  ipAddress?: string;
}) {
  if (params.role !== 'TEAM') {
    throw Object.assign(new Error('Only participant accounts require API key onboarding.'), {
      statusCode: 403,
      code: 'PARTICIPANT_ONLY',
    });
  }

  const cleanKey = typeof params.rawApiKey === 'string' ? params.rawApiKey.trim() : '';
  if (cleanKey.length === 0) {
    throw Object.assign(new Error('Please enter your Google Gemini 2.5 API key.'), {
      statusCode: 422,
      code: 'MISSING_API_KEY',
    });
  }
  if (/[\s\r\n\0]/.test(cleanKey) || cleanKey.length < 16 || cleanKey.length > 256) {
    throw Object.assign(
      new Error('The submitted API key format is invalid. Copy the exact single-line key from Google AI Studio without spaces.'),
      { statusCode: 400, code: 'INVALID_API_KEY' }
    );
  }

  try {
    const verified = await verifyKeyWithGoogleGemini(cleanKey);
    const encrypted = encryptGeminiApiKey(cleanKey);

    const saved = await withTransaction(async (client) => {
      const userRes = await client.query<{ api_onboarding_completed: boolean }>(
        `SELECT api_onboarding_completed FROM users WHERE id = $1 FOR UPDATE`,
        [params.userId]
      );
      if (userRes.rows.length === 0) {
        throw Object.assign(new Error('Participant account not found.'), { statusCode: 404, code: 'NOT_FOUND' });
      }

      const existingKeyRes = await client.query<{ key_version: number }>(
        `SELECT key_version FROM participant_gemini_keys WHERE user_id = $1 FOR UPDATE`,
        [params.userId]
      );
      const isReplacement = existingKeyRes.rows.length > 0;

      const keyUpsert = await client.query<{
        verified_model: string;
        key_version: number;
        verified_at: string;
        updated_at: string;
      }>(
        `INSERT INTO participant_gemini_keys
          (user_id, encrypted_key, key_iv, key_auth_tag, key_fingerprint, verified_model, key_version, verified_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, 1, NOW(), NOW())
         ON CONFLICT (user_id) DO UPDATE
         SET encrypted_key = EXCLUDED.encrypted_key,
             key_iv = EXCLUDED.key_iv,
             key_auth_tag = EXCLUDED.key_auth_tag,
             key_fingerprint = EXCLUDED.key_fingerprint,
             verified_model = EXCLUDED.verified_model,
             key_version = participant_gemini_keys.key_version + 1,
             verified_at = NOW(),
             updated_at = NOW()
         RETURNING verified_model, key_version, verified_at, updated_at`,
        [
          params.userId,
          encrypted.encryptedKey,
          encrypted.ivHex,
          encrypted.authTagHex,
          encrypted.fingerprintHex,
          verified.model,
        ]
      );

      const userUpd = await client.query<{
        api_onboarding_completed: boolean;
        api_key_status: string;
        api_key_verified_at: string;
        api_key_updated_at: string;
        api_key_replacement_count: number;
      }>(
        `UPDATE users
            SET api_onboarding_completed = TRUE,
                api_key_status = 'VERIFIED',
                api_key_verified_at = NOW(),
                api_key_updated_at = NOW(),
                api_key_last_error = NULL,
                api_key_replacement_count = api_key_replacement_count + $2,
                updated_at = NOW()
          WHERE id = $1
          RETURNING api_onboarding_completed, api_key_status, api_key_verified_at, api_key_updated_at, api_key_replacement_count`,
        [params.userId, isReplacement ? 1 : 0]
      );

      await writeAuditLog(
        {
          actorUserId: params.userId,
          actorRole: 'TEAM',
          actionType: isReplacement ? 'GEMINI_KEY_REPLACED' : 'GEMINI_KEY_VERIFIED',
          targetEntity: 'USER',
          targetId: params.userId,
          ipAddress: params.ipAddress,
          details: {
            model: verified.model,
            keyVersion: keyUpsert.rows[0].key_version,
            isReplacement,
          },
        },
        client
      );

      return {
        onboardingCompleted: Boolean(userUpd.rows[0].api_onboarding_completed),
        verificationStatus: userUpd.rows[0].api_key_status as 'VERIFIED',
        verifiedAt: userUpd.rows[0].api_key_verified_at,
        updatedAt: userUpd.rows[0].api_key_updated_at,
        replacementCount: Number(userUpd.rows[0].api_key_replacement_count ?? 0),
        requiredModel: REQUIRED_GEMINI_MODEL,
        verifiedModel: keyUpsert.rows[0].verified_model,
        keyVersion: Number(keyUpsert.rows[0].key_version),
        replaced: isReplacement,
      };
    });

    clearSessionCache();
    return saved;
  } catch (err: any) {
    const errorCode = String(err?.code || 'VERIFICATION_FAILED').slice(0, 64);
    await withTransaction(async (client) => {
      // Preserve verified status if an already-onboarded participant tries replacing with a bad key
      await client.query(
        `UPDATE users
            SET api_key_status = CASE WHEN api_onboarding_completed THEN 'VERIFIED' ELSE 'FAILED' END,
                api_key_last_error = $2,
                api_key_updated_at = NOW(),
                updated_at = NOW()
          WHERE id = $1`,
        [params.userId, errorCode]
      );
      await writeAuditLog(
        {
          actorUserId: params.userId,
          actorRole: 'TEAM',
          actionType: 'GEMINI_KEY_VERIFICATION_FAILED',
          targetEntity: 'USER',
          targetId: params.userId,
          ipAddress: params.ipAddress,
          details: { errorCode, model: REQUIRED_GEMINI_MODEL },
        },
        client
      );
    }).catch(() => {});

    clearSessionCache();
    throw err;
  }
}

/**
 * Server-internal helper for AI features that explicitly consume a participant's stored key.
 * Never expose return value via any HTTP route or log.
 */
export async function getDecryptedParticipantGeminiKey(userId: string): Promise<string | null> {
  const { rows } = await pool.query<{
    encrypted_key: string;
    key_iv: string;
    key_auth_tag: string;
  }>(
    `SELECT k.encrypted_key, k.key_iv, k.key_auth_tag
       FROM participant_gemini_keys k
       JOIN users u ON u.id = k.user_id
      WHERE k.user_id = $1
        AND u.api_onboarding_completed = TRUE
        AND u.api_key_status = 'VERIFIED'`,
    [userId]
  );
  if (rows.length === 0) return null;
  return decryptGeminiApiKey({
    encryptedKey: rows[0].encrypted_key,
    ivHex: rows[0].key_iv,
    authTagHex: rows[0].key_auth_tag,
  });
}

/**
 * Admin-only read-only status summary across all participants (never exposes keys).
 */
export async function listParticipantOnboardingStatuses() {
  const { rows } = await pool.query(
    `SELECT u.id AS user_id, u.username, u.display_name AS participant_name, u.is_active,
            u.api_onboarding_completed, u.api_key_status, u.api_key_verified_at,
            u.api_key_updated_at, u.api_key_last_error, u.api_key_replacement_count,
            t.id AS team_id, t.team_code, t.team_name, t.status AS team_status
       FROM users u
       LEFT JOIN teams t ON t.id = u.team_id
      WHERE u.role_code = 'TEAM'
      ORDER BY t.team_code ASC NULLS LAST, u.username ASC`
  );

  const totalParticipants = rows.length;
  const verifiedCount = rows.filter((r) => Boolean(r.api_onboarding_completed) && r.api_key_status === 'VERIFIED').length;
  const failedCount = rows.filter((r) => !r.api_onboarding_completed && r.api_key_status === 'FAILED').length;
  const pendingCount = totalParticipants - verifiedCount;

  return {
    requiredModel: REQUIRED_GEMINI_MODEL,
    summary: {
      totalParticipants,
      verifiedCount,
      pendingCount,
      failedCount,
    },
    participants: rows,
  };
}
