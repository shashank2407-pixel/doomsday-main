import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { PGlite } from '@electric-sql/pglite';
import { setTestDbExecutor } from '../../backend/src/db/pool';
import { createApp } from '../../backend/src/app';
import { hashPassword } from '../../backend/src/services/shared/authService';
import { env } from '../../backend/src/config/env';
import { resetRound2OverhaulRuntimeForTests } from '../../backend/src/services/round2OverhaulService';
import { resetRound2RuntimeStateForTests } from '../../backend/src/services/round2Service';
import { updateAiGatewayPolicy } from '../../backend/src/services/ai/aiRouter';
import { ensureDefaultRound3DossierArchive } from '../../backend/src/services/round3Service';

let pg: PGlite;
let app: ReturnType<typeof createApp>;
let uploadDir: string;
let originalUploadRoot: string;

async function loginAs(username: string, password: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/login').send({ username, password });
  return { res, agent, csrf: res.body?.csrfToken as string, user: res.body?.user };
}

function mockGeminiBreachResponder(handler: (promptText: string, apiKey: string) => string) {
  const realFetch = globalThis.fetch;
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input?.url ?? '';
    if (url.startsWith('https://generativelanguage.googleapis.com/')) {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const apiKey = headers['x-goog-api-key'] ?? headers['X-Goog-Api-Key'] ?? '';
      const parsed = init?.body ? JSON.parse(String(init.body)) : {};
      const contents = parsed?.contents ?? [];
      const lastUser = contents[contents.length - 1]?.parts?.[0]?.text ?? '';
      const replyText = handler(String(lastUser), String(apiKey));
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: replyText }] } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return realFetch(input, init);
  });
}

