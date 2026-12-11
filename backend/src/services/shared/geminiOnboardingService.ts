import { env } from '../../config/env';
import { pool, withTransaction } from '../../db/pool';
import { clearSessionCache } from '../../middleware/authMiddleware';
import { writeAuditLog } from './auditService';
import { resolveCloudflareCredentials } from './cloudflareImageService';
import { decryptVaultSecret, encryptVaultSecret, scrubProviderSecrets } from './cryptoVault';

export const REQUIRED_GEMINI_MODEL = env.GEMINI_MODEL;
export const REQUIRED_GEMINI_IMAGE_MODEL = env.GEMINI_IMAGE_MODEL;
export const DEFAULT_CF_R1_IMAGE_MODEL = '@cf/black-forest-labs/flux-1-schnell';

export const DEFAULT_COMPATIBLE_TEXT_MODELS = [
  'gemini-2.5-flash-lite',
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-3.1-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.0-flash',
] as const;

export const DEFAULT_COMPATIBLE_IMAGE_MODELS = [
  'gemini-2.5-flash-image',
  'gemini-3.1-flash-lite-image',
  'gemini-nano-banana-2.1',
  'gemini-3.1-flash-image',
] as const;

export type ModelPolicyMode = 'COMPATIBLE' | 'STRICT';
export type Round1ImageProviderMode = 'cloudflare' | 'gemini' | 'auto';

export interface Round1ModelPolicy {
  requiredTextModel: string;
  textModelMode: ModelPolicyMode;
  allowedTextModels: string[];
  requiredImageModel: string;
  imageModelMode: ModelPolicyMode;
  allowedImageModels: string[];
  imageProvider: Round1ImageProviderMode;
  cloudflareImageModel: string;
}

function scrubSecrets(text: string): string {
  return scrubProviderSecrets(text);
}

export async function resolveRound1ModelPolicy(): Promise<Round1ModelPolicy> {
  let cfg: any = {};
  try {
    const { rows } = await pool.query<{ config_json: any }>(`SELECT config_json FROM rounds WHERE id = 1`);
    cfg = rows[0]?.config_json ?? {};
  } catch {
    cfg = {};
  }

  const rawTextModel = cfg.required_text_model ?? cfg.requiredTextModel;
  const requiredTextModel =
    typeof rawTextModel === 'string' && rawTextModel.trim().length > 0 ? rawTextModel.trim() : REQUIRED_GEMINI_MODEL;
  const textModelMode: ModelPolicyMode =
    String(cfg.text_model_mode ?? cfg.textModelMode ?? 'COMPATIBLE').toUpperCase() === 'STRICT' ? 'STRICT' : 'COMPATIBLE';

  const rawImageModel = cfg.required_image_model ?? cfg.requiredImageModel;
  const requiredImageModel =
    typeof rawImageModel === 'string' && rawImageModel.trim().length > 0 ? rawImageModel.trim() : REQUIRED_GEMINI_IMAGE_MODEL;
  const imageModelMode: ModelPolicyMode =
    String(cfg.image_model_mode ?? cfg.imageModelMode ?? 'COMPATIBLE').toUpperCase() === 'STRICT' ? 'STRICT' : 'COMPATIBLE';

  const rawProvider = String(cfg.image_provider ?? cfg.imageProvider ?? '').trim().toLowerCase();
  const imageProvider: Round1ImageProviderMode =
    rawProvider === 'cloudflare' || rawProvider === 'gemini' || rawProvider === 'auto'
      ? (rawProvider as Round1ImageProviderMode)
      : env.IMAGE_AI_PROVIDER === 'cloudflare'
      ? 'cloudflare'
      : 'gemini';

  const rawCfModel = cfg.cloudflare_image_model ?? cfg.cloudflareImageModel;
  const cloudflareImageModel =
    typeof rawCfModel === 'string' && rawCfModel.trim().length > 0 ? rawCfModel.trim() : DEFAULT_CF_R1_IMAGE_MODEL;

  const allowedTextModels =
    textModelMode === 'STRICT'
      ? [requiredTextModel]
      : Array.from(new Set([requiredTextModel, ...DEFAULT_COMPATIBLE_TEXT_MODELS]));

  const allowedImageModels =
    imageModelMode === 'STRICT'
      ? [requiredImageModel]
      : Array.from(new Set([requiredImageModel, ...DEFAULT_COMPATIBLE_IMAGE_MODELS]));

  return {
    requiredTextModel,
    textModelMode,
    allowedTextModels,
    requiredImageModel,
    imageModelMode,
    allowedImageModels,
    imageProvider,
    cloudflareImageModel,
  };
}

