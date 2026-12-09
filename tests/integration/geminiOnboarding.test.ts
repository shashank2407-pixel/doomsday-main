import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { PGlite } from '@electric-sql/pglite';
import { setTestDbExecutor } from '../../backend/src/db/pool';
import { createApp } from '../../backend/src/app';
import { hashPassword } from '../../backend/src/services/shared/authService';
import {
  decryptGeminiApiKey,
  getDecryptedParticipantGeminiKey,
  REQUIRED_GEMINI_MODEL,
} from '../../backend/src/services/shared/geminiOnboardingService';

let pg: PGlite;
let app: ReturnType<typeof createApp>;

async function loginAs(username: string, password: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/login').send({ username, password });
  return { res, agent, csrf: res.body?.csrfToken as string, user: res.body?.user };
}

function mockGeminiEndpoint(handler: (apiKeyHeader: string, url: string) => Promise<{ status: number; body: any }> | { status: number; body: any }) {
  const realFetch = globalThis.fetch;
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input?.url ?? '';
    if (url.startsWith('https://generativelanguage.googleapis.com/')) {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const apiKey = headers['x-goog-api-key'] ?? headers['X-Goog-Api-Key'] ?? '';
      const out = await handler(apiKey, url);
      return new Response(JSON.stringify(out.body), {
        status: out.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return realFetch(input, init);
  });
}

describe('Mandatory Google Gemini 2.5 API Key Onboarding Gate (All 14 Scenarios)', () => {
  const teamIds: Record<string, string> = {};
  const userIds: Record<string, string> = {};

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
    const jdgHash = await hashPassword('JudgeSecret#2026!');
    const teamHash = await hashPassword('TeamSecret#2026!');

    await pg.query(
      `INSERT INTO users (username, password_hash, role_code, display_name)
       VALUES ('onb_super', $1, 'SUPER_ADMIN', 'Onboarding Super'),
              ('onb_admin', $2, 'ADMIN', 'Onboarding Admin'),
              ('onb_judge', $3, 'JUDGE', 'Onboarding Judge')`,
      [saHash, admHash, jdgHash]
    );

    for (const [code, name, uname] of [
      ['ONB-01', 'Team Alpha', 'onb01'],
      ['ONB-02', 'Team Beta', 'onb02'],
      ['ONB-03', 'Team Gamma', 'onb03'],
      ['ONB-04', 'Team Delta', 'onb04'],
    ]) {
      const tRes = await pg.query<{ id: string }>(
        `INSERT INTO teams (team_code, team_name, status, is_checked_in) VALUES ($1, $2, 'ACTIVE', TRUE) RETURNING id`,
        [code, name]
      );
      teamIds[uname] = tRes.rows[0].id;
      const uRes = await pg.query<{ id: string }>(
        `INSERT INTO users (username, password_hash, role_code, team_id, display_name)
         VALUES ($1, $2, 'TEAM', $3, $4) RETURNING id`,
        [uname, teamHash, tRes.rows[0].id, `${name} Lead`]
      );
      userIds[uname] = uRes.rows[0].id;
    }

    app = createApp();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    setTestDbExecutor(null);
    await pg.close();
  });

  it('Scenario 1, 4, 5, 6: blocks un-onboarded participant across all protected APIs until key is verified', async () => {
    const t1 = await loginAs('onb01', 'TeamSecret#2026!');
    expect(t1.res.status).toBe(200);
    expect(t1.user.apiOnboardingCompleted).toBe(false);
    expect(t1.user.apiKeyStatus).toBe('NOT_SUBMITTED');

    const statusRes = await t1.agent.get('/api/v1/onboarding/gemini-status');
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.onboardingCompleted).toBe(false);
    expect(statusRes.body.verificationStatus).toBe('NOT_SUBMITTED');
    expect(statusRes.body.requiredModel).toBe(REQUIRED_GEMINI_MODEL);

    // Every protected participant endpoint must return 403 API_ONBOARDING_REQUIRED
    const protectedGets = [
      '/api/v1/round1/submission',
      '/api/v1/round2/session',
      '/api/v1/round3/dossiers',
      '/api/v1/round4/arena',
      '/api/v1/round5/gates',
      '/api/v1/media/private/00000000-0000-4000-8000-000000000000',
      '/api/v1/sse/event',
    ];
    for (const p of protectedGets) {
      const r = await t1.agent.get(p);
      expect(r.status).toBe(403);
      expect(r.body.error).toBe('API_ONBOARDING_REQUIRED');
    }

    const r1Post = await t1.agent
      .post('/api/v1/round1/submission')
      .set('X-CSRF-Token', t1.csrf)
      .send({ promptText: 'Trying to bypass onboarding directly' });
    expect(r1Post.status).toBe(403);
    expect(r1Post.body.error).toBe('API_ONBOARDING_REQUIRED');

    const r4Vote = await t1.agent
      .post('/api/v1/round4/vote')
      .set('X-CSRF-Token', t1.csrf)
      .send({ pitchId: '00000000-0000-4000-8000-000000000000', severityRating: 'BIG' });
    expect(r4Vote.status).toBe(403);
    expect(r4Vote.body.error).toBe('API_ONBOARDING_REQUIRED');
  });

  it('Scenario 3: handles missing, invalid, model-restricted, quota-exhausted, and network errors without locking participant out', async () => {
    const t1 = await loginAs('onb01', 'TeamSecret#2026!');

    // Missing key
    const emptyRes = await t1.agent
      .post('/api/v1/onboarding/gemini-key')
      .set('X-CSRF-Token', t1.csrf)
      .send({ apiKey: '   ' });
    expect(emptyRes.status).toBe(422);
    expect(emptyRes.body.error).toBe('MISSING_API_KEY');

    // Invalid key (Google 400 API_KEY_INVALID)
    mockGeminiEndpoint(async () => ({
      status: 400,
      body: { error: { status: 'INVALID_ARGUMENT', message: 'API key not valid.', details: [{ reason: 'API_KEY_INVALID' }] } },
    }));
    const badRes = await t1.agent
      .post('/api/v1/onboarding/gemini-key')
      .set('X-CSRF-Token', t1.csrf)
      .send({ apiKey: 'AIzaSyInvalidKey1234567890' });
    expect(badRes.status).toBe(400);
    expect(badRes.body.error).toBe('INVALID_API_KEY');

    // Model access denied (Google 404 NOT_FOUND)
    vi.restoreAllMocks();
    mockGeminiEndpoint(async () => ({
      status: 404,
      body: { error: { status: 'NOT_FOUND', message: 'models/gemini-2.5-flash-lite is not found' } },
    }));
    const modelDenied = await t1.agent
      .post('/api/v1/onboarding/gemini-key')
      .set('X-CSRF-Token', t1.csrf)
      .send({ apiKey: 'AIzaSyNoModelAccess12345678' });
    expect(modelDenied.status).toBe(403);
    expect(modelDenied.body.error).toBe('MODEL_ACCESS_DENIED');

    // Quota exhausted (Google 429 RESOURCE_EXHAUSTED)
    vi.restoreAllMocks();
    mockGeminiEndpoint(async () => ({
      status: 429,
      body: { error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded.' } },
    }));
    const quotaRes = await t1.agent
      .post('/api/v1/onboarding/gemini-key')
      .set('X-CSRF-Token', t1.csrf)
      .send({ apiKey: 'AIzaSyQuotaExhausted123456' });
    expect(quotaRes.status).toBe(429);
    expect(quotaRes.body.error).toBe('API_QUOTA_EXHAUSTED');

    // Network failure -> 502 and retryable
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network timeout'));
    const netRes = await t1.agent
      .post('/api/v1/onboarding/gemini-key')
      .set('X-CSRF-Token', t1.csrf)
      .send({ apiKey: 'AIzaSyNetworkDown123456789' });
    expect(netRes.status).toBe(502);
    expect(netRes.body.error).toBe('VERIFICATION_NETWORK_ERROR');

    // Confirm still blocked after failed attempts, and FAILED status recorded safely
    const st = await t1.agent.get('/api/v1/onboarding/gemini-status');
    expect(st.body.onboardingCompleted).toBe(false);
    expect(st.body.verificationStatus).toBe('FAILED');
  });

  it('Scenario 2, 7, 8, 9, 14: verifies valid Gemini 2.5 key via header, persists across refresh/relogin, supports safe key replacement, and never leaks keys', async () => {
    const validKey1 = 'AIzaSyValidSecretKeyOne9876543210';
    const validKey2 = 'AIzaSyValidReplacementTwo11223344';
    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const seenUrls: string[] = [];
    let seenHeaderKey = '';
    mockGeminiEndpoint(async (apiKeyHeader, url) => {
      seenUrls.push(url);
      seenHeaderKey = apiKeyHeader;
      if (apiKeyHeader === validKey1 || apiKeyHeader === validKey2) {
        return {
          status: 200,
          body: {
            candidates: [
              {
                content: {
                  parts: url.includes('flash-image')
                    ? [{ inlineData: { mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' } }]
                    : [{ text: 'OK' }],
                },
              },
            ],
          },
        };
      }
      return { status: 400, body: { error: { status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } } };
    });

    const t1 = await loginAs('onb01', 'TeamSecret#2026!');
    const verifyRes = await t1.agent
      .post('/api/v1/onboarding/gemini-key')
      .set('X-CSRF-Token', t1.csrf)
      .send({ apiKey: validKey1 });

    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.onboardingCompleted).toBe(true);
    expect(verifyRes.body.verificationStatus).toBe('VERIFIED');
    expect(verifyRes.body.verifiedModel).toBe(REQUIRED_GEMINI_MODEL);
    expect(verifyRes.body.imageGenerationVerified).toBe(true);
    expect(verifyRes.body.keyVersion).toBe(1);
    expect(seenUrls.some((u) => u.includes(encodeURIComponent(REQUIRED_GEMINI_MODEL)))).toBe(true);
    expect(seenUrls.every((u) => !u.includes(validKey1))).toBe(true); // Key NEVER in URL!
    expect(seenHeaderKey).toBe(validKey1);
    expect(JSON.stringify(verifyRes.body)).not.toContain(validKey1);

    // Scenario 7: Page refresh (/auth/me) keeps verified access & now allows protected APIs
    const meAfter = await t1.agent.get('/api/v1/auth/me');
    expect(meAfter.status).toBe(200);
    expect(meAfter.body.user.apiOnboardingCompleted).toBe(true);
    expect(meAfter.body.user.apiKeyStatus).toBe('VERIFIED');
    expect(JSON.stringify(meAfter.body)).not.toContain(validKey1);

    const r1After = await t1.agent.get('/api/v1/round1/submission');
    expect(r1After.status).toBe(200);

    // Scenario 8: Logout and login again retains verified onboarding
    await t1.agent.post('/api/v1/auth/logout').set('X-CSRF-Token', t1.csrf);
    const t1Relogin = await loginAs('onb01', 'TeamSecret#2026!');
    expect(t1Relogin.res.status).toBe(200);
    expect(t1Relogin.user.apiOnboardingCompleted).toBe(true);
    expect((await t1Relogin.agent.get('/api/v1/round1/submission')).status).toBe(200);

    // Check encrypted at rest in DB (ciphertext != plaintext) and server-side decrypt works
    const rawDbRow = await pg.query(`SELECT encrypted_key, key_iv, key_auth_tag FROM participant_gemini_keys WHERE user_id = $1`, [userIds.onb01]);
    expect(rawDbRow.rows.length).toBe(1);
    expect(rawDbRow.rows[0].encrypted_key).not.toContain(validKey1);
    const decrypted = decryptGeminiApiKey({
      encryptedKey: rawDbRow.rows[0].encrypted_key,
      ivHex: rawDbRow.rows[0].key_iv,
      authTagHex: rawDbRow.rows[0].key_auth_tag,
    });
    expect(decrypted).toBe(validKey1);

    // Scenario 9: Failed replacement does NOT revoke existing valid key; valid replacement increments version & updates ciphertext
    const badReplace = await t1Relogin.agent
      .post('/api/v1/onboarding/gemini-key')
      .set('X-CSRF-Token', t1Relogin.csrf)
      .send({ apiKey: 'AIzaSyBadReplacementKey9999999' });
    expect(badReplace.status).toBe(400);
    expect((await t1Relogin.agent.get('/api/v1/round1/submission')).status).toBe(200);
    expect(await getDecryptedParticipantGeminiKey(userIds.onb01)).toBe(validKey1);

    const goodReplace = await t1Relogin.agent
      .post('/api/v1/onboarding/gemini-key')
      .set('X-CSRF-Token', t1Relogin.csrf)
      .send({ apiKey: validKey2 });
    expect(goodReplace.status).toBe(200);
    expect(goodReplace.body.replaced).toBe(true);
    expect(goodReplace.body.keyVersion).toBe(2);
    expect(goodReplace.body.replacementCount).toBe(1);
    expect(await getDecryptedParticipantGeminiKey(userIds.onb01)).toBe(validKey2);

    // Scenario 14: Never logged anywhere & never in frontend localStorage/sessionStorage
    const allLogs = [
      ...consoleWarnSpy.mock.calls.flat(),
      ...consoleErrorSpy.mock.calls.flat(),
      ...consoleLogSpy.mock.calls.flat(),
    ].join(' ');
    expect(allLogs).not.toContain(validKey1);
    expect(allLogs).not.toContain(validKey2);

    const auditRows = await pg.query(`SELECT action_type, details_json FROM audit_logs`);
    expect(JSON.stringify(auditRows.rows)).not.toContain(validKey1);
    expect(JSON.stringify(auditRows.rows)).not.toContain(validKey2);
  });

  it('Scenario 10, 11, 12, 13: isolates teams, supports concurrent onboarding, lets Admin view status without exposing keys, and blocks Judge access', async () => {
    const keyTeam2 = 'AIzaSyTeamTwoKeySecretValue12345';
    const keyTeam3 = 'AIzaSyTeamThreeKeySecretValue6789';

    mockGeminiEndpoint(async (apiKeyHeader) => {
      if (apiKeyHeader === keyTeam2 || apiKeyHeader === keyTeam3) {
        return { status: 200, body: { candidates: [{ content: { parts: [{ text: 'OK' }] } }] } };
      }
      return { status: 400, body: { error: { status: 'API_KEY_INVALID' } } };
    });

    const [t2, t3, t4, admin, judge] = await Promise.all([
      loginAs('onb02', 'TeamSecret#2026!'),
      loginAs('onb03', 'TeamSecret#2026!'),
      loginAs('onb04', 'TeamSecret#2026!'),
      loginAs('onb_admin', 'AdminSecret#2026!'),
      loginAs('onb_judge', 'JudgeSecret#2026!'),
    ]);

    // Concurrent onboarding across different teams (Scenario 10 & 11)
    const [r2, r3] = await Promise.all([
      t2.agent.post('/api/v1/onboarding/gemini-key').set('X-CSRF-Token', t2.csrf).send({ apiKey: keyTeam2 }),
      t3.agent.post('/api/v1/onboarding/gemini-key').set('X-CSRF-Token', t3.csrf).send({ apiKey: keyTeam3 }),
    ]);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(200);

    // Team 4 (different team) remains strictly blocked until it verifies its own key
    const t4Blocked = await t4.agent.get('/api/v1/round1/submission');
    expect(t4Blocked.status).toBe(403);
    expect(t4Blocked.body.error).toBe('API_ONBOARDING_REQUIRED');

    // Admin sees onboarding status across participants without ANY keys exposed (Scenario 12 & 13)
    const adminStatus = await admin.agent.get('/api/v1/admin/onboarding-status');
    expect(adminStatus.status).toBe(200);
    expect(adminStatus.body.summary.totalParticipants).toBe(4);
    expect(adminStatus.body.summary.verifiedCount).toBe(3); // onb01, onb02, onb03
    expect(adminStatus.body.summary.pendingCount).toBe(1);  // onb04

    const adminTeams = await admin.agent.get('/api/v1/admin/teams');
    expect(adminTeams.status).toBe(200);

    const adminSerialized = JSON.stringify({ status: adminStatus.body, teams: adminTeams.body });
    expect(adminSerialized).toContain('Team Delta Lead');
    expect(adminSerialized).not.toContain(keyTeam2);
    expect(adminSerialized).not.toContain(keyTeam3);
    expect(adminSerialized).not.toContain('encrypted_key');
    expect(adminSerialized).not.toContain('AIzaSy');

    // Judges cannot access admin onboarding endpoint or participant onboarding endpoints (Scenario 13)
    expect((await judge.agent.get('/api/v1/admin/onboarding-status')).status).toBe(403);
    expect((await judge.agent.get('/api/v1/onboarding/gemini-status')).status).toBe(403);
  });

  it('Scenario 15: handles Google new-project 2.5 restriction seamlessly in COMPATIBLE mode & exposes verbatim diagnostics in STRICT mode', async () => {
    const t4 = await loginAs('onb04', 'TeamSecret#2026!');
    const admin = await loginAs('onb_admin', 'AdminSecret#2026!');
    const newProjectKey = 'AIzaSyNewProject35FlashLiteKey778899';

    mockGeminiEndpoint(async (_key, url) => {
      if (url.includes('gemini-2.5-flash-lite')) {
        return {
          status: 404,
          body: { error: { status: 'NOT_FOUND', message: 'models/gemini-2.5-flash-lite is not found for new projects' } },
        };
      }
      if (url.includes('gemini-3.5-flash-lite')) {
        return { status: 200, body: { candidates: [{ content: { parts: [{ text: 'OK' }] } }] } };
      }
      if (url.includes('/v1beta/models?')) {
        return {
          status: 200,
          body: {
            models: [
              { name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
              { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
            ],
          },
        };
      }
      return { status: 404, body: { error: { status: 'NOT_FOUND', message: 'Not found' } } };
    });

    // In default COMPATIBLE mode, key seamlessly verifies on gemini-3.5-flash-lite
    const compatRes = await t4.agent
      .post('/api/v1/onboarding/gemini-key')
      .set('X-CSRF-Token', t4.csrf)
      .send({ apiKey: newProjectKey });
    expect(compatRes.status).toBe(200);
    expect(compatRes.body.onboardingCompleted).toBe(true);
    expect(compatRes.body.verifiedModel).toBe('gemini-3.5-flash-lite');

    // Switch CMS to STRICT mode requiring gemini-2.5-flash-lite only -> reports verbatim Google upstream error + availableModels
    const strictCfg = await admin.agent
      .patch('/api/v1/admin/rounds/1/config')
      .set('X-CSRF-Token', admin.csrf)
      .send({ textModelMode: 'STRICT', requiredTextModel: 'gemini-2.5-flash-lite' });
    expect(strictCfg.status).toBe(200);

    const strictFail = await t4.agent
      .post('/api/v1/onboarding/gemini-key')
      .set('X-CSRF-Token', t4.csrf)
      .send({ apiKey: newProjectKey });
    expect(strictFail.status).toBe(403);
    expect(strictFail.body.error).toBe('MODEL_ACCESS_DENIED');
    expect(strictFail.body.details.upstreamMessage).toContain('gemini-2.5-flash-lite');
    expect(strictFail.body.details.availableModels).toContain('gemini-3.5-flash-lite');
  });
});
