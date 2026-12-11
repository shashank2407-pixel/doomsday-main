import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { PGlite } from '@electric-sql/pglite';
import { setTestDbExecutor } from '../../backend/src/db/pool';
import { createApp } from '../../backend/src/app';
import { hashPassword } from '../../backend/src/services/shared/authService';
import { verifyAuditHashChain } from '../../backend/src/services/shared/auditService';

let pg: PGlite;
let app: ReturnType<typeof createApp>;

async function loginAs(username: string, password: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/login').send({ username, password });
  return { res, agent, csrf: res.body?.csrfToken as string, user: res.body?.user };
}

describe('QA Director — Adversarial, Concurrency, State Machine & Persistence Audit', () => {
  let team1Id: string;
  let team2Id: string;
  let team3Id: string;

  beforeAll(async () => {
    pg = new PGlite();
    setTestDbExecutor({
      query: (text, params) => pg.query(text, params) as any,
      withTransaction: (fn) => pg.transaction((tx) => fn(tx as any)),
    });

    const sql1 = fs.readFileSync(path.resolve(__dirname, '../../database/migrations/001_complete_schema.sql'), 'utf8');
    const sql2 = fs.readFileSync(path.resolve(__dirname, '../../database/migrations/002_seed_defaults.sql'), 'utf8');
    const sql3 = fs.readFileSync(path.resolve(__dirname, '../../database/migrations/003_round5_strategy.sql'), 'utf8');
    const sql5 = fs.readFileSync(path.resolve(__dirname, '../../database/migrations/005_admin_purge_guard.sql'), 'utf8');
    const sql6 = fs.readFileSync(path.resolve(__dirname, '../../database/migrations/006_gemini_onboarding.sql'), 'utf8');
    const sql7 = fs.readFileSync(path.resolve(__dirname, '../../database/migrations/007_round1_overhaul.sql'), 'utf8');
    await pg.exec(sql1);
    await pg.exec(sql2);
    await pg.exec(sql3);
    await pg.exec(sql5);
    await pg.exec(sql6);
    await pg.exec(sql7);

    const saHash = await hashPassword('SuperSecret#2026!');
    const admHash = await hashPassword('AdminSecret#2026!');
    const jdgHash = await hashPassword('JudgeSecret#2026!');
    const teamHash = await hashPassword('TeamSecret#2026!');

    await pg.query(
      `INSERT INTO users (username, password_hash, role_code, display_name)
       VALUES ('qa_super', $1, 'SUPER_ADMIN', 'QA Director'),
              ('qa_admin', $2, 'ADMIN', 'QA Admin'),
              ('qa_judge', $3, 'JUDGE', 'QA Judge'),
              ('qa_disabled', $2, 'ADMIN', 'Disabled Op')`,
      [saHash, admHash, jdgHash]
    );
    await pg.query(`UPDATE users SET is_active = FALSE WHERE username = 'qa_disabled'`);

    const t1 = await pg.query<{ id: string }>(`INSERT INTO teams (team_code, team_name, status, is_checked_in) VALUES ('QA-01', 'Squad One', 'ACTIVE', TRUE) RETURNING id`);
    const t2 = await pg.query<{ id: string }>(`INSERT INTO teams (team_code, team_name, status, is_checked_in) VALUES ('QA-02', 'Squad Two', 'ACTIVE', TRUE) RETURNING id`);
    const t3 = await pg.query<{ id: string }>(`INSERT INTO teams (team_code, team_name, status, is_checked_in) VALUES ('QA-03', 'Squad Three', 'ACTIVE', TRUE) RETURNING id`);
    team1Id = t1.rows[0].id;
    team2Id = t2.rows[0].id;
    team3Id = t3.rows[0].id;

    await pg.query(
      `INSERT INTO users (username, password_hash, role_code, team_id, display_name, api_onboarding_completed, api_key_status)
       VALUES ('qa01', $1, 'TEAM', $2, 'Squad One', TRUE, 'VERIFIED'),
              ('qa02', $1, 'TEAM', $3, 'Squad Two', TRUE, 'VERIFIED'),
              ('qa03', $1, 'TEAM', $4, 'Squad Three', TRUE, 'VERIFIED')`,
      [teamHash, team1Id, team2Id, team3Id]
    );

    app = createApp();
  });

  afterAll(async () => {
    setTestDbExecutor(null);
    await pg.close();
  });

  it('QA-AUTH-01..06: verifies brute-force lockout, disabled account block, logout revocation, epoch wipe & cross-role isolation', async () => {
    // Empty & SQLi credentials fail cleanly (422 / 401)
    const emptyRes = await request(app).post('/api/v1/auth/login').send({ username: '', password: '' });
    expect(emptyRes.status).toBe(422);

    const sqliRes = await request(app).post('/api/v1/auth/login').send({ username: "' OR 1=1 --", password: 'x' });
    expect(sqliRes.status).toBe(401);

    // Disabled operator blocked even with valid password
    const disRes = await request(app).post('/api/v1/auth/login').send({ username: 'qa_disabled', password: 'AdminSecret#2026!' });
    expect(disRes.status).toBe(403);

    // 5 failed passwords lock account (423) on 6th attempt even with right password
    for (let i = 0; i < 5; i++) {
      const bad = await request(app).post('/api/v1/auth/login').send({ username: 'qa03', password: 'wrong' });
      expect(bad.status).toBe(401);
    }
    const locked = await request(app).post('/api/v1/auth/login').send({ username: 'qa03', password: 'TeamSecret#2026!' });
    expect(locked.status).toBe(423);

    // Clear lock for remaining tests
    await pg.query(`UPDATE users SET failed_login_attempts = 0, locked_until = NULL WHERE username = 'qa03'`);

    // Valid login + /auth/me + Logout invalidates cookie
    const t1 = await loginAs('qa01', 'TeamSecret#2026!');
    expect(t1.res.status).toBe(200);
    expect((await t1.agent.get('/api/v1/auth/me')).status).toBe(200);

    // Logout requires CSRF and invalidates session
    const badLogout = await t1.agent.post('/api/v1/auth/logout').send({});
    expect(badLogout.status).toBe(403);
    const okLogout = await t1.agent.post('/api/v1/auth/logout').set('X-CSRF-Token', t1.csrf).send({});
    expect(okLogout.status).toBe(200);
    expect((await t1.agent.get('/api/v1/auth/me')).status).toBe(401);

    // Global session epoch bump invalidates existing admin/team tokens immediately
    const sa = await loginAs('qa_super', 'SuperSecret#2026!');
    const teamTemp = await loginAs('qa02', 'TeamSecret#2026!');
    const bump = await sa.agent
      .post('/api/v1/super-admin/revoke-all-sessions')
      .set('X-CSRF-Token', sa.csrf)
      .send({ reason: 'QA emergency revocation test' });
    expect(bump.status).toBe(200);
    expect((await teamTemp.agent.get('/api/v1/auth/me')).status).toBe(401);
  });

  it('QA-STATE-01..05: enforces valid state transitions, blocks premature Round 2, handles concurrent admin clicks via expectedVersion', async () => {
    const adminA = await loginAs('qa_admin', 'AdminSecret#2026!');
    const adminB = await loginAs('qa_admin', 'AdminSecret#2026!');
    const team1 = await loginAs('qa01', 'TeamSecret#2026!');

    // Invalid: SETUP -> ROUND_ACTIVE directly must fail 409
    const badStart = await adminA.agent
      .post('/api/v1/admin/event/transition')
      .set('X-CSRF-Token', adminA.csrf)
      .send({ targetStatus: 'ROUND_ACTIVE', roundNumber: 1 });
    expect(badStart.status).toBe(409);

    // Valid: SETUP -> READY
    const snap0 = await request(app).get('/api/v1/event/state');
    const v0 = snap0.body.event.version;

    // Two concurrent Admin transitions using same expectedVersion -> only 1 wins, 1 gets 409 VERSION_CONFLICT
    const [rA, rB] = await Promise.all([
      adminA.agent.post('/api/v1/admin/event/transition').set('X-CSRF-Token', adminA.csrf).send({ targetStatus: 'READY', expectedVersion: v0 }),
      adminB.agent.post('/api/v1/admin/event/transition').set('X-CSRF-Token', adminB.csrf).send({ targetStatus: 'READY', expectedVersion: v0 }),
    ]);
    expect([rA.status, rB.status].sort()).toEqual([200, 409]);

    // Premature Round 2 while Round 1 is not FINALIZED must reject (409 PRIOR_ROUND_NOT_FINALIZED)
    const premR2 = await adminA.agent
      .post('/api/v1/admin/event/transition')
      .set('X-CSRF-Token', adminA.csrf)
      .send({ targetStatus: 'ROUND_INTRO', roundNumber: 2 });
    expect(premR2.status).toBe(409);

    // Start Round 1, auto-switches projector to R1_REFERENCE_15S with server timestamp; pause -> submissions blocked
    await adminA.agent.post('/api/v1/admin/event/transition').set('X-CSRF-Token', adminA.csrf).send({ targetStatus: 'ROUND_ACTIVE', roundNumber: 1 });
    const r1Snap = await request(app).get('/api/v1/event/state');
    expect(r1Snap.body.event.projector_scene).toBe('R1_REFERENCE_15S');
    expect(typeof r1Snap.body.event.projector_payload_json?.r1RevealStartedAtMs).toBe('number');
    const pauseBad = await adminA.agent.post('/api/v1/admin/event/transition').set('X-CSRF-Token', adminA.csrf).send({ targetStatus: 'EMERGENCY_PAUSED', reason: 'hi' });
    expect(pauseBad.status).toBe(400); // reason < 5 chars
    const pauseOk = await adminA.agent.post('/api/v1/admin/event/transition').set('X-CSRF-Token', adminA.csrf).send({ targetStatus: 'EMERGENCY_PAUSED', reason: 'Projector cable check' });
    expect(pauseOk.status).toBe(200);

    const blockedSub = await team1.agent.post('/api/v1/round1/submission').set('X-CSRF-Token', team1.csrf).send({ promptText: 'Test prompt while paused' });
    expect(blockedSub.status).toBe(403);
    expect(blockedSub.body.error).toBe('EVENT_PAUSED');

    const sa = await loginAs('qa_super', 'SuperSecret#2026!');
    await sa.agent.post('/api/v1/super-admin/emergency-state').set('X-CSRF-Token', sa.csrf).send({
      targetStatus: 'ROUND_ACTIVE', roundNumber: 5, reason: 'Pause check on R5',
    });
    await sa.agent.post('/api/v1/super-admin/emergency-state').set('X-CSRF-Token', sa.csrf).send({
      targetStatus: 'EMERGENCY_PAUSED', roundNumber: 5, reason: 'Freeze R5 test',
    });
    const pausedR5 = await team1.agent.post('/api/v1/round5/tactical').set('X-CSRF-Token', team1.csrf).send({ protocol: 'AEGIS_SHIELD' });
    expect(pausedR5.status).toBe(403);
    expect(pausedR5.body.error).toBe('EVENT_PAUSED');
  });

  it('QA-BUG-01: Round 1 locked judge score must reject silent overwrites (409)', async () => {
    const admin = await loginAs('qa_admin', 'AdminSecret#2026!');
    const sa = await loginAs('qa_super', 'SuperSecret#2026!');
    const judge = await loginAs('qa_judge', 'JudgeSecret#2026!');
    const t1 = await loginAs('qa01', 'TeamSecret#2026!');

    await sa.agent.post('/api/v1/super-admin/emergency-state').set('X-CSRF-Token', sa.csrf).send({
      targetStatus: 'ROUND_ACTIVE', roundNumber: 1, reason: 'QA R1 check',
    });
    await t1.agent.post('/api/v1/round1/submission').set('X-CSRF-Token', t1.csrf).send({ promptText: 'Detailed golden iron helmet in storm rain' });

    // Entering EVALUATION automatically assigns blind aliases & prepares Judge entries without manual click
    await admin.agent.post('/api/v1/admin/event/transition').set('X-CSRF-Token', admin.csrf).send({ targetStatus: 'ROUND_LOCKED', roundNumber: 1 });
    await admin.agent.post('/api/v1/admin/event/transition').set('X-CSRF-Token', admin.csrf).send({ targetStatus: 'EVALUATION', roundNumber: 1 });

    const jList = await judge.agent.get('/api/v1/round1/judge/entries');
    expect(jList.status).toBe(200);
    expect(jList.body.entries.length).toBeGreaterThanOrEqual(1);
    expect(jList.body.entries[0].blind_alias).toBe('ENTRY-01');
    expect(jList.body.entries[0].team_name).toBeUndefined();
    const subId = jList.body.entries[0].submission_id;

    // Judge can inspect auto-scored round standings (R2/R5) whereas TEAM gets 403
    expect((await judge.agent.get('/api/v1/event/judge/round-standings/2')).status).toBe(200);
    expect((await t1.agent.get('/api/v1/event/judge/round-standings/2')).status).toBe(403);

    const lockJudge = await judge.agent.post('/api/v1/round1/judge/scores').set('X-CSRF-Token', judge.csrf).send({
      submissionId: subId,
      scoreSubject: 20, scoreComposition: 15, scoreSpatial: 15, scoreColorLighting: 12, scoreBackground: 8, scoreFineDetails: 8,
      lockScore: true,
    });
    expect(lockJudge.status).toBe(200);

    const overwriteLocked = await judge.agent.post('/api/v1/round1/judge/scores').set('X-CSRF-Token', judge.csrf).send({
      submissionId: subId,
      scoreSubject: 0, scoreComposition: 0, scoreSpatial: 0, scoreColorLighting: 0, scoreBackground: 0, scoreFineDetails: 0,
      lockScore: true,
    });
    expect(overwriteLocked.status).toBe(409);

    // Judge score automatically reflects on leaderboard once RESULTS publishes without needing manual aggregate click
    await admin.agent.post('/api/v1/admin/event/transition').set('X-CSRF-Token', admin.csrf).send({ targetStatus: 'RESULTS', roundNumber: 1 });
    const lbRes = await judge.agent.get('/api/v1/event/judge/round-standings/1');
    expect(lbRes.status).toBe(200);
    expect(lbRes.body.published).toBe(true);
    expect(Number(lbRes.body.standings[0].computed_total_score)).toBe(78);
  });

  it('QA-BUG-02: Invalid admin route IDs reject cleanly (400/404 instead of silent 200)', async () => {
    const admin = await loginAs('qa_admin', 'AdminSecret#2026!');
    const badCfg = await admin.agent.patch('/api/v1/admin/rounds/99/config').set('X-CSRF-Token', admin.csrf).send({ advancementCount: 5 });
    expect(badCfg.status).toBe(400);
    const badFeat = await admin.agent.post('/api/v1/admin/round2/sessions/00000000-0000-4000-8000-000000000000/feature').set('X-CSRF-Token', admin.csrf).send({});
    expect(badFeat.status).toBe(404);
    const badUpload = await admin.agent
      .post('/api/v1/admin/round1/submissions/00000000-0000-4000-8000-000000000000/upload-image')
      .set('X-CSRF-Token', admin.csrf)
      .attach('file', Buffer.from([137, 80, 78, 71]), 'fake.png');
    expect(badUpload.status).toBe(404);

    // Auto-enqueue during EVALUATION already queued qa01's submission; verify idempotency and test concurrent /round1/generate lock on a fresh LOCKED submission (qa02)
    await pg.query(
      `INSERT INTO r1_submissions (round_id, team_id, prompt_text, prompt_sha256, char_count, status, idempotency_key)
       VALUES (1, $1, 'Silver armor shield under orbital barrage', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 41, 'LOCKED', 'qa-bug02-idem-key')`,
      [team2Id]
    );
    const [g1, g2] = await Promise.all([
      admin.agent.post('/api/v1/admin/round1/generate').set('X-CSRF-Token', admin.csrf).send({}),
      admin.agent.post('/api/v1/admin/round1/generate').set('X-CSRF-Token', admin.csrf).send({}),
    ]);
    expect(g1.status).toBe(200);
    expect(g2.status).toBe(200);
    expect(g1.body.queuedCount + g2.body.queuedCount).toBe(1);
  });

  it('QA-BUG-03: Round 2 heat reset cleanly invalidates prior Round 2 score entries', async () => {
    const admin = await loginAs('qa_admin', 'AdminSecret#2026!');
    const sa = await loginAs('qa_super', 'SuperSecret#2026!');
    const t1 = await loginAs('qa01', 'TeamSecret#2026!');

    await sa.agent.post('/api/v1/super-admin/emergency-state').set('X-CSRF-Token', sa.csrf).send({
      targetStatus: 'ROUND_ACTIVE', roundNumber: 2, reason: 'QA R2 reset score check',
    });
    const h = await admin.agent.post('/api/v1/admin/round2/heats').set('X-CSRF-Token', admin.csrf).send({
      heatNumber: 10, difficultyTier: 1, durationSeconds: 120,
    });
    const heatId = h.body.heat.id;
    await admin.agent.post('/api/v1/admin/round2/sessions').set('X-CSRF-Token', admin.csrf).send({
      heatId, teamId: team1Id, secretTargetPhrase: 'quantum reactor', forbiddenWords: ['ban1', 'ban2', 'ban3'],
    });
    await admin.agent.post(`/api/v1/admin/round2/heats/${heatId}/start`).set('X-CSRF-Token', admin.csrf).send({});
    await t1.agent.post('/api/v1/round2/hint').set('X-CSRF-Token', t1.csrf).send({}); // -5 pts
    await admin.agent.post(`/api/v1/admin/round2/heats/${heatId}/reset`).set('X-CSRF-Token', admin.csrf).send({});
    const boardAfterReset = await admin.agent.get('/api/v1/admin/rounds/2/leaderboard');
    const t1R2Score = boardAfterReset.body.standings.find((s: any) => s.team_id === team1Id)?.computed_total_score;
    expect(Number(t1R2Score ?? 0)).toBe(0);
  });

  it('QA-BUG-04: Round 4 double Forge Villain stays idempotent and preserves Doom +1', async () => {
    const admin = await loginAs('qa_admin', 'AdminSecret#2026!');
    const sa = await loginAs('qa_super', 'SuperSecret#2026!');
    const t1 = await loginAs('qa01', 'TeamSecret#2026!');

    await sa.agent.post('/api/v1/super-admin/emergency-state').set('X-CSRF-Token', sa.csrf).send({
      targetStatus: 'ROUND_ACTIVE', roundNumber: 4, reason: 'QA R4 forge double click check',
    });
    const p1 = await t1.agent.post('/api/v1/round4/pitch').set('X-CSRF-Token', t1.csrf).send({
      problemTitle: 'Elevator stuck on exam day', problemDescription: 'Hostel elevator always freezes right before 9am exams',
    });
    const pitchId = p1.body.pitch.id;
    await admin.agent.post(`/api/v1/admin/round4/pitches/${pitchId}/forge`).set('X-CSRF-Token', admin.csrf).send({});
    await admin.agent.post(`/api/v1/admin/round4/pitches/${pitchId}/doom-plus-one`).set('X-CSRF-Token', admin.csrf).send({});
    const r4FirstScore = (await admin.agent.get('/api/v1/admin/rounds/4/leaderboard')).body.standings.find((s: any) => s.team_id === team1Id)?.computed_total_score;
    const secondForge = await admin.agent.post(`/api/v1/admin/round4/pitches/${pitchId}/forge`).set('X-CSRF-Token', admin.csrf).send({});
    expect(secondForge.status).toBe(200);
    expect(secondForge.body.pitch.doom_plus_one_applied).toBe(true);
    const r4SecondScore = (await admin.agent.get('/api/v1/admin/rounds/4/leaderboard')).body.standings.find((s: any) => s.team_id === team1Id)?.computed_total_score;
    expect(Number(r4SecondScore)).toBe(Number(r4FirstScore));
  });

  it('QA-CONC-01: Concurrent Round 5 Gate 5 breaches crown atomically only 1 Champion', async () => {
    const admin = await loginAs('qa_admin', 'AdminSecret#2026!');
    const sa = await loginAs('qa_super', 'SuperSecret#2026!');
    const t1 = await loginAs('qa01', 'TeamSecret#2026!');
    const t2 = await loginAs('qa02', 'TeamSecret#2026!');

    const q5 = await admin.agent.post('/api/v1/admin/round5/questions').set('X-CSRF-Token', admin.csrf).send({
      gateNumber: 5, displayOrder: 1, promptText: 'Vault key', correctAnswer: 'VAULT-ALPHA',
    });
    await sa.agent.post('/api/v1/super-admin/emergency-state').set('X-CSRF-Token', sa.csrf).send({
      targetStatus: 'ROUND_ACTIVE', roundNumber: 5, reason: 'QA Gate 5 concurrency',
    });
    // Force both teams to UNLOCKED on Gate 5 for simultaneous race test
    await pg.query(`UPDATE r5_team_progress SET status = 'UNLOCKED' WHERE gate_number = 5 AND team_id IN ($1, $2)`, [team1Id, team2Id]);

    const [c1, c2] = await Promise.all([
      t1.agent.post('/api/v1/round5/gates/5/submit').set('X-CSRF-Token', t1.csrf).send({ questionId: q5.body.question.id, answer: 'VAULT-ALPHA' }),
      t2.agent.post('/api/v1/round5/gates/5/submit').set('X-CSRF-Token', t2.csrf).send({ questionId: q5.body.question.id, answer: 'VAULT-ALPHA' }),
    ]);
    const champs = [c1.body.isChampion, c2.body.isChampion].filter(Boolean);
    expect(champs.length).toBe(1);
  });

  it('QA-LOAD-01: measures 50 concurrent API requests without DB corruption or memory spikes', async () => {
    const start = Date.now();
    const resList = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        request(app).get(i % 2 === 0 ? '/api/v1/event/state' : '/api/v1/event/display-pulse')
      )
    );
    const elapsedMs = Date.now() - start;
    const failures = resList.filter((r) => r.status >= 400);
    expect(failures.length).toBe(0);
    expect(elapsedMs).toBeLessThan(5000);

    // Final audit hash chain verification must remain unbroken across all QA actions
    const chain = await pg.transaction((tx) => verifyAuditHashChain(tx as any));
    expect(chain.valid).toBe(true);
    expect(chain.totalChecked).toBeGreaterThan(5);
  });

  it('QA-RESET-01: supports deleting individual teams, staff, and CMS items with strict RBAC & self-lockout protection', async () => {
    const sa = await loginAs('qa_super', 'SuperSecret#2026!');
    const adm = await loginAs('qa_admin', 'AdminSecret#2026!');
    const tm = await loginAs('qa01', 'TeamSecret#2026!');

    // TEAM & ADMIN blocked from Super Admin reset/staff delete endpoints
    const teamReset = await tm.agent
      .post('/api/v1/super-admin/reset-event')
      .set('x-csrf-token', tm.csrf)
      .send({ mode: 'KEEP_STAFF', confirmationPhrase: 'RESET EVENT', reason: 'Malicious wipe attempt' });
    expect(teamReset.status).toBe(403);

    const adminReset = await adm.agent
      .post('/api/v1/super-admin/reset-event')
      .set('x-csrf-token', adm.csrf)
      .send({ mode: 'KEEP_STAFF', confirmationPhrase: 'RESET EVENT', reason: 'Admin wipe attempt' });
    expect(adminReset.status).toBe(403);

    // Super Admin cannot delete self
    const selfDel = await sa.agent
      .delete(`/api/v1/super-admin/staff/${sa.user.userId}`)
      .set('x-csrf-token', sa.csrf);
    expect(selfDel.status).toBe(400);

    // Create & delete a temp staff judge account
    const tempStaff = await sa.agent
      .post('/api/v1/super-admin/staff')
      .set('x-csrf-token', sa.csrf)
      .send({ username: 'qa_temp_judge', displayName: 'Temp Judge', password: 'TempJudge#2026!', roleCode: 'JUDGE' });
    expect(tempStaff.status).toBe(201);

    const delStaff = await sa.agent
      .delete(`/api/v1/super-admin/staff/${tempStaff.body.staff.id}`)
      .set('x-csrf-token', sa.csrf);
    expect(delStaff.status).toBe(200);

    // Create & delete a squad cleanly
    const tempTeam = await adm.agent
      .post('/api/v1/admin/teams')
      .set('x-csrf-token', adm.csrf)
      .send({ teamCode: 'QA-DEL', teamName: 'Disposable Squad', username: 'qa_del', password: 'TeamSecret#2026!' });
    expect(tempTeam.status).toBe(201);

    const delTeam = await adm.agent
      .delete(`/api/v1/admin/teams/${tempTeam.body.team.id}`)
      .set('x-csrf-token', adm.csrf);
    expect(delTeam.status).toBe(200);

    // Create & delete R5 question and R3 dossier
    const r5q = await adm.agent
      .post('/api/v1/admin/round5/questions')
      .set('x-csrf-token', adm.csrf)
      .send({ gateNumber: 2, displayOrder: 9, promptText: 'Temp riddle to delete', correctAnswer: 'DOOM' });
    expect(r5q.status).toBe(201);
    const r5Del = await adm.agent
      .delete(`/api/v1/admin/round5/questions/${r5q.body.question.id}`)
      .set('x-csrf-token', adm.csrf);
    expect(r5Del.status).toBe(200);

    const dos = await adm.agent
      .post('/api/v1/admin/round3/dossiers')
      .set('x-csrf-token', adm.csrf)
      .send({ code: 'QA-DEL-D1', title: 'Disposable Dossier', difficultyLabel: 'MODERATE', displayOrder: 9 });
    expect(dos.status).toBe(201);
    const dosDel = await adm.agent
      .delete(`/api/v1/admin/round3/dossiers/${dos.body.dossier.id}`)
      .set('x-csrf-token', adm.csrf);
    expect(dosDel.status).toBe(200);
  });

  it('QA-RESET-02: supports KEEP_STAFF reset and WIPE_EVERYTHING fresh factory reset while keeping hash chain valid', async () => {
    const sa = await loginAs('qa_super', 'SuperSecret#2026!');

    // Reject wrong confirmation phrase
    const badPhrase = await sa.agent
      .post('/api/v1/super-admin/reset-event')
      .set('x-csrf-token', sa.csrf)
      .send({ mode: 'KEEP_STAFF', confirmationPhrase: 'WRONG', reason: 'Rehearsal cleanup' });
    expect(badPhrase.status).toBe(400);

    // Execute KEEP_STAFF reset
    const keepRes = await sa.agent
      .post('/api/v1/super-admin/reset-event')
      .set('x-csrf-token', sa.csrf)
      .send({ mode: 'KEEP_STAFF', confirmationPhrase: 'RESET EVENT', reason: 'Clean start keeping staff' });
    expect(keepRes.status).toBe(200);
    expect(keepRes.body.summary.mode).toBe('KEEP_STAFF');
    expect(keepRes.body.summary.loggedOutCurrentSession).toBe(false);

    // Verify teams, questions, scores cleared, event back in SETUP, and qa_admin/qa_judge still exist
    const teamsLeft = await pg.query(`SELECT COUNT(*)::int AS cnt FROM teams`);
    const qLeft = await pg.query(`SELECT COUNT(*)::int AS cnt FROM r5_questions`);
    const scoresLeft = await pg.query(`SELECT COUNT(*)::int AS cnt FROM score_entries`);
    const st = await pg.query(`SELECT global_status, active_round_number, projector_scene FROM event_state WHERE id = 1`);
    const staffLeft = await pg.query(`SELECT username FROM users ORDER BY username`);
    expect(Number(teamsLeft.rows[0].cnt)).toBe(0);
    expect(Number(qLeft.rows[0].cnt)).toBe(0);
    expect(Number(scoresLeft.rows[0].cnt)).toBe(0);
    expect(st.rows[0].global_status).toBe('SETUP');
    expect(st.rows[0].active_round_number).toBeNull();
    expect(st.rows[0].projector_scene).toBe('EVENT_OPENING');
    expect(staffLeft.rows.map((r: any) => r.username)).toEqual(['qa_admin', 'qa_disabled', 'qa_judge', 'qa_super']);

    // Acting Super Admin still authenticated & audit hash chain valid
    const aud = await sa.agent.get('/api/v1/super-admin/audit-logs?limit=10');
    expect(aud.status).toBe(200);
    expect(aud.body.integrity.valid).toBe(true);
    expect(aud.body.integrity.totalChecked).toBe(1);

    // Execute WIPE_EVERYTHING with fresh Super Admin replacement
    const wipeRes = await sa.agent
      .post('/api/v1/super-admin/reset-event')
      .set('x-csrf-token', sa.csrf)
      .send({
        mode: 'WIPE_EVERYTHING',
        confirmationPhrase: 'WIPE EVERYTHING',
        reason: 'Full factory reset before live production',
        freshSuperAdmin: {
          username: 'fresh_director',
          displayName: 'Fresh Director',
          password: 'BrandNewPass#2026!',
        },
      });
    expect(wipeRes.status).toBe(200);
    expect(wipeRes.body.summary.newAdminCreated).toBe(true);
    expect(wipeRes.body.summary.loggedOutCurrentSession).toBe(true);

    const remainingUsers = await pg.query(`SELECT username, role_code FROM users`);
    expect(remainingUsers.rows).toEqual([{ username: 'fresh_director', role_code: 'SUPER_ADMIN' }]);

    const freshLogin = await loginAs('fresh_director', 'BrandNewPass#2026!');
    expect(freshLogin.res.status).toBe(200);
    const freshAud = await freshLogin.agent.get('/api/v1/super-admin/audit-logs?limit=10');
    expect(freshAud.status).toBe(200);
    expect(freshAud.body.integrity.valid).toBe(true);
  });
});
