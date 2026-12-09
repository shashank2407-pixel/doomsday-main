import crypto from 'crypto';
import { env } from '../../config/env';
import { pool, withTransaction } from '../../db/pool';
import { clearSessionCache } from '../../middleware/authMiddleware';
import { writeAuditLog } from './auditService';

export const REQUIRED_GEMINI_MODEL = env.GEMINI_MODEL;
export const REQUIRED_GEMINI_IMAGE_MODEL = env.GEMINI_IMAGE_MODEL;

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

/**
 * Verifies genuine image-generation capability against Gemini 2.5 Flash Image without silent model fallback.
 * Checks both API model accessibility AND that real inlineData image bytes are produced.
 */
export async function verifyImageModelWithGoogleGemini(
  cleanKey: string,
  requiredImageModel = REQUIRED_GEMINI_IMAGE_MODEL
): Promise<{ model: string; mimeType: string; bytes: number }> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(requiredImageModel)}:generateContent`;

  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': cleanKey,
      },
      signal: AbortSignal.timeout(25_000),
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [{ text: 'Create a clean dark slate emblem icon with one crisp silver geometric star centered.' }],
          },
        ],
        generationConfig: {
          responseModalities: ['IMAGE'],
        },
      }),
    });
  } catch {
    throw Object.assign(
      new Error(`Unable to reach Google Gemini image service for ${requiredImageModel}. Check network connectivity and retry.`),
      { statusCode: 502, code: 'IMAGE_VERIFICATION_NETWORK_ERROR' }
    );
  }

  if (!res.ok) {
    const bodyText = await res.text().catch(() => '');
    const classified = classifyGoogleVerificationFailure(res.status, bodyText, requiredImageModel);
    const lower = bodyText.toLowerCase();
    const isQuotaOrBilling =
      classified.code === 'API_QUOTA_EXHAUSTED' ||
      lower.includes('free_tier') ||
      lower.includes('freetier') ||
      lower.includes('limit: 0') ||
      lower.includes('billing');
    const code = isQuotaOrBilling
      ? 'IMAGE_QUOTA_OR_BILLING_REQUIRED'
      : classified.code === 'MODEL_ACCESS_DENIED'
      ? 'IMAGE_MODEL_ACCESS_DENIED'
      : classified.code;
    const message = isQuotaOrBilling
      ? `API key lacks active quota/billing for image model "${requiredImageModel}". Enable billing or image quota in Google AI Studio, or submit a key with ${requiredImageModel} access.`
      : classified.message;
    throw Object.assign(new Error(message), {
      statusCode: classified.statusCode,
      code,
    });
  }

  const data = (await res.json().catch(() => null)) as any;
  const parts: any[] = data?.candidates?.[0]?.content?.parts ?? [];
  const imagePart = parts.find(
    (p) =>
      p?.inlineData &&
      typeof p.inlineData.data === 'string' &&
      p.inlineData.data.length > 0 &&
      String(p.inlineData.mimeType || '').toLowerCase().startsWith('image/')
  );

  if (!imagePart) {
    throw Object.assign(
      new Error(
        `Model "${requiredImageModel}" responded without image output for this key. Verify image generation permissions on your key before entering Round 1.`
      ),
      { statusCode: 422, code: 'IMAGE_OUTPUT_NOT_PRODUCED' }
    );
  }

  const decoded = Buffer.from(imagePart.inlineData.data, 'base64');
  if (decoded.byteLength === 0) {
    throw Object.assign(
      new Error(`Model "${requiredImageModel}" returned an empty image payload.`),
      { statusCode: 422, code: 'IMAGE_OUTPUT_NOT_PRODUCED' }
    );
  }

  return {
    model: requiredImageModel,
    mimeType: String(imagePart.inlineData.mimeType || 'image/png'),
    bytes: decoded.byteLength,
  };
}

async function resolveActiveRound1ImageModel(): Promise<string> {
  try {
    const { rows } = await pool.query<{ config_json: any }>(`SELECT config_json FROM rounds WHERE id = 1`);
    const configured = rows[0]?.config_json?.required_image_model ?? rows[0]?.config_json?.requiredImageModel;
    if (typeof configured === 'string' && configured.trim().length > 0) {
      return configured.trim();
    }
  } catch {
    // fallback cleanly to configured env default
  }
  return REQUIRED_GEMINI_IMAGE_MODEL;
}

export async function getParticipantOnboardingStatus(userId: string) {
  const requiredImageModel = await resolveActiveRound1ImageModel();
  const { rows } = await pool.query(
    `SELECT u.api_onboarding_completed, u.api_key_status, u.api_key_verified_at,
            u.api_key_updated_at, u.api_key_last_error, u.api_key_replacement_count,
            u.gemini_image_verified, u.gemini_image_model, u.gemini_image_verified_at,
            u.gemini_image_error_code,
            k.verified_model, k.verified_image_model, k.key_version
       FROM users u
       LEFT JOIN participant_gemini_keys k ON k.user_id = u.id
      WHERE u.id = $1`,
    [userId]
  );
  const row = rows[0];
  if (!row) {
    throw Object.assign(new Error('Participant account not found.'), { statusCode: 404, code: 'NOT_FOUND' });
  }
  const imageVerified =
    Boolean(row.gemini_image_verified) &&
    (row.gemini_image_model ?? row.verified_image_model ?? null) === requiredImageModel;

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
    imageGenerationVerified: imageVerified,
    requiredImageModel,
    verifiedImageModel: row.gemini_image_model ?? row.verified_image_model ?? null,
    imageVerifiedAt: row.gemini_image_verified_at ?? null,
    lastImageErrorCode: row.gemini_image_error_code ?? null,
  };
}

export async function submitAndVerifyParticipantGeminiKey(params: {
  userId: string;
  role: string;
  rawApiKey: string;
  requireImageCapability?: boolean;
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

  const requiredImageModel = await resolveActiveRound1ImageModel();

  try {
    const verified = await verifyKeyWithGoogleGemini(cleanKey);

    let imageVerified = false;
    let verifiedImageModel: string | null = null;
    let imageErrorCode: string | null = null;
    let imageVerificationMessage: string | null = null;

    try {
      const imgCheck = await verifyImageModelWithGoogleGemini(cleanKey, requiredImageModel);
      imageVerified = true;
      verifiedImageModel = imgCheck.model;
    } catch (imgErr: any) {
      imageVerified = false;
      verifiedImageModel = null;
      imageErrorCode = String(imgErr?.code || 'IMAGE_VERIFICATION_FAILED').slice(0, 64);
      imageVerificationMessage = String(
        imgErr?.message || `Unable to generate images with ${requiredImageModel} using this API key.`
      );
      if (params.requireImageCapability) {
        throw Object.assign(new Error(imageVerificationMessage), {
          statusCode: Number(imgErr?.statusCode || 422),
          code: imageErrorCode,
        });
      }
    }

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
        verified_image_model: string | null;
        key_version: number;
        verified_at: string;
        updated_at: string;
      }>(
        `INSERT INTO participant_gemini_keys
          (user_id, encrypted_key, key_iv, key_auth_tag, key_fingerprint, verified_model, verified_image_model, image_verified_at, key_version, verified_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1, NOW(), NOW())
         ON CONFLICT (user_id) DO UPDATE
         SET encrypted_key = EXCLUDED.encrypted_key,
             key_iv = EXCLUDED.key_iv,
             key_auth_tag = EXCLUDED.key_auth_tag,
             key_fingerprint = EXCLUDED.key_fingerprint,
             verified_model = EXCLUDED.verified_model,
             verified_image_model = EXCLUDED.verified_image_model,
             image_verified_at = EXCLUDED.image_verified_at,
             key_version = participant_gemini_keys.key_version + 1,
             verified_at = NOW(),
             updated_at = NOW()
         RETURNING verified_model, verified_image_model, key_version, verified_at, updated_at`,
        [
          params.userId,
          encrypted.encryptedKey,
          encrypted.ivHex,
          encrypted.authTagHex,
          encrypted.fingerprintHex,
          verified.model,
          verifiedImageModel,
          imageVerified ? new Date().toISOString() : null,
        ]
      );

      const userUpd = await client.query<{
        api_onboarding_completed: boolean;
        api_key_status: string;
        api_key_verified_at: string;
        api_key_updated_at: string;
        api_key_replacement_count: number;
        gemini_image_verified: boolean;
        gemini_image_model: string | null;
        gemini_image_verified_at: string | null;
        gemini_image_error_code: string | null;
      }>(
        `UPDATE users
            SET api_onboarding_completed = TRUE,
                api_key_status = 'VERIFIED',
                api_key_verified_at = NOW(),
                api_key_updated_at = NOW(),
                api_key_last_error = NULL,
                api_key_replacement_count = api_key_replacement_count + $2,
                gemini_image_verified = $3,
                gemini_image_model = $4,
                gemini_image_verified_at = $5,
                gemini_image_error_code = $6,
                updated_at = NOW()
          WHERE id = $1
          RETURNING api_onboarding_completed, api_key_status, api_key_verified_at, api_key_updated_at, api_key_replacement_count,
                    gemini_image_verified, gemini_image_model, gemini_image_verified_at, gemini_image_error_code`,
        [
          params.userId,
          isReplacement ? 1 : 0,
          imageVerified,
          verifiedImageModel,
          imageVerified ? new Date().toISOString() : null,
          imageErrorCode,
        ]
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
            imageModel: verifiedImageModel,
            imageVerified,
            imageErrorCode,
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
        imageGenerationVerified: Boolean(userUpd.rows[0].gemini_image_verified),
        requiredImageModel,
        verifiedImageModel: userUpd.rows[0].gemini_image_model ?? null,
        imageVerifiedAt: userUpd.rows[0].gemini_image_verified_at ?? null,
        lastImageErrorCode: userUpd.rows[0].gemini_image_error_code ?? null,
        imageVerificationMessage,
      };
    });

    clearSessionCache();
    return saved;
  } catch (err: any) {
    const errorCode = String(err?.code || 'VERIFICATION_FAILED').slice(0, 64);
    await withTransaction(async (client) => {
      await client.query(
        `UPDATE users
            SET api_key_status = CASE WHEN api_onboarding_completed THEN 'VERIFIED' ELSE 'FAILED' END,
                api_key_last_error = $2,
                gemini_image_error_code = $3,
                api_key_updated_at = NOW(),
                updated_at = NOW()
          WHERE id = $1`,
        [params.userId, errorCode, errorCode]
      );
      await writeAuditLog(
        {
          actorUserId: params.userId,
          actorRole: 'TEAM',
          actionType: 'GEMINI_KEY_VERIFICATION_FAILED',
          targetEntity: 'USER',
          targetId: params.userId,
          ipAddress: params.ipAddress,
          details: { errorCode, model: REQUIRED_GEMINI_MODEL, imageModel: requiredImageModel },
        },
        client
      );
    }).catch(() => {});

    clearSessionCache();
    throw err;
  }
}

export async function reverifyParticipantImageCapability(params: {
  userId: string;
  role: string;
  ipAddress?: string;
}) {
  if (params.role !== 'TEAM') {
    throw Object.assign(new Error('Only participant accounts can verify image generation capability.'), {
      statusCode: 403,
      code: 'PARTICIPANT_ONLY',
    });
  }
  const cleanKey = await getDecryptedParticipantGeminiKey(params.userId);
  if (!cleanKey) {
    throw Object.assign(new Error('No verified API key found on your account. Submit a Gemini 2.5 API key first.'), {
      statusCode: 403,
      code: 'API_ONBOARDING_REQUIRED',
    });
  }
  const requiredImageModel = await resolveActiveRound1ImageModel();
  try {
    const imgCheck = await verifyImageModelWithGoogleGemini(cleanKey, requiredImageModel);
    await withTransaction(async (client) => {
      await client.query(
        `UPDATE users
            SET gemini_image_verified = TRUE,
                gemini_image_model = $2,
                gemini_image_verified_at = NOW(),
                gemini_image_error_code = NULL,
                updated_at = NOW()
          WHERE id = $1`,
        [params.userId, imgCheck.model]
      );
      await client.query(
        `UPDATE participant_gemini_keys
            SET verified_image_model = $2,
                image_verified_at = NOW(),
                updated_at = NOW()
          WHERE user_id = $1`,
        [params.userId, imgCheck.model]
      );
      await writeAuditLog(
        {
          actorUserId: params.userId,
          actorRole: 'TEAM',
          actionType: 'GEMINI_IMAGE_CAPABILITY_VERIFIED',
          targetEntity: 'USER',
          targetId: params.userId,
          ipAddress: params.ipAddress,
          details: { imageModel: imgCheck.model },
        },
        client
      );
    });
    clearSessionCache();
    return getParticipantOnboardingStatus(params.userId);
  } catch (err: any) {
    const code = String(err?.code || 'IMAGE_VERIFICATION_FAILED').slice(0, 64);
    await pool
      .query(
        `UPDATE users
            SET gemini_image_verified = FALSE,
                gemini_image_error_code = $2,
                updated_at = NOW()
          WHERE id = $1`,
        [params.userId, code]
      )
      .catch(() => {});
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
  const requiredImageModel = await resolveActiveRound1ImageModel();
  const { rows } = await pool.query(
    `SELECT u.id AS user_id, u.username, u.display_name AS participant_name, u.is_active,
            u.api_onboarding_completed, u.api_key_status, u.api_key_verified_at,
            u.api_key_updated_at, u.api_key_last_error, u.api_key_replacement_count,
            u.gemini_image_verified, u.gemini_image_model, u.gemini_image_verified_at,
            u.gemini_image_error_code,
            t.id AS team_id, t.team_code, t.team_name, t.status AS team_status
       FROM users u
       LEFT JOIN teams t ON t.id = u.team_id
      WHERE u.role_code = 'TEAM'
      ORDER BY t.team_code ASC NULLS LAST, u.username ASC`
  );

  const totalParticipants = rows.length;
  const verifiedCount = rows.filter((r) => Boolean(r.api_onboarding_completed) && r.api_key_status === 'VERIFIED').length;
  const imageVerifiedCount = rows.filter(
    (r) => Boolean(r.api_onboarding_completed) && Boolean(r.gemini_image_verified) && r.gemini_image_model === requiredImageModel
  ).length;
  const failedCount = rows.filter((r) => !r.api_onboarding_completed && r.api_key_status === 'FAILED').length;
  const pendingCount = totalParticipants - verifiedCount;

  return {
    requiredModel: REQUIRED_GEMINI_MODEL,
    requiredImageModel,
    summary: {
      totalParticipants,
      verifiedCount,
      imageVerifiedCount,
      pendingCount,
      failedCount,
    },
    participants: rows,
  };
}