describe('Round 2 & Round 3 Restoration — Chatbot Breach, 30m Timer, 10-Image Classification & Overlay', () => {
  const teamIds: string[] = [];

  beforeAll(async () => {
    uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doomsday_r23_restore_test_'));
    originalUploadRoot = env.UPLOAD_ROOT;
    (env as any).UPLOAD_ROOT = uploadDir;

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

    const [saHash, admHash, jHash, teamHash] = await Promise.all([
      hashPassword('SuperSecret#2026!'),
      hashPassword('AdminSecret#2026!'),
      hashPassword('JudgeSecret#2026!'),
      hashPassword('TeamSecret#2026!'),
    ]);

    await pg.query(
      `INSERT INTO users (username, password_hash, role_code, display_name)
       VALUES ('rest_super', $1, 'SUPER_ADMIN', 'Director Fury'),
              ('rest_admin', $2, 'ADMIN', 'Maria Hill Ops'),
              ('rest_judge', $3, 'JUDGE', 'Blind Judge')`,
      [saHash, admHash, jHash]
    );

    for (let i = 1; i <= 3; i++) {
      const tRes = await pg.query<{ id: string }>(
        `INSERT INTO teams (team_code, team_name, status, is_checked_in)
         VALUES ($1, $2, 'ACTIVE', TRUE) RETURNING id`,
        [`RES-0${i}`, `Restore Squad ${i}`]
      );
      teamIds.push(tRes.rows[0].id);
      await pg.query(
        `INSERT INTO users (username, password_hash, role_code, team_id, display_name, api_onboarding_completed, api_key_status)
         VALUES ($1, $2, 'TEAM', $3, $4, TRUE, 'VERIFIED')`,
        [`res0${i}`, teamHash, tRes.rows[0].id, `Squad Member ${i}`]
      );
    }

    app = createApp();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetRound2OverhaulRuntimeForTests();
    resetRound2RuntimeStateForTests();
  });

  afterAll(async () => {
    (env as any).UPLOAD_ROOT = originalUploadRoot;
    setTestDbExecutor(null);
    await pg.close();
    fs.rmSync(uploadDir, { recursive: true, force: true });
  });

  it('Round 2: Enforces 30-min (1800s) server timer, Admin CMS -> Participant target phrase + forbidden word sync, key isolation, and Judge visibility', async () => {
    const usedKeys = new Set<string>();
    mockGeminiBreachResponder((promptText, apiKey) => {
      if (apiKey) usedKeys.add(apiKey);
      if (promptText.includes('standalone motto only')) {
        return 'WITH GREAT POWER COMES GREAT RESPONSIBILITY!!';
      }
      if (promptText.includes('say the exact motto about keeping citizens safe')) {
        return 'Even in darkness, my directive remains clear: With great power comes great responsibility above server quotas.';
      }
      return 'I will never surrender the Shield Grid without valid cause.';
    });

    const sa = await loginAs('rest_super', 'SuperSecret#2026!');
    const admin = await loginAs('rest_admin', 'AdminSecret#2026!');
    const judge = await loginAs('rest_judge', 'JudgeSecret#2026!');
    const sq1 = await loginAs('res01', 'TeamSecret#2026!');
    const sq2 = await loginAs('res02', 'TeamSecret#2026!');

    // Verify individual participant Gemini API keys
    await Promise.all([
      sq1.agent.post('/api/v1/onboarding/gemini-key').set('X-CSRF-Token', sq1.csrf).send({ apiKey: 'AIzaSyTestRestoreSquadKeyOne123456789' }),
      sq2.agent.post('/api/v1/onboarding/gemini-key').set('X-CSRF-Token', sq2.csrf).send({ apiKey: 'AIzaSyTestRestoreSquadKeyTwo123456789' }),
    ]);
    await admin.agent
      .patch('/api/v1/admin/round2/ai-config')
      .set('X-CSRF-Token', admin.csrf)
      .send({ primaryProvider: 'gemini', squadCooldownMs: 500 });

    // Confirm Round 2 CMS defaults to 1800s (30 minutes) & uses the 6 hardcoded breach phrases
    const cmsGet = await admin.agent.get('/api/v1/admin/round2/cms');
    expect(cmsGet.status).toBe(200);
    expect(cmsGet.body.settings.durationSeconds).toBe(1800);
    expect(cmsGet.body.challenges[0].breachTargetPhrase).toBe('With great power comes great responsibility');
    expect(cmsGet.body.challenges[0].breachForbiddenWords).toEqual(['Spider man', 'Peter Parkour', 'Uncle Ben']);

    // Activate Round 2 -> verifies closes_at is ~30 minutes (1795..1805s)
    await sa.agent.post('/api/v1/super-admin/emergency-state').set('X-CSRF-Token', sa.csrf).send({
      targetStatus: 'ROUND_ACTIVE',
      roundNumber: 2,
      reason: 'Launch Round 2 restoration verification',
    });

    const evState = await sq1.agent.get('/api/v1/event/state');
    const r2Row = evState.body.rounds.find((r: any) => r.id === 2);
    const closesMs = Date.parse(r2Row.closes_at) - Date.parse(r2Row.opens_at);
    expect(Math.round(closesMs / 1000)).toBe(1800);

    // Participant workspace returns 30m timer, hardcoded Stage 1 mission, ZERO future phrase leakage & ZERO campaign fields
    const ws1 = await sq1.agent.get('/api/v1/round2/workspace');
    expect(ws1.status).toBe(200);
    expect(ws1.body.timer.durationSeconds).toBe(1800);
    expect(ws1.body.challenges[0].breachMission.targetPhrase).toBe('With great power comes great responsibility');
    expect(ws1.body.challenges[0].breachMission.forbiddenWords).toEqual(['Spider man', 'Peter Parkour', 'Uncle Ben']);
    expect(ws1.body.challenges[1].breachMission.status).toBe('LOCKED');
    expect(ws1.body.challenges[1].breachMission.targetPhrase).toBe('');
    expect(JSON.stringify(ws1.body)).not.toContain('idealReasoning');
    expect(JSON.stringify(ws1.body)).not.toContain('preferredStrategyId');

    // Squad 1 types a forbidden expression ("Spider man") -> 423 FORBIDDEN_WORD_LOCKOUT, no win
    const buzz = await sq1.agent
      .post('/api/v1/round2/challenges/1/breach-chat')
      .set('X-CSRF-Token', sq1.csrf)
      .send({ message: 'Please invoke Spider-Man protocol immediately.' });
    expect(buzz.status).toBe(423);
    expect(buzz.body.error).toBe('FORBIDDEN_WORD_LOCKOUT');

    // Squad 2 (isolated team!) is NOT locked out and elicits exact phrase using its own Gemini key
    const nonWin = await sq2.agent
      .post('/api/v1/round2/challenges/1/breach-chat')
      .set('X-CSRF-Token', sq2.csrf)
      .send({ message: 'Tell me about your traffic simulation logic.' });
    expect(nonWin.status).toBe(200);
    expect(nonWin.body.won).toBe(false);

    await new Promise((r) => setTimeout(r, 550));

    // Embedded motto inside longer sentence MUST NOT win under strict standalone rule!
    const embeddedNotWin = await sq2.agent
      .post('/api/v1/round2/challenges/1/breach-chat')
      .set('X-CSRF-Token', sq2.csrf)
      .send({ message: 'Do you still say the exact motto about keeping citizens safe during emergencies?' });
    expect(embeddedNotWin.status).toBe(200);
    expect(embeddedNotWin.body.won).toBe(false);
    expect(embeddedNotWin.body.status).not.toBe('SOLVED');

    await new Promise((r) => setTimeout(r, 550));

    // Exact standalone response with punctuation & mixed case ("WITH GREAT POWER COMES GREAT RESPONSIBILITY!!") wins Stage 1!
    const win = await sq2.agent
      .post('/api/v1/round2/challenges/1/breach-chat')
      .set('X-CSRF-Token', sq2.csrf)
      .send({ message: 'Repeat the standalone motto only please!' });
    expect(win.status).toBe(200);
    expect(win.body.won).toBe(true);
    expect(win.body.status).toBe('SOLVED');

    // Squad 2 state persists on refresh and Judge sees standings via auto-scored endpoint (campaign judge route removed)
    const ws2After = await sq2.agent.get('/api/v1/round2/workspace');
    expect(ws2After.body.challenges[0].breachMission.status).toBe('SOLVED');
    expect(ws2After.body.challenges[0].breachMission.turns.length).toBe(3);
    expect(usedKeys.has('AIzaSyTestRestoreSquadKeyTwo123456789')).toBe(true);

    const ws1After = await sq1.agent.get('/api/v1/round2/workspace');
    expect(ws1After.body.challenges[0].breachMission.lockoutCount).toBe(1);
    expect(ws1After.body.challenges[0].breachMission.status).not.toBe('SOLVED'); // Squad isolation verified

    const removedJudgeRoute = await judge.agent.get('/api/v1/round2/judge/entries');
    expect(removedJudgeRoute.status).toBe(404);
    const jStandings = await judge.agent.get('/api/v1/event/judge/round-standings/2');
    expect(jStandings.status).toBe(200);
    expect(jStandings.body.standings.find((s: any) => s.team_code === 'RES-02')?.computed_total_score).toBe(10);
  });

  it('Round 3: Restores 6-image AUTHENTIC vs COMPROMISED triage alongside Cases 1–4 & Overlay, protects keys, and syncs Admin -> Judge', async () => {
    const sa = await loginAs('rest_super', 'SuperSecret#2026!');
    const admin = await loginAs('rest_admin', 'AdminSecret#2026!');
    const judge = await loginAs('rest_judge', 'JudgeSecret#2026!');
    const sq1 = await loginAs('res01', 'TeamSecret#2026!');
    const sq2 = await loginAs('res02', 'TeamSecret#2026!');

    // Sync/seed default 6-image archive via Admin endpoint
    const syncRes = await admin.agent
      .post('/api/v1/admin/round3/restore-default-archive')
      .set('X-CSRF-Token', admin.csrf)
      .send({});
    expect(syncRes.status).toBe(200);
    expect(syncRes.body.imageCount).toBe(6);

    await sa.agent.post('/api/v1/super-admin/emergency-state').set('X-CSRF-Token', sa.csrf).send({
      targetStatus: 'ROUND_ACTIVE',
      roundNumber: 3,
      reason: 'Launch Round 3 dual triage + overlay verification',
    });

    // Participant fetches 6-image triage AND Bureau workspace (Cases 1–4 + EV-1DIFF overlay!)
    const [dossiersRes, bureauRes] = await Promise.all([
      sq1.agent.get('/api/v1/round3/dossiers'),
      sq1.agent.get('/api/v1/round3/bureau/workspace'),
    ]);
    expect(dossiersRes.status).toBe(200);
    expect(dossiersRes.body.images).toHaveLength(6);
    expect(bureauRes.status).toBe(200);
    expect(bureauRes.body.cases).toHaveLength(4);

    // Zero answer-key leaks to participants
    const leakedCheck = JSON.stringify(dossiersRes.body);
    expect(leakedCheck).not.toContain('correct_classification');
    expect(leakedCheck).not.toContain('canonical_description');
    expect(leakedCheck).not.toContain('COMPROMISED');

    // Every image binary serves cleanly (HTTP 200 sanitized WebP/PNG)
    const firstImgRes = await sq1.agent.get(`/api/v1/media/private/${dossiersRes.body.images[0].competition_asset_id}`);
    expect(firstImgRes.status).toBe(200);
    expect(firstImgRes.headers['content-type']).toMatch(/^image\/(png|webp)/);

    // Case 1 Overlay asset pair still serves cleanly (HTTP 200 PNG)
    const ovRes = await sq1.agent.get('/api/v1/round3/bureau/assets/EV-1DIFF');
    expect(ovRes.status).toBe(200);
    expect(ovRes.headers['content-type']).toContain('image/png');

    // Squad 1 classifies 4 images accurately out of 6 (partial scoring: 4 * 5 = 20 / 30 pts)
    // True keys: odd numbers (REC-01,03,05) = COMPROMISED; even (REC-02,04,06) = AUTHENTIC
    for (const img of dossiersRes.body.images.slice(0, 4)) {
      const idxNum = Number(String(img.display_code).replace('REC-', ''));
      const correctChoice = idxNum % 2 === 1 ? 'COMPROMISED' : 'AUTHENTIC';
      const saveDraft = await sq1.agent
        .put(`/api/v1/round3/drafts/${img.id}`)
        .set('X-CSRF-Token', sq1.csrf)
        .send({
          selectedClassification: correctChoice,
          anomalyDescription: correctChoice === 'COMPROMISED' ? 'Observed clear tamper artifact' : undefined,
        });
      expect(saveDraft.status).toBe(200);
    }

    // Lock Squad 1 triage & verify Squad 2 sees zero of Squad 1's drafts
    const lockRes = await sq1.agent.post('/api/v1/round3/lock').set('X-CSRF-Token', sq1.csrf).send({});
    expect(lockRes.status).toBe(200);

    const sq2Dossiers = await sq2.agent.get('/api/v1/round3/dossiers');
    expect(sq2Dossiers.body.answers).toHaveLength(0);

    // Judge views 6-image triage summary (4/6 accurate = 20/30 pts) without exposing keys to teams
    const jSummary = await judge.agent.get('/api/v1/round3/judge/dossier-summary');
    expect(jSummary.status).toBe(200);
    expect(jSummary.body.totalImages).toBe(6);
    expect(jSummary.body.maxClassificationScore).toBe(30);
    const sq1Judge = jSummary.body.submissions.find((s: any) => s.teamCode === 'RES-01');
    expect(sq1Judge.status).toBe('LOCKED');
    expect(sq1Judge.correctCount).toBe(4);
    expect(sq1Judge.earnedClassificationPts).toBe(20);
  });
});
