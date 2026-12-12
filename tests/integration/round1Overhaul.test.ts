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
let realPngBase64: string;
let teamKeys: Record<string, string> = {};

async function loginAs(username: string, password: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/login').send({ username, password });
  return { res, agent, csrf: res.body?.csrfToken as string, user: res.body?.user };
}

function mockGeminiRouting(
  customHandler?: (opts: { url: string; apiKey: string; body: any }) => Promise<{ status: number; body: any }> | { status: number; body: any }
) {
  const realFetch = globalThis.fetch;
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input?.url ?? '';
    if (url.startsWith('https://generativelanguage.googleapis.com/')) {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const apiKey = headers['x-goog-api-key'] ?? headers['X-Goog-Api-Key'] ?? '';
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : {};

      if (customHandler) {
        const out = await customHandler({ url, apiKey, body: parsedBody });
        return new Response(JSON.stringify(out.body), {
          status: out.status,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.includes('gemini-2.5-flash-image')) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ inlineData: { mimeType: 'image/png', data: realPngBase64 } }],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: 'Consider adding strong diagonal rim lighting and reflective obsidian floors. [SUGGESTED_PROMPT]Dramatic dusk shot of Stark tower bathed in volumetric amber rim light, wet obsidian plaza reflecting holographic schematics, crisp 35mm architectural composition[/SUGGESTED_PROMPT]',
                  },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 64, totalTokenCount: 184 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return realFetch(input, init);
  });
}

