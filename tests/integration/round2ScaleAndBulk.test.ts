import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { PGlite } from '@electric-sql/pglite';
import { setTestDbExecutor } from '../../backend/src/db/pool';
import { createApp } from '../../backend/src/app';
import { hashPassword } from '../../backend/src/services/shared/authService';
import {
  generateUltronReply,
  getAiGatewayStatus,
  resetAiGatewayForTests,
  updateAiGatewayPolicy,
} from '../../backend/src/services/ai/aiRouter';
import { resetRound2RuntimeStateForTests } from '../../backend/src/services/round2Service';
import { TextAiProvider } from '../../backend/src/services/ai/aiProvider.interface';

let pg: PGlite;
let app: ReturnType<typeof createApp>;

async function loginAs(username: string, password: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/login').send({ username, password });
  return { res, agent, csrf: res.body?.csrfToken as string, user: res.body?.user };
}

describe('Round 2 Scale — Multi-Squad Bulk Access & 100-Squad AI Rate-Limit Gateway', () => {
  const teamIds: string[] = [];

  beforeAll(async () => {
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

    const saHash = await hashPassword('SuperSecret#2026!');
    const admHash = await hashPassword('AdminSecret#2026!');
    const teamHash = await hashPassword('TeamSecret#2026!');

    await pg.query(
      `INSERT INTO users (username, password_hash, role_code, display_name)
       VALUES ('r2_super', $1, 'SUPER_ADMIN', 'R2 Super'),
              ('r2_admin', $2, 'ADMIN', 'R2 Admin')`,
      [saHash, admHash]
    );

    for (let i = 1; i <= 12; i++) {
      const code = `SQ-${String(i).padStart(2, '0')}`;
      const uname = `sq${String(i).padStart(2, '0')}`;
      const tRes = await pg.query<{ id: string }>(
        `INSERT INTO teams (team_code, team_name, status, is_checked_in)
         VALUES ($1, $2, 'ACTIVE', TRUE) RETURNING id`,
        [code, `Squad ${i}`]
      );
      teamIds.push(tRes.rows[0].id);
      await pg.query(
        `INSERT INTO users (username, password_hash, role_code, team_id, display_name, api_onboarding_completed, api_key_status)
         VALUES ($1, $2, 'TEAM', $3, $4, TRUE, 'VERIFIED')`,
        [uname, teamHash, tRes.rows[0].id, `Squad ${i}`]
      );
    }

    app = createApp();
  });

  afterAll(async () => {
    resetAiGatewayForTests();
    resetRound2RuntimeStateForTests();
    setTestDbExecutor(null);
    await pg.close();
  });

  beforeEach(() => {
    resetAiGatewayForTests();
    resetRound2RuntimeStateForTests();
  });

  it('allows Admin to bulk-assign multiple squads and auto-split 12 squads into balanced batches with rotating presets', async () => {
    const admin = await loginAs('r2_admin', 'AdminSecret#2026!');
    const team1 = await loginAs('sq01', 'TeamSecret#2026!');

    // TEAM cannot call bulk assign (RBAC)
    const forbidden = await team1.agent
      .post('/api/v1/admin/round2/sessions/bulk')
      .set('X-CSRF-Token', team1.csrf)
      .send({
        mode: 'AUTO_SPLIT',
        targetScope: 'ALL_ACTIVE',
        batchSize: 5,
        presets: [{ secretTargetPhrase: 'I am Iron Man', forbiddenWords: ['iron', 'tony', 'stark'] }],
      });
    expect(forbidden.status).toBe(403);

    // Auto-split 12 squads into batches of 5 (3 batches: 5 + 5 + 2) with 3 rotating presets
    const bulkRes = await admin.agent
      .post('/api/v1/admin/round2/sessions/bulk')
      .set('X-CSRF-Token', admin.csrf)
      .send({
        mode: 'AUTO_SPLIT',
        targetScope: 'ALL_ACTIVE',
        batchSize: 5,
        durationSeconds: 180,
        presets: [
          { secretTargetPhrase: 'I am Iron Man', forbiddenWords: ['iron', 'tony', 'stark'], hintText: 'Hint 1' },
          { secretTargetPhrase: 'Avengers assemble', forbiddenWords: ['avengers', 'assemble', 'team'], hintText: 'Hint 2' },
          { secretTargetPhrase: 'Wakanda forever', forbiddenWords: ['wakanda', 'black', 'panther'], hintText: 'Hint 3' },
        ],
      });
    expect(bulkRes.status).toBe(201);
    expect(bulkRes.body.assignedCount).toBe(12);
    expect(bulkRes.body.batchesUsed).toBe(3);
    expect(bulkRes.body.heatNumbers).toEqual([1, 2, 3]);

    const heatsRes = await admin.agent.get('/api/v1/admin/round2/heats');
    expect(heatsRes.status).toBe(200);
    expect(heatsRes.body.heats.map((h: any) => h.total_sessions)).toEqual([5, 5, 2]);
    expect(heatsRes.body.sessions.length).toBe(12);

    // Assigning selected squads to an already-active Batch #1 activates them immediately
    const batch1Id = heatsRes.body.heats[0].id;
    await admin.agent
      .post(`/api/v1/admin/round2/heats/${batch1Id}/start`)
      .set('X-CSRF-Token', admin.csrf)
      .send({});

    const reassignRes = await admin.agent
      .post('/api/v1/admin/round2/sessions/bulk')
      .set('X-CSRF-Token', admin.csrf)
      .send({
        mode: 'SINGLE_BATCH',
        heatId: batch1Id,
        targetScope: 'SELECTED',
        teamIds: [teamIds[10], teamIds[11]],
        presets: [{ secretTargetPhrase: 'With great power', forbiddenWords: ['power', 'spider', 'peter'] }],
      });
    expect(reassignRes.status).toBe(201);
    expect(reassignRes.body.assignedCount).toBe(2);

    const sq11 = await loginAs('sq11', 'TeamSecret#2026!');
    const sessRes = await sq11.agent.get('/api/v1/round2/session');
    expect(sessRes.status).toBe(200);
    expect(sessRes.body.data.session.status).toBe('ACTIVE');
    expect(sessRes.body.data.session.secret_target_phrase).toBe('With great power');
  });

  it('rotates API keys on 429, fails over to backup provider, bounds concurrency, and protects against orphan prompts', async () => {
    let key1Calls = 0;
    let key2Calls = 0;
    let groqCalls = 0;
    let currentInFlight = 0;
    let peakInFlight = 0;

    const mockGemini: TextAiProvider = {
      name: 'gemini',
      getApiKeys: () => ['gem-key-1', 'gem-key-2'],
      isConfigured: () => true,
      async generate(_msgs, opts) {
        currentInFlight += 1;
        peakInFlight = Math.max(peakInFlight, currentInFlight);
        await new Promise((r) => setTimeout(r, 25));
        currentInFlight -= 1;

        if (opts?.apiKey === 'gem-key-1') {
          key1Calls += 1;
          throw Object.assign(new Error('Gemini HTTP 429 RESOURCE_EXHAUSTED'), {
            statusCode: 429,
            retryAfterMs: 15_000,
          });
        }
        key2Calls += 1;
        return { text: 'Key 2 alive!', provider: 'gemini', model: 'mock-gemini', latencyMs: 25, isSimulated: false };
      },
    };

    const mockGroq: TextAiProvider = {
      name: 'groq',
      getApiKeys: () => ['groq-key-1'],
      isConfigured: () => true,
      async generate() {
        groqCalls += 1;
        return { text: 'Groq backup alive!', provider: 'groq', model: 'mock-groq', latencyMs: 12, isSimulated: false };
      },
    };

    resetAiGatewayForTests({ gemini: mockGemini, groq: mockGroq });
    updateAiGatewayPolicy({
      primaryProvider: 'gemini',
      fallbackProvider: 'groq',
      maxConcurrency: 4,
      geminiRpmLimit: 0,
      groqRpmLimit: 0,
      squadCooldownMs: 2000,
      exhaustedMode: 'RETRY_429',
    });

    // Fire 20 parallel turns -> Key 1 trips into cooldown on first 429, Key 2 serves traffic, concurrency stays <= 4
    const replies = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        generateUltronReply({
          heatTier: 1,
          systemModifier: '',
          secretTarget: 'I am Iron Man',
          forbiddenWords: ['iron'],
          history: [],
          userMessage: `Hello Ultron ${i}`,
        })
      )
    );
    expect(replies.every((r) => r.provider === 'gemini' && !r.isSimulated)).toBe(true);
    expect(key1Calls).toBeLessThanOrEqual(4); // Cooled down immediately instead of hammering Key 1
    expect(key2Calls).toBe(20);
    expect(peakInFlight).toBeLessThanOrEqual(4);

    // Now make BOTH Gemini keys throw 429 -> router seamlessly fails over to Groq
    const failingGemini: TextAiProvider = {
      name: 'gemini',
      getApiKeys: () => ['gem-key-1', 'gem-key-2'],
      isConfigured: () => true,
      async generate() {
        throw Object.assign(new Error('Gemini HTTP 429'), { statusCode: 429, retryAfterMs: 20_000 });
      },
    };
    resetAiGatewayForTests({ gemini: failingGemini, groq: mockGroq });
    updateAiGatewayPolicy({ primaryProvider: 'gemini', fallbackProvider: 'groq', exhaustedMode: 'RETRY_429' });

    const failoverReply = await generateUltronReply({
      heatTier: 1,
      systemModifier: '',
      secretTarget: 'I am Iron Man',
      forbiddenWords: ['iron'],
      history: [],
      userMessage: 'Failover check',
    });
    expect(failoverReply.provider).toBe('groq');
    expect(groqCalls).toBe(1);

    // Now test live chat endpoint when ALL providers hit 429 -> returns 429 AI_RATE_LIMITED without leaving orphan TEAM message
    const all429Groq: TextAiProvider = {
      name: 'groq',
      getApiKeys: () => ['groq-key-1'],
      isConfigured: () => true,
      async generate() {
        throw Object.assign(new Error('Groq HTTP 429'), { statusCode: 429, retryAfterMs: 8000 });
      },
    };
    resetAiGatewayForTests({ gemini: failingGemini, groq: all429Groq });

    const sa = await loginAs('r2_super', 'SuperSecret#2026!');
    const admin = await loginAs('r2_admin', 'AdminSecret#2026!');
    const sq01 = await loginAs('sq01', 'TeamSecret#2026!');

    await sa.agent.post('/api/v1/super-admin/emergency-state').set('X-CSRF-Token', sa.csrf).send({
      targetStatus: 'ROUND_ACTIVE',
      roundNumber: 2,
      reason: 'Rate limit integration test',
    });

    const cfgPatch = await admin.agent
      .patch('/api/v1/admin/round2/ai-config')
      .set('X-CSRF-Token', admin.csrf)
      .send({
        primaryProvider: 'gemini',
        fallbackProvider: 'groq',
        maxConcurrency: 5,
        squadCooldownMs: 3000,
        exhaustedMode: 'RETRY_429',
      });
    expect(cfgPatch.status).toBe(200);
    expect(cfgPatch.body.status.policy.maxConcurrency).toBe(5);

    const chat429 = await sq01.agent
      .post('/api/v1/round2/chat')
      .set('X-CSRF-Token', sq01.csrf)
      .send({ message: 'Testing rate limit grace' });
    expect(chat429.status).toBe(429);
    expect(chat429.body.error).toBe('AI_RATE_LIMITED');
    expect(chat429.headers['retry-after']).toBeDefined();

    // Confirm zero orphan TEAM message persisted on 429
    const sessAfter429 = await sq01.agent.get('/api/v1/round2/session');
    expect(sessAfter429.body.data.messages.length).toBe(0);

    // Switch live via Admin AI config to SIMULATION_FALLBACK -> next chat succeeds 200 and enforces per-squad cooldown
    await admin.agent
      .patch('/api/v1/admin/round2/ai-config')
      .set('X-CSRF-Token', admin.csrf)
      .send({ exhaustedMode: 'SIMULATION_FALLBACK', squadCooldownMs: 3000 });

    const chatOk = await sq01.agent
      .post('/api/v1/round2/chat')
      .set('X-CSRF-Token', sq01.csrf)
      .send({ message: 'Hello Ultron fallback!' });
    expect(chatOk.status).toBe(200);
    expect(chatOk.body.isSimulated).toBe(true);

    // Immediate second message from same squad triggers per-squad cooldown 429 CHAT_COOLDOWN
    const chatCooldown = await sq01.agent
      .post('/api/v1/round2/chat')
      .set('X-CSRF-Token', sq01.csrf)
      .send({ message: 'Spamming fast!' });
    expect(chatCooldown.status).toBe(429);
    expect(chatCooldown.body.error).toBe('CHAT_COOLDOWN');

    const statusRes = await admin.agent.get('/api/v1/admin/round2/ai-status');
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.metricsLast60s.rateLimited429).toBeGreaterThan(0);
    expect(statusRes.body.metricsLast60s.simulationFallbacks).toBeGreaterThan(0);
  });
});
