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

    for (const mig of [
      '001_complete_schema.sql',
      '002_seed_defaults.sql',
      '003_round5_strategy.sql',
      '005_admin_purge_guard.sql',
      '006_gemini_onboarding.sql',
      '007_round1_overhaul.sql',
    ]) {
      const sql = fs.readFileSync(path.resolve(__dirname, '../../database/migrations', mig), 'utf8');
      await pg.exec(sql);
    }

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
});