describe('Round 1 Overhaul — 12-Team Competition, Image Generation, AI Copilot & Judge Evaluation (Scenarios 1–47)', () => {
  const teamIds: string[] = [];

  beforeAll(async () => {
    uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doomsday_r1_overhaul_test_'));
    originalUploadRoot = env.UPLOAD_ROOT;
    (env as any).UPLOAD_ROOT = uploadDir;

    // Generate authentic 512x512 RGBA image bytes with Sharp so image decode + WebP + thumbnail pipelines execute genuinely
    const pngBuf = await sharp({
      create: { width: 512, height: 512, channels: 4, background: { r: 22, g: 38, b: 84, alpha: 1 } },
    })
      .png()
      .toBuffer();
    realPngBase64 = pngBuf.toString('base64');

    pg = new PGlite();
    setTestDbExecutor({
      query: (text, params) => pg.query(text, params) as any,
      withTransaction: (fn) => pg.transaction((tx) => fn(tx as any)),
    });

    const migrationsDir = path.resolve(__dirname, '../../database/migrations');
    for (const mig of fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()) {
      const sql = fs.readFileSync(path.join(migrationsDir, mig), 'utf8');
      await pg.exec(sql);
    }

    // Force Gemini mode & unset generation limits initially so Scenarios 7-8/13 test strict image gating & unconfigured cap
    await pg.query(
      `UPDATE rounds
          SET config_json = (COALESCE(config_json, '{}'::jsonb) || '{"image_provider":"gemini","max_generations":null}'::jsonb) - 'max_generations_per_slot'
        WHERE id = 1`
    );

    const [saHash, admHash, j1Hash, j2Hash, teamHash] = await Promise.all([
      hashPassword('SuperSecret#2026!'),
      hashPassword('AdminSecret#2026!'),
      hashPassword('JudgeOneSecret#2026!'),
      hashPassword('JudgeTwoSecret#2026!'),
      hashPassword('TeamSecret#2026!'),
    ]);

    await pg.query(
      `INSERT INTO users (username, password_hash, role_code, display_name)
       VALUES ('r1_super', $1, 'SUPER_ADMIN', 'Director Fury'),
              ('r1_admin', $2, 'ADMIN', 'Maria Hill Ops'),
              ('r1_judge1', $3, 'JUDGE', 'Judge Strange'),
              ('r1_judge2', $4, 'JUDGE', 'Judge Banner')`,
      [saHash, admHash, j1Hash, j2Hash]
    );

    for (let i = 1; i <= 12; i++) {
      const code = `SQ-${String(i).padStart(2, '0')}`;
      const uname = `r1sq${String(i).padStart(2, '0')}`;
      const tRes = await pg.query<{ id: string }>(
        `INSERT INTO teams (team_code, team_name, status, is_checked_in) VALUES ($1, $2, 'ACTIVE', TRUE) RETURNING id`,
        [code, `Squad ${code}`]
      );
      teamIds.push(tRes.rows[0].id);
      await pg.query(
        `INSERT INTO users (username, password_hash, role_code, team_id, display_name)
         VALUES ($1, $2, 'TEAM', $3, $4)`,
        [uname, teamHash, tRes.rows[0].id, `Captain ${code}`]
      );
      teamKeys[uname] = `AIzaSyValidR1KeySquad${String(i).padStart(2, '0')}XYZ123456`;
    }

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

  it('Scenarios 7-8, 13 & Part 2/8: enforces CMS max_generations configuration, RBAC on scoring policy, and strict image-capability gate', async () => {
    // Text-only key fails gemini-2.5-flash-image verification
    mockGeminiRouting(async ({ url }) => {
      if (url.includes('flash-image')) {
        return {
          status: 429,
          body: { error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded for free_tier billing limit: 0' } },
        };
      }
      return { status: 200, body: { candidates: [{ content: { parts: [{ text: 'OK' }] } }] } };
    });

    const sq1 = await loginAs('r1sq01', 'TeamSecret#2026!');
    const textOnlyKey = 'AIzaSyTextOnlyKeyNoBilling987654';
    const onbRes = await sq1.agent
      .post('/api/v1/onboarding/gemini-key')
      .set('X-CSRF-Token', sq1.csrf)
      .send({ apiKey: textOnlyKey });
    expect(onbRes.status).toBe(200);
    expect(onbRes.body.onboardingCompleted).toBe(true);
    expect(onbRes.body.imageGenerationVerified).toBe(false);
    expect(onbRes.body.lastImageErrorCode).toBe('IMAGE_QUOTA_OR_BILLING_REQUIRED');

    // Participant with unverified image capability MUST be blocked from entering Round 1 workspace & generating
    const wsBlocked = await sq1.agent.get('/api/v1/round1/workspace');
    expect(wsBlocked.status).toBe(403);
    expect(wsBlocked.body.error).toBe('R1_IMAGE_CAPABILITY_UNVERIFIED');

    const genBlocked = await sq1.agent
      .post('/api/v1/round1/generations')
      .set('X-CSRF-Token', sq1.csrf)
      .set('Idempotency-Key', 'gate-block-1')
      .send({ promptText: 'Detailed holographic laboratory scene with golden light' });
    expect(genBlocked.status).toBe(403);
    expect(genBlocked.body.error).toBe('R1_IMAGE_CAPABILITY_UNVERIFIED');

    // Re-verify once image capability works -> unlocks Round 1 seamlessly
    vi.restoreAllMocks();
    mockGeminiRouting();
    const reverify = await sq1.agent
      .post('/api/v1/onboarding/gemini-verify-image')
      .set('X-CSRF-Token', sq1.csrf);
    expect(reverify.status).toBe(200);
    expect(reverify.body.imageGenerationVerified).toBe(true);

    // Admin transitions SETUP -> READY -> ROUND_ACTIVE BEFORE configuring max_generations -> generate MUST refuse (zero hardcoded limit!)
    const admin = await loginAs('r1_admin', 'AdminSecret#2026!');
    const ev0 = await admin.agent.get('/api/v1/event/state');
    const toReady = await admin.agent
      .post('/api/v1/admin/event/transition')
      .set('X-CSRF-Token', admin.csrf)
      .send({ targetStatus: 'READY', roundNumber: 1, expectedVersion: ev0.body.event.version });
    expect(toReady.status).toBe(200);

    const evReady = await admin.agent.get('/api/v1/event/state');
    const toActive = await admin.agent
      .post('/api/v1/admin/event/transition')
      .set('X-CSRF-Token', admin.csrf)
      .send({ targetStatus: 'ROUND_ACTIVE', roundNumber: 1, expectedVersion: evReady.body.event.version });
    expect(toActive.status).toBe(200);

    const unconfiguredGen = await sq1.agent
      .post('/api/v1/round1/generations')
      .set('X-CSRF-Token', sq1.csrf)
      .set('Idempotency-Key', 'unconfigured-allowance-1')
      .send({ promptText: 'Stark reactor hall glowing with cobalt beams and brushed titanium walls' });
    expect(unconfiguredGen.status).toBe(409);
    expect(unconfiguredGen.body.error).toBe('R1_ALLOWANCE_NOT_CONFIGURED');

    // ADMIN cannot alter bonus point / rubric scoring rules (Super Admin only)
    const adminBonusBlocked = await admin.agent
      .patch('/api/v1/admin/rounds/1/config')
      .set('X-CSRF-Token', admin.csrf)
      .send({ bonusPointsEnabled: true });
    expect(adminBonusBlocked.status).toBe(403);
    expect(adminBonusBlocked.body.error).toBe('SUPER_ADMIN_ONLY');

    // Admin configures max_generations = 3 & Super Admin enables bonus points (cap 10)
    const sa = await loginAs('r1_super', 'SuperSecret#2026!');
    const cfgAdmin = await admin.agent
      .patch('/api/v1/admin/rounds/1/config')
      .set('X-CSRF-Token', admin.csrf)
      .send({
        maxGenerations: 3,
        aiAssistantEnabled: true,
        firstFinisherEnabled: true,
        challengeBrief: 'Reconstruct the Stark Arc Vault at twilight.',
      });
    expect(cfgAdmin.status).toBe(200);

    const cfgSa = await sa.agent
      .patch('/api/v1/admin/rounds/1/config')
      .set('X-CSRF-Token', sa.csrf)
      .send({ bonusPointsEnabled: true, maxBonusPoints: 10 });
    expect(cfgSa.status).toBe(200);

    // Onboard remaining 11 squads concurrently (12 total teams active with image capability!)
    await Promise.all(
      Array.from({ length: 11 }, async (_, idx) => {
        const uname = `r1sq${String(idx + 2).padStart(2, '0')}`;
        const s = await loginAs(uname, 'TeamSecret#2026!');
        const r = await s.agent
          .post('/api/v1/onboarding/gemini-key')
          .set('X-CSRF-Token', s.csrf)
          .send({ apiKey: teamKeys[uname] });
        expect(r.status).toBe(200);
        expect(r.body.imageGenerationVerified).toBe(true);
      })
    );
  });

  it('Scenarios 1-6, 9-12, 14-24, 40-47: generation workflow, failure credit protection, concurrency quota lock, AI copilot, and storage isolation', async () => {
    const sq1 = await loginAs('r1sq01', 'TeamSecret#2026!');
    const sq2 = await loginAs('r1sq02', 'TeamSecret#2026!');

    // Scenario 10-12: Corrupt image upload & model unavailable failures MUST NOT consume quota!
    mockGeminiRouting(async ({ url }) => {
      if (url.includes('flash-image')) {
        return {
          status: 200,
          body: { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'NOT_VALID_IMAGE_BYTES' } }] } }] },
        };
      }
      return { status: 200, body: { candidates: [{ content: { parts: [{ text: 'OK' }] } }] } };
    });
    const corruptFail = await sq2.agent
      .post('/api/v1/round1/generations')
      .set('X-CSRF-Token', sq2.csrf)
      .set('Idempotency-Key', 'fail-corrupt-1')
      .send({ promptText: 'Futuristic control chamber with radial hologram rings' });
    expect(corruptFail.status).toBe(502);
    expect(corruptFail.body.error).toBe('IMAGE_DECODE_FAILED');

    vi.restoreAllMocks();
    mockGeminiRouting(async () => ({
      status: 404,
      body: { error: { status: 'NOT_FOUND', message: 'gemini-2.5-flash-image unavailable' } },
    }));
    const modelFail = await sq2.agent
      .post('/api/v1/round1/generations')
      .set('X-CSRF-Token', sq2.csrf)
      .set('Idempotency-Key', 'fail-model-1')
      .send({ promptText: 'Futuristic control chamber with radial hologram rings' });
    expect(modelFail.status).toBe(404);
    expect(modelFail.body.error).toBe('MODEL_UNAVAILABLE');

    // Recover sq2 image verification cleanly after restoring provider access
    vi.restoreAllMocks();
    mockGeminiRouting();
    const recoverSq2 = await sq2.agent
      .post('/api/v1/onboarding/gemini-verify-image')
      .set('X-CSRF-Token', sq2.csrf);
    expect(recoverSq2.status).toBe(200);
    expect(recoverSq2.body.imageGenerationVerified).toBe(true);

    // Verify SQ-02 still has ALL 3 remaining generations after failed attempts!
    const wsSq2AfterFail = await sq2.agent.get('/api/v1/round1/workspace');
    expect(wsSq2AfterFail.status).toBe(200);
    expect(wsSq2AfterFail.body.session.successfulGenerations).toBe(0);
    expect(wsSq2AfterFail.body.session.failedGenerations).toBe(2);
    expect(wsSq2AfterFail.body.session.remainingGenerations).toBe(3);

    // Scenario 1-4, 15, 19-24: Real generation, idempotency replay, AI copilot chat + image inspection, zero chat credit charge
    vi.restoreAllMocks();
    const sawMultimodalChat: boolean[] = [];
    mockGeminiRouting(async ({ url, body }) => {
      if (url.includes('flash-lite')) {
        const lastParts = body?.contents?.[body.contents.length - 1]?.parts ?? [];
        sawMultimodalChat.push(lastParts.some((p: any) => Boolean(p?.inlineData?.data)));
        if (JSON.stringify(body).includes('FORCE_CHAT_FAIL')) {
          return { status: 503, body: { error: { status: 'UNAVAILABLE', message: 'Upstream busy' } } };
        }
        return {
          status: 200,
          body: {
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: 'Strong subject anchor! [SUGGESTED_PROMPT]Refined Stark Arc Vault at twilight with rim lighting, dramatic camera depth, composition symmetry, specular titanium and atmospheric cyan glow[/SUGGESTED_PROMPT]',
                    },
                  ],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 150, candidatesTokenCount: 70, totalTokenCount: 220 },
          },
        };
      }
      return {
        status: 200,
        body: { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: realPngBase64 } }] } }] },
      };
    });

    // Generation 1 on SQ-01
    const g1 = await sq1.agent
      .post('/api/v1/round1/generations')
      .set('X-CSRF-Token', sq1.csrf)
      .set('Idempotency-Key', 'sq1-gen-1')
      .send({ promptText: 'First draft of Stark Arc Vault with twilight glass facade and glowing reactor' });
    expect(g1.status).toBe(201);
    const gen1 = g1.body.generation;
    expect(gen1.generation_number).toBe(1);
    expect(gen1.full_asset_id).toBeTruthy();
    expect(gen1.thumbnail_asset_id).toBeTruthy();
    expect(gen1.full_asset_id).not.toBe(gen1.thumbnail_asset_id);

    // Duplicate click with identical Idempotency-Key replays WITHOUT charging another credit!
    const g1Replay = await sq1.agent
      .post('/api/v1/round1/generations')
      .set('X-CSRF-Token', sq1.csrf)
      .set('Idempotency-Key', 'sq1-gen-1')
      .send({ promptText: 'First draft of Stark Arc Vault with twilight glass facade and glowing reactor' });
    expect(g1Replay.status).toBe(200);
    expect(g1Replay.body.replayed).toBe(true);

    // Chat with Creative Assistant referencing Gen #1 image (multimodal inlineData) -> consumes 0 image credits!
    const chat1 = await sq1.agent
      .post('/api/v1/round1/chat')
      .set('X-CSRF-Token', sq1.csrf)
      .send({
        message: 'Critique lighting and suggest an improved prompt for generation 2.',
        currentPrompt: 'First draft of Stark Arc Vault with twilight glass facade',
        selectedGenerationId: gen1.id,
      });
    expect(chat1.status).toBe(201);
    expect(chat1.body.assistantMessage.suggested_prompt).toContain('Refined Stark Arc Vault');
    expect(sawMultimodalChat[0]).toBe(true);

    // Failed chatbot API call does NOT corrupt session or image credits
    const chatFail = await sq1.agent
      .post('/api/v1/round1/chat')
      .set('X-CSRF-Token', sq1.csrf)
      .send({ message: 'FORCE_CHAT_FAIL' });
    expect(chatFail.status).toBe(502);

    const wsAfterChat = await sq1.agent.get('/api/v1/round1/workspace');
    expect(wsAfterChat.body.session.successfulGenerations).toBe(1);
    expect(wsAfterChat.body.session.remainingGenerations).toBe(2);
    expect(wsAfterChat.body.session.textChatTurns).toBe(1);
    expect(wsAfterChat.body.chatHistory.length).toBe(2);
    expect(wsAfterChat.body.finalSubmission).toBeNull(); // Never auto-submitted!

    // Scenario 14, 18: SQ-01 fires 5 concurrent generation requests when only 2 credits remain -> strictly <= 2 succeed!
    const burst = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        sq1.agent
          .post('/api/v1/round1/generations')
          .set('X-CSRF-Token', sq1.csrf)
          .set('Idempotency-Key', `sq1-burst-${n}`)
          .send({ promptText: `Iterative lighting refinement burst ${n} with dramatic composition shadows and foreground framing` })
      )
    );
    const succeededBurst = burst.filter((r) => r.status === 201);
    expect(succeededBurst.length).toBe(2);

    // Exhausted quota rejects further attempts cleanly, keeps gallery & selection intact across refresh/relogin
    const exhaustedReq = await sq1.agent
      .post('/api/v1/round1/generations')
      .set('X-CSRF-Token', sq1.csrf)
      .set('Idempotency-Key', 'sq1-over-limit')
      .send({ promptText: 'Attempting 4th generation beyond cap of 3' });
    expect([409, 429]).toContain(exhaustedReq.status);

    // Participant-to-participant storage isolation (Scenario 43, 46): SQ-02 CANNOT fetch SQ-01's private image or select SQ-01's gen!
    const stealMedia = await sq2.agent.get(`/api/v1/media/private/${gen1.full_asset_id}`);
    expect(stealMedia.status).toBe(403);
    expect(stealMedia.body.error).toBe('ASSET_TEAM_ISOLATED');

    const stealThumb = await sq2.agent.get(`/api/v1/media/private/${gen1.thumbnail_asset_id}`);
    expect(stealThumb.status).toBe(403);

    const ownMedia = await sq1.agent.get(`/api/v1/media/private/${gen1.full_asset_id}`);
    expect(ownMedia.status).toBe(200);
    expect(ownMedia.headers['content-type']).toContain('image/webp');

    const stealSelect = await sq2.agent
      .post(`/api/v1/round1/generations/${gen1.id}/select`)
      .set('X-CSRF-Token', sq2.csrf);
    expect(stealSelect.status).toBe(404);

    // Re-login persistence check (Scenario 17): SQ-01 logs out & back in -> gallery keeps all 3 images, workflow READY_TO_SUBMIT
    await sq1.agent.post('/api/v1/auth/logout').set('X-CSRF-Token', sq1.csrf);
    const sq1Relogin = await loginAs('r1sq01', 'TeamSecret#2026!');
    const wsRelogin = await sq1Relogin.agent.get('/api/v1/round1/workspace');
    expect(wsRelogin.status).toBe(200);
    expect(wsRelogin.body.session.successfulGenerations).toBe(3);
    expect(wsRelogin.body.session.remainingGenerations).toBe(0);
    expect(wsRelogin.body.generations.filter((g: any) => g.status === 'SUCCEEDED').length).toBe(3);
  });

  it('Scenarios 25-39, 44-47: 12 teams generate & submit concurrently, first-finisher identification, AI flags, tie-breaker, bonus audit, & resubmission override', async () => {
    vi.restoreAllMocks();
    mockGeminiRouting();

    // Remaining 11 teams generate concurrently (SQ-01 already generated 3)
    const sqSessions = await Promise.all(
      Array.from({ length: 12 }, (_, idx) => loginAs(`r1sq${String(idx + 1).padStart(2, '0')}`, 'TeamSecret#2026!'))
    );

    await Promise.all(
      sqSessions.slice(1).map((s, idx) =>
        s.agent
          .post('/api/v1/round1/generations')
          .set('X-CSRF-Token', s.csrf)
          .set('Idempotency-Key', `team-${idx + 2}-gen-1`)
          .send({
            promptText:
              idx === 0
                ? 'Masterpiece twilight Stark tower with cinematic foreground framing, rim lighting, cobalt glass composition, atmospheric depth, detailed holographic shadows, and architectural foreground polish'
                : `Squad ${idx + 2} scene reconstruction of laboratory reactor lighting and silhouette framing`,
          })
      )
    );

    // SQ-02 submits FIRST sequentially -> MUST become unambiguous FIRST FINISHER with submission_order = 1!
    const sq2Ws = await sqSessions[1].agent.get('/api/v1/round1/workspace');
    const sq2GenId = sq2Ws.body.generations.find((g: any) => g.status === 'SUCCEEDED').id;

    // Must reject unconfirmed final submission (Scenario 26)
    const unconfirmed = await sqSessions[1].agent
      .post('/api/v1/round1/final-submit')
      .set('X-CSRF-Token', sqSessions[1].csrf)
      .send({ generationId: sq2GenId, confirmSubmission: false });
    expect(unconfirmed.status).toBe(422);

    const sq2Submit = await sqSessions[1].agent
      .post('/api/v1/round1/final-submit')
      .set('X-CSRF-Token', sqSessions[1].csrf)
      .send({ generationId: sq2GenId, confirmSubmission: true });
    expect(sq2Submit.status).toBe(201);
    expect(sq2Submit.body.submission.is_first_finisher).toBe(true);
    expect(sq2Submit.body.submission.submission_order).toBe(1);
    expect(sq2Submit.body.submission.ai_flag_status).toBe('EXCEPTIONAL'); // Detailed prompt + verified image flagged automatically!

    // Duplicate final submission blocked cleanly (Scenario 27)
    const dupSubmit = await sqSessions[1].agent
      .post('/api/v1/round1/final-submit')
      .set('X-CSRF-Token', sqSessions[1].csrf)
      .send({ generationId: sq2GenId, confirmSubmission: true });
    expect(dupSubmit.status).toBe(409);
    expect(dupSubmit.body.error).toBe('ALREADY_SUBMITTED');

    // SQ-01 submits SECOND cleanly even with 0 remaining generation credits! (Scenario 25 & 18)
    const sq1Ws = await sqSessions[0].agent.get('/api/v1/round1/workspace');
    const sq1Pick = sq1Ws.body.generations.filter((g: any) => g.status === 'SUCCEEDED')[1].id;
    const sq1Select = await sqSessions[0].agent
      .post(`/api/v1/round1/generations/${sq1Pick}/select`)
      .set('X-CSRF-Token', sqSessions[0].csrf);
    expect(sq1Select.status).toBe(200);

    const sq1Submit = await sqSessions[0].agent
      .post('/api/v1/round1/final-submit')
      .set('X-CSRF-Token', sqSessions[0].csrf)
      .send({ generationId: sq1Pick, confirmSubmission: true });
    expect(sq1Submit.status).toBe(201);
    expect(sq1Submit.body.submission.is_first_finisher).toBe(false);
    expect(sq1Submit.body.submission.submission_order).toBe(2);

    // Remaining 10 squads (SQ-03..SQ-12) submit concurrently
    const remainingSubs = await Promise.all(
      sqSessions.slice(2).map(async (s) => {
        const ws = await s.agent.get('/api/v1/round1/workspace');
        const gId = ws.body.generations[0].id;
        return s.agent
          .post('/api/v1/round1/final-submit')
          .set('X-CSRF-Token', s.csrf)
          .send({ generationId: gId, confirmSubmission: true });
      })
    );
    for (const r of remainingSubs) {
      expect(r.status).toBe(201);
    }

    // Move Round 1 to EVALUATION
    const admin = await loginAs('r1_admin', 'AdminSecret#2026!');
    const evNow = await admin.agent.get('/api/v1/event/state');
    await admin.agent
      .post('/api/v1/admin/event/transition')
      .set('X-CSRF-Token', admin.csrf)
      .send({ targetStatus: 'ROUND_LOCKED', roundNumber: 1, expectedVersion: evNow.body.event.version });
    const evLocked = await admin.agent.get('/api/v1/event/state');
    await admin.agent
      .post('/api/v1/admin/event/transition')
      .set('X-CSRF-Token', admin.csrf)
      .send({ targetStatus: 'EVALUATION', roundNumber: 1, expectedVersion: evLocked.body.event.version });

    // Judge Console (Scenario 31-38): blind during blindJudging=true, FIRST FINISHER badge visible, AI flag advisory visible
    const judge1 = await loginAs('r1_judge1', 'JudgeOneSecret#2026!');
    const jEntries = await judge1.agent.get('/api/v1/round1/judge/entries');
    expect(jEntries.status).toBe(200);
    expect(jEntries.body.totalLockedCount).toBe(12);
    expect(jEntries.body.entries[0].is_first_finisher).toBe(true);
    expect(jEntries.body.entries[0].team_name).toBeUndefined(); // Blind judging respected!
    expect(jEntries.body.entries[0].ai_flag_status).toBe('EXCEPTIONAL');
    expect(jEntries.body.entries[0].bonus_total).toBe(0); // Zero auto bonus points!

    // Zero API key leaks anywhere in Judge or Admin payloads! (Scenario 38, 47)
    const serializedJudge = JSON.stringify(jEntries.body);
    expect(serializedJudge).not.toContain('AIzaSy');
    const admSubs = await admin.agent.get('/api/v1/admin/round1/submissions');
    expect(JSON.stringify(admSubs.body)).not.toContain('AIzaSy');

    // Score First Finisher (#1) & Second (#2) with IDENTICAL 88/100 rubric score to trigger tie-breaker visibility!
    const e1 = jEntries.body.entries[0];
    const e2 = jEntries.body.entries[1];
    for (const entry of [e1, e2]) {
      const sRes = await judge1.agent
        .post('/api/v1/round1/judge/scores')
        .set('X-CSRF-Token', judge1.csrf)
        .send({
          submissionId: entry.submission_id,
          scoreSubject: 22,
          scoreComposition: 18,
          scoreSpatial: 18,
          scoreColorLighting: 13,
          scoreBackground: 9,
          scoreFineDetails: 8,
          judgeNotes: 'Strong alignment across both finalists',
          lockScore: true,
        });
      expect(sRes.status).toBe(200);
    }

    const jEntriesAfterScore = await judge1.agent.get('/api/v1/round1/judge/entries');
    expect(jEntriesAfterScore.body.entries[0].is_score_tied).toBe(true);
    expect(jEntriesAfterScore.body.entries[1].is_score_tied).toBe(true);

    // Judge awards audited bonus point (+5) to First Finisher using tie-breaker resolution (Scenario 35, 37)
    const badBonus = await judge1.agent
      .post('/api/v1/round1/judge/bonus')
      .set('X-CSRF-Token', judge1.csrf)
      .send({
        submissionId: e1.submission_id,
        points: 5,
        reasonCode: 'TIE_BREAKER_RESOLUTION',
        justification: 'Earliest verified finisher with exceptional rim lighting depth',
        confirmAward: false,
      });
    expect(badBonus.status).toBe(422); // Must confirm!

    const goodBonus = await judge1.agent
      .post('/api/v1/round1/judge/bonus')
      .set('X-CSRF-Token', judge1.csrf)
      .send({
        submissionId: e1.submission_id,
        points: 5,
        reasonCode: 'TIE_BREAKER_RESOLUTION',
        justification: 'Earliest verified finisher with exceptional rim lighting depth',
        confirmAward: true,
      });
    expect(goodBonus.status).toBe(201);

    // Disable Blind Judging mode via Admin -> Judge now sees participant_name & team_name cleanly (Part 7A)
    await admin.agent
      .patch('/api/v1/admin/rounds/1/config')
      .set('X-CSRF-Token', admin.csrf)
      .send({ blindJudging: false });

    const jAfterBonus = await judge1.agent.get('/api/v1/round1/judge/entries');
    expect(jAfterBonus.body.entries[0].team_name).toBe('Squad SQ-02');
    expect(jAfterBonus.body.entries[0].participant_name).toBe('Captain SQ-02');
    expect(jAfterBonus.body.entries[0].effective_total_score).toBe(93);
    expect(jAfterBonus.body.entries[0].bonus_total).toBe(5);
    expect(jAfterBonus.body.entries[0].bonus_awards.length).toBe(1);
    expect(jAfterBonus.body.entries[0].is_score_tied).toBe(false);

    // Scenario 30: Audited Admin Resubmission Override unlocks SQ-01 back to IN_PROGRESS and logs audit record
    const unlock = await admin.agent
      .post(`/api/v1/admin/round1/submissions/${e2.submission_id}/allow-resubmit`)
      .set('X-CSRF-Token', admin.csrf)
      .send({ reason: 'Approved technical retry due to accidental crop check' });
    expect(unlock.status).toBe(200);

    const sq1UnlockedWs = await sqSessions[0].agent.get('/api/v1/round1/workspace');
    expect(sq1UnlockedWs.body.session.workflowStatus).toBe('IN_PROGRESS');
    expect(sq1UnlockedWs.body.session.resubmissionCount).toBe(1);
    expect(sq1UnlockedWs.body.finalSubmission).toBeNull();
  });

  it('Scenarios 48+: 6-slot 5-min reference rotation, /display auto-advance, unsubmitted auto-save & 6-slot Judge averaging', async () => {
    vi.restoreAllMocks();
    mockGeminiRouting();

    const sa = await loginAs('r1_super', 'SuperSecret#2026!');
    const admin = await loginAs('r1_admin', 'AdminSecret#2026!');
    const judge2 = await loginAs('r1_judge2', 'JudgeTwoSecret#2026!');
    const sq3 = await loginAs('r1sq03', 'TeamSecret#2026!');
    const sq4 = await loginAs('r1sq04', 'TeamSecret#2026!');

    // Reset Round 1 into a fresh 6-slot schedule (10s per slot = 60s accelerated for test determinism)
    await pg.query(`SET LOCAL app.allow_admin_purge = 'on'`).catch(() => {});
    await pg.transaction(async (tx) => {
      await tx.query(`SET LOCAL app.allow_admin_purge = 'on'`);
      await tx.query(`DELETE FROM r1_ai_jobs`);
      await tx.query(`DELETE FROM r1_judge_scores`);
      await tx.query(`DELETE FROM r1_bonus_point_awards`);
      await tx.query(`DELETE FROM r1_slot_submissions`);
      await tx.query(`DELETE FROM r1_submissions`);
      await tx.query(`DELETE FROM r1_generations`);
      await tx.query(`DELETE FROM r1_generation_sessions`);
    });

    await admin.agent
      .patch('/api/v1/admin/rounds/1/config')
      .set('X-CSRF-Token', admin.csrf)
      .send({ slotCount: 6, slotDurationSeconds: 10, maxGenerationsPerSlot: 3, maxGenerations: 18, blindJudging: true });

    // Create 6 distinct curated reference scenes for Slots 1..6 via Admin CMS
    const slotListBefore = await admin.agent.get('/api/v1/admin/round1/slots');
    expect(slotListBefore.status).toBe(200);
    expect(slotListBefore.body.slots).toHaveLength(6);

    for (let sNum = 1; sNum <= 6; sNum++) {
      const curRes = await admin.agent
        .post(`/api/v1/admin/round1/slots/${sNum}/use-curated`)
        .set('X-CSRF-Token', admin.csrf)
        .send({ sceneId: sNum % 2 === 1 ? 'lab' : 'rooftop' });
      expect(curRes.status).toBe(200);
    }

    await sa.agent.post('/api/v1/super-admin/emergency-state').set('X-CSRF-Token', sa.csrf).send({
      targetStatus: 'ROUND_ACTIVE', roundNumber: 1, reason: 'Start 6-slot test rotation',
    });

    // Public /display snapshot exposes ONLY active Slot #1 reference image (Team private proxy still blocks refs!)
    const snapSlot1 = await request(app).get('/api/v1/event/state');
    expect(snapSlot1.status).toBe(200);
    expect(snapSlot1.body.round1Schedule.slotCount).toBe(6);
    expect(snapSlot1.body.round1Schedule.activeSlotNumber).toBe(1);
    const slot1RefId = snapSlot1.body.round1Schedule.activeReferenceAssetId;
    expect(slot1RefId).toBeTruthy();

    const blockedPrivateRef = await sq3.agent.get(`/api/v1/media/private/${slot1RefId}`);
    expect(blockedPrivateRef.status).toBe(403);

    // SQ-03 generates 2 images in Slot #1 and does NOT click Submit Slot
    for (let k = 1; k <= 2; k++) {
      const g = await sq3.agent
        .post('/api/v1/round1/generations')
        .set('X-CSRF-Token', sq3.csrf)
        .set('Idempotency-Key', `slot1-sq3-${k}`)
        .send({ promptText: `Slot 1 draft number ${k} matching Stark Workshop lighting` });
      expect(g.status).toBe(201);
      expect(g.body.generation.slot_number).toBe(1);
    }

    // SQ-03 attempts 3rd image on Slot 1 OK, then 4th on Slot 1 hits per-slot cap of 3!
    const g3 = await sq3.agent
      .post('/api/v1/round1/generations')
      .set('X-CSRF-Token', sq3.csrf)
      .set('Idempotency-Key', 'slot1-sq3-3')
      .send({ promptText: 'Slot 1 draft number 3 final lighting adjustment' });
    expect(g3.status).toBe(201);

    const g4Over = await sq3.agent
      .post('/api/v1/round1/generations')
      .set('X-CSRF-Token', sq3.csrf)
      .set('Idempotency-Key', 'slot1-sq3-4')
      .send({ promptText: 'Slot 1 over cap attempt number 4 should fail cleanly' });
    expect([409, 429]).toContain(g4Over.status);

    // SQ-04 explicitly submits Slot 1 manually
    const gSq4 = await sq4.agent
      .post('/api/v1/round1/generations')
      .set('X-CSRF-Token', sq4.csrf)
      .set('Idempotency-Key', 'slot1-sq4-1')
      .send({ promptText: 'SQ-04 explicit Slot 1 workshop render with warm rim shadows' });
    expect(gSq4.status).toBe(201);
    const subSq4Slot1 = await sq4.agent
      .post('/api/v1/round1/slots/1/submit')
      .set('X-CSRF-Token', sq4.csrf)
      .send({ generationId: gSq4.body.generation.id });
    expect([200, 201]).toContain(subSq4Slot1.status);
    expect(subSq4Slot1.body.slotSubmission.auto_saved).toBe(false);

    // Simulate 11 seconds elapsed so Slot #2 opens automatically and Slot #1 closes!
    await pg.query(
      `UPDATE rounds SET opens_at = opens_at - INTERVAL '11 seconds', closes_at = closes_at - INTERVAL '11 seconds' WHERE id = 1`
    );
    const { invalidateSnapshotCache } = await import('../../backend/src/services/shared/stateMachineService');
    invalidateSnapshotCache();

    const snapSlot2 = await request(app).get('/api/v1/event/state');
    expect(snapSlot2.body.round1Schedule.activeSlotNumber).toBe(2);
    expect(snapSlot2.body.round1Schedule.activeReferenceAssetId).not.toBe(slot1RefId);

    // Loading SQ-03 workspace reconciles expired Slot #1 and AUTO_SAVES latest SUCCEEDED image (gen #3)!
    const sq3WsSlot2 = await sq3.agent.get('/api/v1/round1/workspace');
    expect(sq3WsSlot2.status).toBe(200);
    expect(sq3WsSlot2.body.schedule.activeSlotNumber).toBe(2);
    const sq3Slot1Sub = sq3WsSlot2.body.slotSubmissions.find((s: any) => s.slot_number === 1);
    expect(sq3Slot1Sub).toBeTruthy();
    expect(sq3Slot1Sub.auto_saved).toBe(true);
    expect(sq3Slot1Sub.status).toBe('AUTO_SAVED');
    expect(sq3Slot1Sub.selected_generation_id).toBe(g3.body.generation.id);

    // Generating explicitly against locked Slot #1 rejects 409 R1_SLOT_LOCKED
    const lateSlot1 = await sq3.agent
      .post('/api/v1/round1/generations')
      .set('X-CSRF-Token', sq3.csrf)
      .set('Idempotency-Key', 'late-slot1-attempt')
      .send({ promptText: 'Late generation targeting closed Slot 1 must reject', slotNumber: 1 });
    expect(lateSlot1.status).toBe(409);
    expect(lateSlot1.body.error).toBe('R1_SLOT_LOCKED');

    // Generate inside active Slot #2 cleanly
    const gSq3Slot2 = await sq3.agent
      .post('/api/v1/round1/generations')
      .set('X-CSRF-Token', sq3.csrf)
      .set('Idempotency-Key', 'slot2-sq3-1')
      .send({ promptText: 'SQ-03 rooftop sentinel night scene with atmospheric beacon light' });
    expect(gSq3Slot2.status).toBe(201);
    expect(gSq3Slot2.body.generation.slot_number).toBe(2);

    // Fast-forward round to EVALUATION and verify Judge 6-slot per-slot scoring averages cleanly across 6 slots!
    const evNow = await admin.agent.get('/api/v1/event/state');
    await admin.agent
      .post('/api/v1/admin/event/transition')
      .set('X-CSRF-Token', admin.csrf)
      .send({ targetStatus: 'ROUND_LOCKED', roundNumber: 1, expectedVersion: evNow.body.event.version });
    const evLocked = await admin.agent.get('/api/v1/event/state');
    await admin.agent
      .post('/api/v1/admin/event/transition')
      .set('X-CSRF-Token', admin.csrf)
      .send({ targetStatus: 'EVALUATION', roundNumber: 1, expectedVersion: evLocked.body.event.version });

    const judgeEntries = await judge2.agent.get('/api/v1/round1/judge/entries');
    expect(judgeEntries.status).toBe(200);
    const sq3JudgeEntry = judgeEntries.body.entries.find((e: any) =>
      Array.isArray(e.slots) && e.slots.some((s: any) => s.slot_number === 1 && s.auto_saved === true)
    );
    expect(sq3JudgeEntry).toBeTruthy();

    // Judge scores all 6 slots (60 each -> total average across 6 slots = 60.00)
    for (let slotNum = 1; slotNum <= 6; slotNum++) {
      const slotScoreRes = await judge2.agent
        .post('/api/v1/round1/judge/scores')
        .set('X-CSRF-Token', judge2.csrf)
        .send({
          submissionId: sq3JudgeEntry.submission_id,
          slotNumber: slotNum,
          scoreSubject: 15,
          scoreComposition: 12,
          scoreSpatial: 12,
          scoreColorLighting: 9,
          scoreBackground: 6,
          scoreFineDetails: 6,
          judgeNotes: `Slot ${slotNum} evaluation`,
          lockScore: true,
        });
      expect(slotScoreRes.status).toBe(200);
      expect(Number(slotScoreRes.body.score.total_score)).toBe(60);
    }

    const after6Slots = await judge2.agent.get('/api/v1/round1/judge/entries');
    const updatedEntry = after6Slots.body.entries.find((e: any) => e.submission_id === sq3JudgeEntry.submission_id);
    expect(Number(updatedEntry.scored_slots_count)).toBe(6);
    expect(Number(updatedEntry.average_rubric_score)).toBe(60);
  });
});
