import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import sharp from 'sharp';
import { PGlite } from '@electric-sql/pglite';
import { setTestDbExecutor } from '../../backend/src/db/pool';
import { createApp } from '../../backend/src/app';
import { hashPassword } from '../../backend/src/services/shared/authService';
import { env } from '../../backend/src/config/env';

let pg: PGlite;
let app: ReturnType<typeof createApp>;
let uploadDir: string;
let originalUploadRoot: string;
let realPngBuffer: Buffer;
let realPngBase64: string;

async function loginAs(username: string, password: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/login').send({ username, password });
  return { res, agent, csrf: res.body?.csrfToken as string, user: res.body?.user };
}

describe('Round 1 Cloudflare Workers AI Integration & Vault Security', () => {
  beforeAll(async () => {
    uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doomsday_cf_r1_test_'));
    originalUploadRoot = env.UPLOAD_ROOT;
    (env as any).UPLOAD_ROOT = uploadDir;

    realPngBuffer = await sharp({
      create: { width: 512, height: 512, channels: 4, background: { r: 16, g: 52, b: 96, alpha: 1 } },
    })
      .png()
      .toBuffer();
    realPngBase64 = realPngBuffer.toString('base64');

    pg = new PGlite();
    setTestDbExecutor({
      query: (text, params) => pg.query(text, params) as any,
      withTransaction: (fn) => pg.transaction((tx) => fn(tx as any)),
    });

    for (const mig of [
      '001_complete_schema.sql',
      '002_seed_defaults.sql',
      '003_round5_strategy.sql',
      '005_admin_purge_guard.sql',
      '006_gemini_onboarding.sql',
      '007_round1_overhaul.sql',
      '008_cloudflare_image_provider.sql',
    ]) {
      const sql = fs.readFileSync(path.resolve(__dirname, '../../database/migrations', mig), 'utf8');
      await pg.exec(sql);
    }

    const [adminHash, judgeHash, teamHash] = await Promise.all([
      hashPassword('AdminCfSecret#2026!'),
      hashPassword('JudgeCfSecret#2026!'),
      hashPassword('TeamCfSecret#2026!'),
    ]);

    await pg.query(
      `INSERT INTO users (username, password_hash, role_code, display_name)
       VALUES ('cf_admin', $1, 'ADMIN', 'Nick Fury Admin'),
              ('cf_judge', $2, 'JUDGE', 'Wanda Maximoff Judge')`,
      [adminHash, judgeHash]
    );

    const t1 = await pg.query<{ id: string }>(
      `INSERT INTO teams (team_code, team_name, status, is_checked_in) VALUES ('CF-01', 'Cloud Squad 1', 'ACTIVE', TRUE) RETURNING id`
    );
    await pg.query(
      `INSERT INTO users (username, password_hash, role_code, team_id, display_name)
       VALUES ('cfsq01', $1, 'TEAM', $2, 'Captain Cloud')`,
      [teamHash, t1.rows[0].id]
    );

    app = createApp();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    (env as any).UPLOAD_ROOT = originalUploadRoot;
    setTestDbExecutor(null);
    await pg.close();
    fs.rmSync(uploadDir, { recursive: true, force: true });
  });

  it('unlocks Round 1 with free Gemini text key under Cloudflare mode, enforces vault security/RBAC, and generates JSON + binary images atomically', async () => {
    const cfAccountId = '0123456789abcdef0123456789abcdef';
    const cfSecretToken = 'cf_workers_ai_secret_token_xyz987654321';
    const sqFreeGeminiKey = 'AIzaSyFreeTierTextOnlyKeyForCloudflareTest99';

    // Mock Google (only text generateContent needed; simulate 429 if flash-image were ever called) + Cloudflare endpoints
    const seenRequests: Array<{ url: string; auth?: string; body?: any }> = [];
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input?.url ?? '';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : {};

      if (url.startsWith('https://generativelanguage.googleapis.com/')) {
        seenRequests.push({ url });
        if (url.includes('flash-image')) {
          return new Response(
            JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED', message: 'Free tier limit: 0' } }),
            { status: 429, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('gemini-2.5-flash-lite')) {
          return new Response(JSON.stringify({ error: { status: 'NOT_FOUND', message: 'New project restricted' } }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (JSON.stringify(parsedBody).includes('TRIGGER_CF_COPILOT_FALLBACK')) {
          return new Response(JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED', message: 'Gemini quota hit' } }), {
            status: 429,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: 'OK' }] } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.startsWith('https://api.cloudflare.com/client/v4/')) {
        const auth = headers.Authorization ?? headers.authorization ?? '';
        seenRequests.push({ url, auth, body: parsedBody });
        if (auth !== `Bearer ${cfSecretToken}`) {
          return new Response(
            JSON.stringify({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }),
            { status: 403, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('@cf/meta/llama-3.1-8b-instruct')) {
          return new Response(
            JSON.stringify({
              success: true,
              result: {
                response:
                  'Try deeper twilight contrast! [SUGGESTED_PROMPT]Obsidian fortress glowing with arc emerald mist under stormy aurora[/SUGGESTED_PROMPT]',
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (JSON.stringify(parsedBody).includes('SIMULATE_CF_429')) {
          return new Response(
            JSON.stringify({ success: false, errors: [{ code: 429, message: 'Daily 10000 neuron rate limit reached' }] }),
            { status: 429, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('@cf/bytedance/stable-diffusion-xl-lightning')) {
          // Verify binary image/* response path cleanly
          return new Response(new Uint8Array(realPngBuffer), {
            status: 200,
            headers: { 'Content-Type': 'image/png' },
          });
        }
        // Default FLUX.1-schnell JSON base64 response path
        return new Response(
          JSON.stringify({ success: true, result: { image: realPngBase64 } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return realFetch(input, init);
    });

    // 1. Participant onboards with free-tier Gemini 3.5 key -> PASSES cleanly & sees imageProvider='cloudflare'
    const sq1 = await loginAs('cfsq01', 'TeamCfSecret#2026!');
    const onb = await sq1.agent
      .post('/api/v1/onboarding/gemini-key')
      .set('X-CSRF-Token', sq1.csrf)
      .send({ apiKey: sqFreeGeminiKey });
    expect(onb.status).toBe(200);
    expect(onb.body.onboardingCompleted).toBe(true);
    expect(onb.body.verifiedModel).toBe('gemini-3.5-flash-lite');
    expect(onb.body.imageProvider).toBe('cloudflare');
    // Gemini image endpoint should NOT even have blocked or failed them under Cloudflare mode
    expect(seenRequests.some((r) => r.url.includes('flash-image'))).toBe(false);

    // 2. Participant is NOT blocked from Round 1 workspace despite zero Gemini image billing!
    const wsInitial = await sq1.agent.get('/api/v1/round1/workspace');
    expect(wsInitial.status).toBe(200);
    expect(wsInitial.body.config.imageProvider).toBe('cloudflare');
    expect(wsInitial.body.config.cloudflareImageModel).toBe('@cf/black-forest-labs/flux-1-schnell');
    expect(wsInitial.body.config.cloudflareConfigured).toBe(false);

    // 3. RBAC check: TEAM & JUDGE cannot touch admin Cloudflare routes
    const sqStatusBlocked = await sq1.agent.get('/api/v1/admin/round1/cloudflare-status');
    expect(sqStatusBlocked.status).toBe(403);
    const judge = await loginAs('cf_judge', 'JudgeCfSecret#2026!');
    const judgePostBlocked = await judge.agent
      .post('/api/v1/admin/round1/cloudflare-credentials')
      .set('X-CSRF-Token', judge.csrf)
      .send({ accountId: cfAccountId, apiToken: cfSecretToken });
    expect(judgePostBlocked.status).toBe(403);

    // 4. Open Round 1 & set maxGenerations = 2
    const admin = await loginAs('cf_admin', 'AdminCfSecret#2026!');
    const ev0 = await admin.agent.get('/api/v1/event/state');
    await admin.agent
      .post('/api/v1/admin/event/transition')
      .set('X-CSRF-Token', admin.csrf)
      .send({ targetStatus: 'READY', roundNumber: 1, expectedVersion: ev0.body.event.version });
    const ev1 = await admin.agent.get('/api/v1/event/state');
    await admin.agent
      .post('/api/v1/admin/event/transition')
      .set('X-CSRF-Token', admin.csrf)
      .send({ targetStatus: 'ROUND_ACTIVE', roundNumber: 1, expectedVersion: ev1.body.event.version });
    await admin.agent
      .patch('/api/v1/admin/rounds/1/config')
      .set('X-CSRF-Token', admin.csrf)
      .send({ maxGenerations: 2, imageProvider: 'cloudflare' });

    // Generating before Cloudflare credentials exist fails gracefully (503 CLOUDFLARE_NOT_CONFIGURED) with 0 quota consumed
    const missingCfGen = await sq1.agent
      .post('/api/v1/round1/generations')
      .set('X-CSRF-Token', sq1.csrf)
      .set('Idempotency-Key', 'cf-missing-1')
      .send({ promptText: 'Obsidian fortress illuminated by golden quantum spires' });
    expect(missingCfGen.status).toBe(503);
    expect(missingCfGen.body.error).toBe('CLOUDFLARE_NOT_CONFIGURED');
    expect(missingCfGen.body.message).toContain('Cloudflare Workers AI');
    expect(missingCfGen.body.message).not.toBe('An internal server error occurred.');

    // 5. Bad Cloudflare token is rejected live BEFORE saving
    const badCfSave = await admin.agent
      .post('/api/v1/admin/round1/cloudflare-credentials')
      .set('X-CSRF-Token', admin.csrf)
      .send({ accountId: cfAccountId, apiToken: 'invalid_cloudflare_token_0000' });
    expect(badCfSave.status).toBe(403);
    expect(badCfSave.body.error).toBe('CLOUDFLARE_AUTH_ERROR');
    const dbEmpty = await pg.query(`SELECT COUNT(*)::int AS cnt FROM organizer_api_credentials`);
    expect(dbEmpty.rows[0].cnt).toBe(0);

    // 6. Valid Cloudflare credentials verify, encrypt at rest, and NEVER leak plaintext
    const goodCfSave = await admin.agent
      .post('/api/v1/admin/round1/cloudflare-credentials')
      .set('X-CSRF-Token', admin.csrf)
      .send({
        accountId: cfAccountId,
        apiToken: cfSecretToken,
        model: '@cf/black-forest-labs/flux-1-schnell',
      });
    expect(goodCfSave.status).toBe(200);
    expect(goodCfSave.body.configured).toBe(true);
    expect(goodCfSave.body.source).toBe('VAULT');
    expect(JSON.stringify(goodCfSave.body)).not.toContain(cfSecretToken);
    expect(JSON.stringify(goodCfSave.body)).not.toContain(cfAccountId);

    // Confirm encrypted_token stored in DB is ciphertext, not plaintext
    const dbRow = await pg.query(`SELECT account_id, encrypted_token FROM organizer_api_credentials WHERE provider = 'cloudflare'`);
    expect(dbRow.rows.length).toBe(1);
    expect(dbRow.rows[0].encrypted_token).not.toContain(cfSecretToken);

    // Check flux-1-schnell did NOT receive unsupported width/height parameters!
    const fluxProbe = seenRequests.find((r) => r.url.includes('flux-1-schnell'));
    expect(fluxProbe).toBeTruthy();
    expect(fluxProbe?.body?.width).toBeUndefined();
    expect(fluxProbe?.body?.height).toBeUndefined();

    // 7. Cloudflare rate limit (429) consumes ZERO quota
    const rateFail = await sq1.agent
      .post('/api/v1/round1/generations')
      .set('X-CSRF-Token', sq1.csrf)
      .set('Idempotency-Key', 'cf-429-1')
      .send({ promptText: 'SIMULATE_CF_429 dramatic cybernetic sentinel in fog' });
    expect(rateFail.status).toBe(429);
    expect(rateFail.body.error).toBe('CLOUDFLARE_QUOTA_EXHAUSTED');

    // 8. Real Generation #1 (FLUX.1 Schnell JSON base64 -> stored full & thumb WebP cleanly, uses 1/2 quota)
    const gen1 = await sq1.agent
      .post('/api/v1/round1/generations')
      .set('X-CSRF-Token', sq1.csrf)
      .set('Idempotency-Key', 'cf-gen-1')
      .send({ promptText: 'Stark citadel under stormy cobalt sky with arc reactor beacon' });
    expect(gen1.status).toBe(201);
    expect(gen1.body.generation.status).toBe('SUCCEEDED');
    expect(gen1.body.generation.model_name).toBe('@cf/black-forest-labs/flux-1-schnell');

    // 9. Admin switches Cloudflare model to SDXL Lightning (binary image/png output) -> Generation #2 uses 2/2 quota
    const sw = await admin.agent
      .patch('/api/v1/admin/rounds/1/config')
      .set('X-CSRF-Token', admin.csrf)
      .send({ cloudflareImageModel: '@cf/bytedance/stable-diffusion-xl-lightning' });
    expect(sw.status).toBe(200);

    const gen2 = await sq1.agent
      .post('/api/v1/round1/generations')
      .set('X-CSRF-Token', sq1.csrf)
      .set('Idempotency-Key', 'cf-gen-2')
      .send({ promptText: 'Golden obsidian hall reflecting holographic runes' });
    expect(gen2.status).toBe(201);
    expect(gen2.body.generation.model_name).toBe('@cf/bytedance/stable-diffusion-xl-lightning');

    // 10. Allowance (2) exhausted -> 3rd attempt blocked cleanly (409)
    const gen3 = await sq1.agent
      .post('/api/v1/round1/generations')
      .set('X-CSRF-Token', sq1.csrf)
      .set('Idempotency-Key', 'cf-gen-3')
      .send({ promptText: 'Another scene beyond allowance' });
    expect(gen3.status).toBe(409);
    expect(gen3.body.error).toBe('R1_GENERATION_LIMIT_EXHAUSTED');

    // 11. Copilot falls back seamlessly to Cloudflare Llama if participant Gemini hits 429
    const chatRes = await sq1.agent
      .post('/api/v1/round1/chat')
      .set('X-CSRF-Token', sq1.csrf)
      .send({ message: 'TRIGGER_CF_COPILOT_FALLBACK improve lighting', currentPrompt: 'Stark citadel' });
    expect(chatRes.status).toBe(201);
    expect(chatRes.body.assistantMessage.model_used).toBe('@cf/meta/llama-3.1-8b-instruct');
    expect(chatRes.body.assistantMessage.suggested_prompt).toContain('Obsidian fortress');
  });
});