export function encryptGeminiApiKey(rawKey: string): {
  encryptedKey: string;
  ivHex: string;
  authTagHex: string;
  fingerprintHex: string;
} {
  const encrypted = encryptVaultSecret(rawKey);
  return {
    encryptedKey: encrypted.encryptedSecret,
    ivHex: encrypted.ivHex,
    authTagHex: encrypted.authTagHex,
    fingerprintHex: encrypted.fingerprintHex,
  };
}

export function decryptGeminiApiKey(payload: {
  encryptedKey: string;
  ivHex: string;
  authTagHex: string;
}): string {
  return decryptVaultSecret({
    encryptedSecret: payload.encryptedKey,
    ivHex: payload.ivHex,
    authTagHex: payload.authTagHex,
  });
}

function classifyGoogleVerificationFailure(status: number, rawBodyText: string, model: string): {
  statusCode: number;
  code: string;
  message: string;
  upstreamStatus: number;
  upstreamMessage: string;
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

  const safeUpstreamMsg = scrubSecrets((googleMessage || googleStatus || `HTTP ${status}`).trim()).slice(0, 240);
  const combined = `${googleStatus} ${googleReason} ${googleMessage}`.toUpperCase();

  if (status === 429 || combined.includes('RESOURCE_EXHAUSTED') || combined.includes('QUOTA') || combined.includes('RATE_LIMIT')) {
    return {
      statusCode: 429,
      code: 'API_QUOTA_EXHAUSTED',
      message: `API quota is exhausted for ${model} (${safeUpstreamMsg}). Check your Google AI Studio quota or generate a fresh key with available quota.`,
      upstreamStatus: status,
      upstreamMessage: safeUpstreamMsg,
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
      message: `This API key does not have access to "${model}" (Google API: ${safeUpstreamMsg}).`,
      upstreamStatus: status,
      upstreamMessage: safeUpstreamMsg,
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
      message: `This Gemini API key is invalid, expired, or revoked (${safeUpstreamMsg}). Generate a valid key in Google AI Studio and try again.`,
      upstreamStatus: status,
      upstreamMessage: safeUpstreamMsg,
    };
  }

  if (status === 401 || status === 403 || combined.includes('PERMISSION_DENIED') || combined.includes('API_KEY_SERVICE_BLOCKED')) {
    return {
      statusCode: 403,
      code: 'API_KEY_RESTRICTED',
      message: `This API key is restricted or lacks permission for "${model}" (${safeUpstreamMsg}). Verify key restrictions and Generative Language API access in Google AI Studio.`,
      upstreamStatus: status,
      upstreamMessage: safeUpstreamMsg,
    };
  }

  if (status >= 500) {
    return {
      statusCode: 502,
      code: 'VERIFICATION_SERVICE_ERROR',
      message: `Google Gemini verification service is temporarily unavailable (HTTP ${status}: ${safeUpstreamMsg}). Please retry in a moment.`,
      upstreamStatus: status,
      upstreamMessage: safeUpstreamMsg,
    };
  }

  return {
    statusCode: 400,
    code: 'VERIFICATION_FAILED',
    message: `Could not verify this Gemini API key for ${model} (HTTP ${status}: ${safeUpstreamMsg}). Check the key and try again.`,
    upstreamStatus: status,
    upstreamMessage: safeUpstreamMsg,
  };
}

