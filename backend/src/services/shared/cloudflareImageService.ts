import { env } from '../../config/env';
import { pool, withTransaction } from '../../db/pool';
import { writeAuditLog } from './auditService';
import { decryptVaultSecret, encryptVaultSecret, scrubProviderSecrets } from './cryptoVault';

export const DEFAULT_CLOUDFLARE_IMAGE_MODEL = '@cf/black-forest-labs/flux-1-schnell';
export const DEFAULT_CLOUDFLARE_TEXT_MODEL = '@cf/meta/llama-3.1-8b-instruct';

export interface CloudflareImageModelSpec {
  id: string;
  label: string;
  mode: 'flux' | 'sdxl';
  steps: number;
  probeSteps: number;
  guidance?: number;
  maxPromptChars: number;
}

export const CLOUDFLARE_IMAGE_MODELS: readonly CloudflareImageModelSpec[] = [
  {
    id: '@cf/black-forest-labs/flux-1-schnell',
    label: 'FLUX.1 Schnell (Recommended • Free 10k Neurons/day)',
    mode: 'flux',
    steps: 4,
    probeSteps: 2,
    maxPromptChars: 2048,
  },
  {
    id: '@cf/bytedance/stable-diffusion-xl-lightning',
    label: 'SDXL Lightning (Ultra-Fast 4-Step 1024px)',
    mode: 'sdxl',
    steps: 4,
    probeSteps: 2,
    guidance: 7.5,
    maxPromptChars: 2048,
  },
  {
    id: '@cf/leonardo/lucid-origin',
    label: 'Leonardo Lucid Origin (Artistic Composition)',
    mode: 'sdxl',
    steps: 20,
    probeSteps: 4,
    guidance: 4.5,
    maxPromptChars: 2048,
  },
  {
    id: '@cf/stabilityai/stable-diffusion-xl-base-1.0',
    label: 'Stable Diffusion XL 1.0 (Classic Diffusion)',
    mode: 'sdxl',
    steps: 20,
    probeSteps: 4,
    guidance: 7.5,
    maxPromptChars: 2048,
  },
];

export interface ResolvedCloudflareCredentials {
  accountId: string;
  apiToken: string;
  source: 'VAULT' | 'ENV';
  verifiedModel: string | null;
  verifiedAt: string | null;
}