/**
 * Queries v1beta/models using header auth (non-fatal diagnostic helper when model lookup 404s).
 * Returns model IDs that support generateContent on this participant's Google project.
 */
async function listAvailableModelsForDiagnostic(cleanKey: string): Promise<string[]> {
  try {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=40', {
      method: 'GET',
      headers: { 'x-goog-api-key': cleanKey },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return [];
    const data = (await res.json().catch(() => null)) as any;
    const list: any[] = Array.isArray(data?.models) ? data.models : [];
    return list
      .filter((m) => Array.isArray(m?.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter((id) => id.startsWith('gemini-') && !id.includes('embedding'))
      .slice(0, 15);
  } catch {
    return [];
  }
}

async function probeSingleTextModel(cleanKey: string, model: string): Promise<{ model: string }> {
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
          maxOutputTokens: 8,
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
      details: {
        modelAttempted: model,
        upstreamStatus: classified.upstreamStatus,
        upstreamMessage: classified.upstreamMessage,
      },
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
 * Performs an authentic server-side verification call against Google's Gemini API.
 * In COMPATIBLE mode, starts with requiredTextModel (default gemini-2.5-flash-lite) and, if Google
 * returns 404 MODEL_ACCESS_DENIED (such as Google restricting 2.5 on newly created projects), verifies
 * approved Gemini 3.5/3.8 candidates or discovered generateContent flash models without masking other errors.
 */
async function verifyKeyWithGoogleGemini(cleanKey: string, policy?: Round1ModelPolicy): Promise<{ model: string }> {
  const effectivePolicy = policy ?? (await resolveRound1ModelPolicy());
  const candidates = [...effectivePolicy.allowedTextModels];
  const attempted: string[] = [];
  let lastErr: any = null;

  for (const model of candidates) {
    attempted.push(model);
    try {
      return await probeSingleTextModel(cleanKey, model);
    } catch (err: any) {
      lastErr = err;
      // Abort immediately on invalid/restricted/quota/network errors; break cleanly on STRICT 404 to still attach availableModels diagnostic
      if (err?.code !== 'MODEL_ACCESS_DENIED') {
        throw err;
      }
      if (effectivePolicy.textModelMode === 'STRICT') {
        break;
      }
    }
  }

  // All predefined candidates 404'd — inspect key's actual supported models list cleanly
  const availableModels = await listAvailableModelsForDiagnostic(cleanKey);
  if (effectivePolicy.textModelMode === 'COMPATIBLE') {
    const discoveredFlash = availableModels.find(
      (m) => !attempted.includes(m) && (m.includes('flash') || m.includes('gemini-3') || m.includes('gemini-2.5'))
    );
    if (discoveredFlash) {
      attempted.push(discoveredFlash);
      try {
        return await probeSingleTextModel(cleanKey, discoveredFlash);
      } catch (err: any) {
        lastErr = err;
      }
    }
  }

  console.warn('[GEMINI ONBOARDING FAIL]', {
    attemptedModels: attempted,
    code: lastErr?.code,
    upstreamStatus: lastErr?.details?.upstreamStatus,
    upstreamMessage: lastErr?.details?.upstreamMessage,
    availableModels,
  });

  if (lastErr) {
    lastErr.details = {
      ...(lastErr.details ?? {}),
      attemptedModels: attempted,
      availableModels,
    };
    throw lastErr;
  }

  throw Object.assign(
    new Error(`This API key does not have access to any configured Gemini models (${attempted.join(', ')}).`),
    {
      statusCode: 403,
      code: 'MODEL_ACCESS_DENIED',
      details: { attemptedModels: attempted, availableModels },
    }
  );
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
      ? `API key lacks active quota/billing for image model "${requiredImageModel}" (${classified.upstreamMessage}). Enable billing or image quota in Google AI Studio, or submit a key with ${requiredImageModel} access.`
      : classified.message;
    throw Object.assign(new Error(message), {
      statusCode: classified.statusCode,
      code,
      details: {
        modelAttempted: requiredImageModel,
        upstreamStatus: classified.upstreamStatus,
        upstreamMessage: classified.upstreamMessage,
      },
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

async function verifyImageModelWithPolicy(cleanKey: string, policy?: Round1ModelPolicy) {
  const effectivePolicy = policy ?? (await resolveRound1ModelPolicy());
  let lastErr: any = null;
  for (const imgModel of effectivePolicy.allowedImageModels) {
    try {
      return await verifyImageModelWithGoogleGemini(cleanKey, imgModel);
    } catch (err: any) {
      lastErr = err;
      if (err?.code !== 'IMAGE_MODEL_ACCESS_DENIED' || effectivePolicy.imageModelMode === 'STRICT') {
        throw err;
      }
    }
  }
  throw lastErr;
}

export async function getParticipantOnboardingStatus(userId: string) {
  const [policy, cfCreds] = await Promise.all([resolveRound1ModelPolicy(), resolveCloudflareCredentials().catch(() => null)]);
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
  const actualImgModel = row.gemini_image_model ?? row.verified_image_model ?? null;
  const imageVerified =
    Boolean(row.gemini_image_verified) &&
    Boolean(actualImgModel) &&
    (policy.imageModelMode === 'STRICT'
      ? actualImgModel === policy.requiredImageModel
      : policy.allowedImageModels.includes(actualImgModel));

  return {
    onboardingCompleted: Boolean(row.api_onboarding_completed),
    verificationStatus: row.api_key_status as 'NOT_SUBMITTED' | 'FAILED' | 'VERIFIED',
    verifiedAt: row.api_key_verified_at,
    updatedAt: row.api_key_updated_at,
    lastErrorCode: row.api_key_last_error,
    replacementCount: Number(row.api_key_replacement_count ?? 0),
    requiredModel: policy.requiredTextModel,
    textModelMode: policy.textModelMode,
    allowedTextModels: policy.allowedTextModels,
    verifiedModel: row.verified_model ?? null,
    keyVersion: row.key_version ? Number(row.key_version) : 0,
    imageGenerationVerified: imageVerified,
    imageProvider: policy.imageProvider,
    cloudflareConfigured: Boolean(cfCreds),
    cloudflareImageModel: policy.cloudflareImageModel,
    requiredImageModel: policy.requiredImageModel,
    imageModelMode: policy.imageModelMode,
    allowedImageModels: policy.allowedImageModels,
    verifiedImageModel: actualImgModel,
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

  const policy = await resolveRound1ModelPolicy();
  const requiredImageModel = policy.requiredImageModel;

  try {
    const verified = await verifyKeyWithGoogleGemini(cleanKey, policy);

    let imageVerified = false;
    let verifiedImageModel: string | null = null;
    let imageErrorCode: string | null = null;
    let imageVerificationMessage: string | null = null;

    if (policy.imageProvider !== 'cloudflare' || params.requireImageCapability) {
      try {
        const imgCheck = await verifyImageModelWithPolicy(cleanKey, policy);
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
        requiredModel: policy.requiredTextModel,
        textModelMode: policy.textModelMode,
        allowedTextModels: policy.allowedTextModels,
        verifiedModel: keyUpsert.rows[0].verified_model,
        keyVersion: Number(keyUpsert.rows[0].key_version),
        replaced: isReplacement,
        imageGenerationVerified: Boolean(userUpd.rows[0].gemini_image_verified),
        imageProvider: policy.imageProvider,
        cloudflareImageModel: policy.cloudflareImageModel,
        requiredImageModel,
        imageModelMode: policy.imageModelMode,
        allowedImageModels: policy.allowedImageModels,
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
          details: {
            errorCode,
            model: policy.requiredTextModel,
            textModelMode: policy.textModelMode,
            imageModel: requiredImageModel,
            upstreamStatus: err?.details?.upstreamStatus ?? null,
            upstreamMessage: err?.details?.upstreamMessage ?? null,
          },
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
  const policy = await resolveRound1ModelPolicy();
  try {
    const imgCheck = await verifyImageModelWithPolicy(cleanKey, policy);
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

export async function getDecryptedParticipantGeminiContext(userId: string): Promise<{
  apiKey: string;
  verifiedTextModel: string | null;
  verifiedImageModel: string | null;
} | null> {
  const { rows } = await pool.query<{
    encrypted_key: string;
    key_iv: string;
    key_auth_tag: string;
    verified_model: string | null;
    verified_image_model: string | null;
  }>(
    `SELECT k.encrypted_key, k.key_iv, k.key_auth_tag, k.verified_model, COALESCE(u.gemini_image_model, k.verified_image_model) AS verified_image_model
       FROM participant_gemini_keys k
       JOIN users u ON u.id = k.user_id
      WHERE k.user_id = $1
        AND u.api_onboarding_completed = TRUE
        AND u.api_key_status = 'VERIFIED'`,
    [userId]
  );
  if (rows.length === 0) return null;
  return {
    apiKey: decryptGeminiApiKey({
      encryptedKey: rows[0].encrypted_key,
      ivHex: rows[0].key_iv,
      authTagHex: rows[0].key_auth_tag,
    }),
    verifiedTextModel: rows[0].verified_model ?? null,
    verifiedImageModel: rows[0].verified_image_model ?? null,
  };
}

/**
 * Admin-only read-only status summary across all participants (never exposes keys).
 */
export async function listParticipantOnboardingStatuses() {
  const [policy, cfCreds] = await Promise.all([resolveRound1ModelPolicy(), resolveCloudflareCredentials().catch(() => null)]);
  const requiredImageModel = policy.requiredImageModel;
  const { rows } = await pool.query(
    `SELECT u.id AS user_id, u.username, u.display_name AS participant_name, u.is_active,
            u.api_onboarding_completed, u.api_key_status, u.api_key_verified_at,
            u.api_key_updated_at, u.api_key_last_error, u.api_key_replacement_count,
            u.gemini_image_verified, u.gemini_image_model, u.gemini_image_verified_at,
            u.gemini_image_error_code,
            k.verified_model,
            t.id AS team_id, t.team_code, t.team_name, t.status AS team_status
       FROM users u
       LEFT JOIN participant_gemini_keys k ON k.user_id = u.id
       LEFT JOIN teams t ON t.id = u.team_id
      WHERE u.role_code = 'TEAM'
      ORDER BY t.team_code ASC NULLS LAST, u.username ASC`
  );

  const totalParticipants = rows.length;
  const verifiedCount = rows.filter((r) => Boolean(r.api_onboarding_completed) && r.api_key_status === 'VERIFIED').length;
  const imageVerifiedCount = rows.filter(
    (r) =>
      Boolean(r.api_onboarding_completed) &&
      Boolean(r.gemini_image_verified) &&
      Boolean(r.gemini_image_model) &&
      (policy.imageModelMode === 'STRICT'
        ? r.gemini_image_model === requiredImageModel
        : policy.allowedImageModels.includes(r.gemini_image_model))
  ).length;
  const failedCount = rows.filter((r) => !r.api_onboarding_completed && r.api_key_status === 'FAILED').length;
  const pendingCount = totalParticipants - verifiedCount;

  return {
    requiredModel: policy.requiredTextModel,
    textModelMode: policy.textModelMode,
    imageProvider: policy.imageProvider,
    cloudflareConfigured: Boolean(cfCreds),
    cloudflareImageModel: policy.cloudflareImageModel,
    requiredImageModel,
    imageModelMode: policy.imageModelMode,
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