function maskAccountId(accountId: string): string {
  const trimmed = accountId.trim();
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}••••`;
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

export async function resolveCloudflareCredentials(): Promise<ResolvedCloudflareCredentials | null> {
  try {
    const { rows } = await pool.query<{
      account_id: string;
      encrypted_token: string;
      token_iv: string;
      token_auth_tag: string;
      verified_model: string | null;
      verified_at: string | null;
    }>(
      `SELECT account_id, encrypted_token, token_iv, token_auth_tag, verified_model, verified_at
         FROM organizer_api_credentials
        WHERE provider = 'cloudflare'`
    );
    if (rows.length > 0) {
      const r = rows[0];
      const apiToken = decryptVaultSecret({
        encryptedSecret: r.encrypted_token,
        ivHex: r.token_iv,
        authTagHex: r.token_auth_tag,
      });
      if (r.account_id && apiToken) {
        return {
          accountId: r.account_id.trim(),
          apiToken: apiToken.trim(),
          source: 'VAULT',
          verifiedModel: r.verified_model ?? null,
          verifiedAt: r.verified_at ?? null,
        };
      }
    }
  } catch {
    // Table may not exist yet in partial test fixtures; fall back to env vars cleanly
  }

  const envAccountId = (process.env.CF_ACCOUNT_ID || env.CF_ACCOUNT_ID || '').trim();
  const envToken = (process.env.CF_API_TOKEN || env.CF_API_TOKEN || '').trim();
  if (envAccountId && envToken) {
    return {
      accountId: envAccountId,
      apiToken: envToken,
      source: 'ENV',
      verifiedModel: null,
      verifiedAt: null,
    };
  }
  return null;
}

export async function getCloudflarePublicStatus() {
  const resolved = await resolveCloudflareCredentials();
  return {
    configured: Boolean(resolved),
    source: resolved?.source ?? ('NONE' as const),
    accountIdMasked: resolved ? maskAccountId(resolved.accountId) : null,
    verifiedModel: resolved?.verifiedModel ?? null,
    verifiedAt: resolved?.verifiedAt ?? null,
    defaultModel: DEFAULT_CLOUDFLARE_IMAGE_MODEL,
    supportedModels: CLOUDFLARE_IMAGE_MODELS.map((m) => ({ id: m.id, label: m.label })),
  };
}

function buildCloudflareImagePayload(model: string, prompt: string, isProbe = false): Record<string, unknown> {
  const spec = CLOUDFLARE_IMAGE_MODELS.find((m) => m.id === model);
  const safePrompt = prompt.trim().slice(0, spec?.maxPromptChars ?? 2048);

  if (!spec || spec.mode === 'flux') {
    return {
      prompt: safePrompt,
      steps: isProbe ? (spec?.probeSteps ?? 2) : (spec?.steps ?? 4),
    };
  }

  return {
    prompt: safePrompt,
    num_steps: isProbe ? spec.probeSteps : spec.steps,
    width: isProbe ? 512 : 1024,
    height: isProbe ? 512 : 1024,
    ...(typeof spec.guidance === 'number' ? { guidance: spec.guidance } : {}),
  };
}

function classifyCloudflareFailure(
  status: number,
  rawBody: string,
  model: string,
  secrets: string[]
): { statusCode: number; code: string; message: string; upstreamMessage: string } {
  let msg = '';
  let errCode: string | number = '';
  try {
    const parsed = JSON.parse(rawBody);
    const firstErr = Array.isArray(parsed?.errors) ? parsed.errors[0] : null;
    msg = String(firstErr?.message || parsed?.error || parsed?.message || '');
    errCode = firstErr?.code ?? '';
  } catch {
    msg = rawBody;
  }

  const scrubbed = scrubProviderSecrets(msg || `Cloudflare HTTP ${status}`, secrets).slice(0, 260);
  const upper = `${scrubbed} ${errCode}`.toUpperCase();

  if (status === 401 || status === 403 || upper.includes('AUTHENTICATION') || upper.includes('UNAUTHORIZED') || upper.includes('PERMISSION')) {
    return {
      statusCode: 403,
      code: 'CLOUDFLARE_AUTH_ERROR',
      message: `Cloudflare Workers AI rejected the configured Account ID or API Token (${scrubbed}). Verify that your token has "Workers AI: Edit" or "Workers AI: Read" permission in Cloudflare Dashboard.`,
      upstreamMessage: scrubbed,
    };
  }

  if (status === 429 || upper.includes('QUOTA') || upper.includes('NEURON') || upper.includes('RATE_LIMIT') || upper.includes('TOO MANY')) {
    return {
      statusCode: 429,
      code: 'CLOUDFLARE_QUOTA_EXHAUSTED',
      message: `Cloudflare Workers AI rate limit or daily free 10,000-Neuron quota reached (${scrubbed}). No generation credit was consumed; wait briefly or retry.`,
      upstreamMessage: scrubbed,
    };
  }

  if (status === 404 || upper.includes('NO ROUTE') || upper.includes('NOT FOUND')) {
    return {
      statusCode: 404,
      code: 'CLOUDFLARE_MODEL_UNAVAILABLE',
      message: `Cloudflare Workers AI model "${model}" was not found or Account ID is invalid (${scrubbed}).`,
      upstreamMessage: scrubbed,
    };
  }

  if (status === 400 || upper.includes('NSFW') || upper.includes('SAFETY') || upper.includes('CONTENT')) {
    const isPolicy = upper.includes('NSFW') || upper.includes('SAFETY') || upper.includes('MODERATION');
    return {
      statusCode: 422,
      code: isPolicy ? 'PROMPT_POLICY_BLOCKED' : 'CLOUDFLARE_BAD_REQUEST',
      message: isPolicy
        ? 'Prompt triggered Cloudflare content safety filter. Adjust your scene description and try again (credit preserved).'
        : `Cloudflare rejected the prompt request: ${scrubbed}. No generation credit was consumed.`,
      upstreamMessage: scrubbed,
    };
  }

  return {
    statusCode: 502,
    code: 'CLOUDFLARE_UPSTREAM_UNAVAILABLE',
    message: `Cloudflare Workers AI service returned HTTP ${status} (${scrubbed}). No generation credit was consumed; please retry.`,
    upstreamMessage: scrubbed,
  };
}

export async function generateImageWithCloudflareWorkersAi(params: {
  prompt: string;
  model?: string;
  accountId?: string;
  apiToken?: string;
  isProbe?: boolean;
}): Promise<{ buffer: Buffer; mimeType: string; model: string; latencyMs: number }> {
  const model = (params.model || DEFAULT_CLOUDFLARE_IMAGE_MODEL).trim();
  const resolved =
    params.accountId && params.apiToken
      ? { accountId: params.accountId.trim(), apiToken: params.apiToken.trim() }
      : await resolveCloudflareCredentials();

  if (!resolved) {
    throw Object.assign(
      new Error(
        'Cloudflare Workers AI is selected for Round 1 image generation, but CF_ACCOUNT_ID / CF_API_TOKEN have not been configured yet. An Admin can add them directly inside the Round 1 CMS Panel or Railway Variables.'
      ),
      { statusCode: 503, code: 'CLOUDFLARE_NOT_CONFIGURED' }
    );
  }

  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(resolved.accountId)}/ai/run/${model}`;
  const payload = buildCloudflareImagePayload(model, params.prompt, Boolean(params.isProbe));
  const startedMs = Date.now();

  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resolved.apiToken}`,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(45_000),
      body: JSON.stringify(payload),
    });
  } catch (err: any) {
    const isTimeout = err?.name === 'TimeoutError' || String(err?.message || '').toLowerCase().includes('timeout');
    throw Object.assign(
      new Error(
        isTimeout
          ? 'Cloudflare Workers AI image request timed out. No generation credit was consumed — please retry.'
          : 'Network interruption while reaching Cloudflare Workers AI. No generation credit was consumed.'
      ),
      { statusCode: 502, code: isTimeout ? 'CLOUDFLARE_TIMEOUT' : 'CLOUDFLARE_NETWORK_ERROR' }
    );
  }

  const contentType = String(res.headers.get('content-type') || '').toLowerCase();

  if (!res.ok) {
    const rawText = await res.text().catch(() => '');
    const classified = classifyCloudflareFailure(res.status, rawText, model, [resolved.apiToken, resolved.accountId]);
    throw Object.assign(new Error(classified.message), {
      statusCode: classified.statusCode,
      code: classified.code,
      details: {
        provider: 'cloudflare',
        modelAttempted: model,
        upstreamStatus: res.status,
        upstreamMessage: classified.upstreamMessage,
      },
    });
  }

  let buffer: Buffer;
  let mimeType = 'image/png';

  if (contentType.startsWith('image/')) {
    const arr = await res.arrayBuffer();
    buffer = Buffer.from(arr);
    mimeType = contentType.split(';')[0] || 'image/png';
  } else {
    const data = (await res.json().catch(() => null)) as any;
    if (data && data.success === false) {
      const classified = classifyCloudflareFailure(502, JSON.stringify(data), model, [resolved.apiToken, resolved.accountId]);
      throw Object.assign(new Error(classified.message), {
        statusCode: classified.statusCode,
        code: classified.code,
      });
    }
    const rawImage = data?.result?.image ?? data?.image;
    if (typeof rawImage !== 'string' || rawImage.length === 0) {
      throw Object.assign(
        new Error(`Cloudflare model "${model}" completed without returning image bytes. No generation credit was consumed.`),
        { statusCode: 502, code: 'IMAGE_OUTPUT_MISSING' }
      );
    }
    const dataUrlMatch = rawImage.match(/^data:([^;]+);base64,(.+)$/i);
    if (dataUrlMatch) {
      mimeType = dataUrlMatch[1];
      buffer = Buffer.from(dataUrlMatch[2], 'base64');
    } else {
      buffer = Buffer.from(rawImage, 'base64');
    }
  }

  if (!buffer || buffer.byteLength === 0) {
    throw Object.assign(new Error('Cloudflare returned empty image bytes. No generation credit was consumed.'), {
      statusCode: 502,
      code: 'IMAGE_OUTPUT_MISSING',
    });
  }

  return {
    buffer,
    mimeType,
    model,
    latencyMs: Date.now() - startedMs,
  };
}

export async function chatWithCloudflareWorkersAi(params: {
  systemInstruction: string;
  history: Array<{ role: 'USER' | 'ASSISTANT'; content: string }>;
  userPrompt: string;
  model?: string;
}): Promise<{ text: string; model: string }> {
  const resolved = await resolveCloudflareCredentials();
  if (!resolved) {
    throw Object.assign(new Error('Cloudflare Workers AI is not configured.'), {
      statusCode: 503,
      code: 'CLOUDFLARE_NOT_CONFIGURED',
    });
  }
  const model = (params.model || DEFAULT_CLOUDFLARE_TEXT_MODEL).trim();
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(resolved.accountId)}/ai/run/${model}`;
  const messages = [
    { role: 'system', content: params.systemInstruction },
    ...params.history.slice(-10).map((m) => ({
      role: m.role === 'ASSISTANT' ? 'assistant' : 'user',
      content: m.content,
    })),
    { role: 'user', content: params.userPrompt },
  ];

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${resolved.apiToken}`,
      'Content-Type': 'application/json',
    },
    signal: AbortSignal.timeout(25_000),
    body: JSON.stringify({ messages, max_tokens: 700, temperature: 0.7 }),
  });

  if (!res.ok) {
    const rawText = await res.text().catch(() => '');
    const classified = classifyCloudflareFailure(res.status, rawText, model, [resolved.apiToken, resolved.accountId]);
    throw Object.assign(new Error(classified.message), {
      statusCode: classified.statusCode,
      code: classified.code,
    });
  }

  const data = (await res.json().catch(() => null)) as any;
  const replyText = String(data?.result?.response || data?.result?.choices?.[0]?.message?.content || '').trim();
  if (!replyText) {
    throw Object.assign(new Error('Cloudflare AI assistant returned an empty reply.'), {
      statusCode: 502,
      code: 'COPILOT_EMPTY_REPLY',
    });
  }

  return { text: replyText, model };
}

export async function saveAndVerifyCloudflareCredentials(params: {
  accountId: string;
  apiToken: string;
  model?: string;
  adminUserId: string;
  adminRole: string;
  ipAddress?: string;
}) {
  const cleanAccountId = params.accountId.trim();
  const cleanToken = params.apiToken.trim();
  const testModel = (params.model || DEFAULT_CLOUDFLARE_IMAGE_MODEL).trim();

  if (!/^[0-9a-zA-Z_-]{16,64}$/.test(cleanAccountId)) {
    throw Object.assign(
      new Error('Cloudflare Account ID format looks invalid (expected the 32-character hex ID from Cloudflare Dashboard).'),
      { statusCode: 400, code: 'INVALID_CF_ACCOUNT_ID' }
    );
  }
  if (/[\s\r\n\0]/.test(cleanToken) || cleanToken.length < 16 || cleanToken.length > 256) {
    throw Object.assign(
      new Error('Cloudflare API Token format is invalid. Copy the exact single-line token without spaces.'),
      { statusCode: 400, code: 'INVALID_CF_API_TOKEN' }
    );
  }

  // Genuine live probe against Cloudflare Workers AI before saving
  const probe = await generateImageWithCloudflareWorkersAi({
    prompt: 'minimal slate emblem icon with subtle glowing gold rim light',
    model: testModel,
    accountId: cleanAccountId,
    apiToken: cleanToken,
    isProbe: true,
  });

  const encrypted = encryptVaultSecret(cleanToken);

  await withTransaction(async (client) => {
    await client.query(
      `INSERT INTO organizer_api_credentials
        (provider, account_id, encrypted_token, token_iv, token_auth_tag, verified_model, verified_at, updated_by, updated_at)
       VALUES ('cloudflare', $1, $2, $3, $4, $5, NOW(), $6, NOW())
       ON CONFLICT (provider) DO UPDATE
       SET account_id = EXCLUDED.account_id,
           encrypted_token = EXCLUDED.encrypted_token,
           token_iv = EXCLUDED.token_iv,
           token_auth_tag = EXCLUDED.token_auth_tag,
           verified_model = EXCLUDED.verified_model,
           verified_at = NOW(),
           updated_by = EXCLUDED.updated_by,
           updated_at = NOW()`,
      [cleanAccountId, encrypted.encryptedSecret, encrypted.ivHex, encrypted.authTagHex, testModel, params.adminUserId]
    );

    await client.query(
      `UPDATE rounds
          SET config_json = COALESCE(config_json, '{}'::jsonb) || jsonb_build_object(
                'image_provider', 'cloudflare',
                'cloudflare_image_model', $1::text
              ),
              version = version + 1,
              updated_at = NOW()
        WHERE id = 1`,
      [testModel]
    );

    await writeAuditLog(
      {
        actorUserId: params.adminUserId,
        actorRole: params.adminRole,
        actionType: 'CLOUDFLARE_CREDENTIALS_VERIFIED',
        targetEntity: 'ROUND_1_PROVIDER',
        targetId: 'cloudflare',
        ipAddress: params.ipAddress,
        details: {
          accountIdMasked: maskAccountId(cleanAccountId),
          verifiedModel: probe.model,
          latencyMs: probe.latencyMs,
          bytes: probe.buffer.byteLength,
        },
      },
      client
    );
  });

  return getCloudflarePublicStatus();
}

export async function clearCloudflareCredentials(params: {
  adminUserId: string;
  adminRole: string;
  ipAddress?: string;
}) {
  await withTransaction(async (client) => {
    await client.query(`DELETE FROM organizer_api_credentials WHERE provider = 'cloudflare'`);
    await writeAuditLog(
      {
        actorUserId: params.adminUserId,
        actorRole: params.adminRole,
        actionType: 'CLOUDFLARE_CREDENTIALS_CLEARED',
        targetEntity: 'ROUND_1_PROVIDER',
        targetId: 'cloudflare',
        ipAddress: params.ipAddress,
      },
      client
    );
  });
  return getCloudflarePublicStatus();
}
