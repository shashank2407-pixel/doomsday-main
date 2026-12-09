import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { PGlite } from '@electric-sql/pglite';
import sharp from 'sharp';
import { setTestDbExecutor } from '../../backend/src/db/pool';
import { createApp } from '../../backend/src/app';
import { hashPassword } from '../../backend/src/services/shared/authService';
import { verifyAuditHashChain } from '../../backend/src/services/shared/auditService';

let pg: PGlite;
let app: ReturnType<typeof createApp>;

async function loginAs(username: string, password: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/login').send({ username, password });
  expect(res.status).toBe(200);
  return { agent, csrf: res.body.csrfToken as string, user: res.body.user };
}

describe('Operation Doomsday — Full Integration & Adversarial Security Suite', () => {
  let teamAId: string;
  let teamBId: string;

  beforeAll(async () => {
    pg = new PGlite();
    setTestDbExecutor({
      query: (text, params) => pg.query(text, params) as any,
      withTransaction: (fn) => pg.transaction((tx) => fn(tx as any)),
    });

    const sql1 = fs.readFileSync(path.resolve(__dirname, '../../database/migrations/001_complete_schema.sql'), 'utf8');
    const sql2 = fs.readFileSync(path.resolve(__dirname, '../../database/migrations/002_seed_defaults.sql'), 'utf8');
    const sql6 = fs.readFileSync(path.resolve(__dirname, '../../database/migrations/006_gemini_onboarding.sql'), 'utf8');
    const sql7 = fs.readFileSync(path.resolve(__dirname, '../../database/migrations/007_round1_overhaul.sql'), 'utf8');
    await pg.exec(sql1);
    await pg.exec(sql2);
    await pg.exec(sql6);
    await pg.exec(sql7);

    const saHash = await hashPassword('SuperSecret#2026!');
    const admHash = await hashPassword('AdminSecret#2026!');
    const jdgHash = await hashPassword('JudgeSecret#2026!');
    const teamHash = await hashPassword('TeamSecret#2026!');

    await pg.query(
      `INSERT INTO users (username, password_hash, role_code, display_name)
       VALUES ('super1', $1, 'SUPER_ADMIN', 'Nick Fury'),
              ('admin1', $2, 'ADMIN', 'Iron Man Ops'),
              ('judge1', $3, 'JUDGE', 'Hawkeye')`,
      [saHash, admHash, jdgHash]
    );

    const tA = await pg.query<{ id: string }>(
      `INSERT INTO teams (team_code, team_name, status, is_checked_in) VALUES ('DOOM-01', 'Alpha', 'ACTIVE', TRUE) RETURNING id`
    );
    const tB = await pg.query<{ id: string }>(
      `INSERT INTO teams (team_code, team_name, status, is_checked_in) VALUES ('DOOM-02', 'Beta', 'ACTIVE', TRUE) RETURNING id`
    );
    teamAId = tA.rows[0].id;
    teamBId = tB.rows[0].id;

    await pg.query(
      `INSERT INTO users (username, password_hash, role_code, team_id, display_name, api_onboarding_completed, api_key_status)
       VALUES ('doom01', $1, 'TEAM', $2, 'Alpha', TRUE, 'VERIFIED'), ('doom02', $1, 'TEAM', $3, 'Beta', TRUE, 'VERIFIED')`,
      [teamHash, teamAId, teamBId]
    );

    app = createApp();
  });

  afterAll(async () => {
    setTestDbExecutor(null);
    await pg.close();
    fs.rmSync(path.resolve(__dirname, '../../uploads/private/r3-vitest-tmp'), { recursive: true, force: true });
  });

  it('enforces RBAC: TEAM cannot call Admin or Super Admin routes (SEC-07, SEC-08)', async () => {
    const teamA = await loginAs('doom01', 'TeamSecret#2026!');
    const admin = await loginAs('admin1', 'AdminSecret#2026!');

    // Missing CSRF token on authenticated POST must return 403 CSRF_INVALID
    const noCsrf = await teamA.agent
      .post('/api/v1/admin/event/transition')
      .send({ targetStatus: 'READY' });
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.body.error).toBe('CSRF_INVALID');

    const r1 = await teamA.agent
      .post('/api/v1/admin/event/transition')
      .set('X-CSRF-Token', teamA.csrf)
      .send({ targetStatus: 'READY' });
    expect(r1.status).toBe(403);

    const r2 = await admin.agent
      .post('/api/v1/super-admin/override-score')
      .set('X-CSRF-Token', admin.csrf)
      .send({ teamId: teamAId, roundId: 1, pointsDelta: 50, reason: 'unauthorized attempt' });
    expect(r2.status).toBe(403);

    // Super Admin creates staff & duplicate username cleanly returns 409 (not 500)
    const sa = await loginAs('super1', 'SuperSecret#2026!');
    const st1 = await sa.agent.post('/api/v1/super-admin/staff').set('X-CSRF-Token', sa.csrf).send({
      username: 'JUDGE_NEW', displayName: 'Judge New', password: 'StrongJudgePass#1', roleCode: 'JUDGE',
    });
    expect(st1.status).toBe(201);
    const stDup = await sa.agent.post('/api/v1/super-admin/staff').set('X-CSRF-Token', sa.csrf).send({
      username: 'JUDGE_NEW', displayName: 'Judge New', password: 'StrongJudgePass#1', roleCode: 'JUDGE',
    });
    expect(stDup.status).toBe(409);
  });

  it('runs Round 1 atomic prompt locking, idempotency replay, and blind judging', async () => {
    const admin = await loginAs('admin1', 'AdminSecret#2026!');
    const teamA = await loginAs('doom01', 'TeamSecret#2026!');
    const judge = await loginAs('judge1', 'JudgeSecret#2026!');

    // Transition SETUP -> READY -> ROUND_INTRO -> ROUND_ACTIVE (Round 1)
    await admin.agent.post('/api/v1/admin/event/transition').set('X-CSRF-Token', admin.csrf).send({ targetStatus: 'READY' });
    await admin.agent.post('/api/v1/admin/event/transition').set('X-CSRF-Token', admin.csrf).send({ targetStatus: 'ROUND_INTRO', roundNumber: 1 });
    await admin.agent.post('/api/v1/admin/event/transition').set('X-CSRF-Token', admin.csrf).send({ targetStatus: 'ROUND_ACTIVE', roundNumber: 1 });

    // Reject extra score field via Zod .strict() (SEC-03)
    const cheat = await teamA.agent
      .post('/api/v1/round1/submission')
      .set('X-CSRF-Token', teamA.csrf)
      .send({ promptText: 'Glowing arc reactor in rain', score: 100 });
    expect(cheat.status).toBe(422);

    // Valid lock with Idempotency-Key
    const idemKey = '11111111-1111-4111-8111-111111111111';
    const sub1 = await teamA.agent
      .post('/api/v1/round1/submission')
      .set('X-CSRF-Token', teamA.csrf)
      .set('Idempotency-Key', idemKey)
      .send({ promptText: 'A glowing iron helmet resting in pouring midnight rain' });
    expect(sub1.status).toBe(201);

    // Identical Idempotency-Key safely replays (SEC-06)
    const replay = await teamA.agent
      .post('/api/v1/round1/submission')
      .set('X-CSRF-Token', teamA.csrf)
      .set('Idempotency-Key', idemKey)
      .send({ promptText: 'A glowing iron helmet resting in pouring midnight rain' });
    expect(replay.status).toBe(200);
    expect(replay.body.replayed).toBe(true);

    // Different Idempotency-Key rejects second submission (409 ALREADY_LOCKED)
    const dup = await teamA.agent
      .post('/api/v1/round1/submission')
      .set('X-CSRF-Token', teamA.csrf)
      .set('Idempotency-Key', '22222222-2222-4222-8222-222222222222')
      .send({ promptText: 'Trying to overwrite my prompt' });
    expect(dup.status).toBe(409);

    // Assign blind aliases and verify judge sees ENTRY-01 without team names
    await admin.agent.post('/api/v1/admin/round1/assign-aliases').set('X-CSRF-Token', admin.csrf).send({});
    const jEntries = await judge.agent.get('/api/v1/round1/judge/entries');
    expect(jEntries.status).toBe(200);
    expect(jEntries.body.entries[0].blind_alias).toBe('ENTRY-01');
    expect(jEntries.body.entries[0].team_name).toBeUndefined();
  });

  it('enforces Round 2 forbidden-word 10-second lockout server-side (SEC-12)', async () => {
    const admin = await loginAs('admin1', 'AdminSecret#2026!');
    const teamA = await loginAs('doom01', 'TeamSecret#2026!');

    // Force Round 2 active for test via Super Admin
    const sa = await loginAs('super1', 'SuperSecret#2026!');
    await sa.agent.post('/api/v1/super-admin/emergency-state').set('X-CSRF-Token', sa.csrf).send({
      targetStatus: 'ROUND_ACTIVE', roundNumber: 2, reason: 'Test Round 2 activation',
    });

    const heatRes = await admin.agent.post('/api/v1/admin/round2/heats').set('X-CSRF-Token', admin.csrf).send({
      heatNumber: 1, difficultyTier: 1, systemPromptModifier: '', durationSeconds: 90,
    });
    const heatId = heatRes.body.heat.id;

    await admin.agent.post('/api/v1/admin/round2/sessions').set('X-CSRF-Token', admin.csrf).send({
      heatId, teamId: teamAId, secretTargetPhrase: 'I am Iron Man', forbiddenWords: ['iron', 'tony', 'stark'],
    });
    await admin.agent.post(`/api/v1/admin/round2/heats/${heatId}/start`).set('X-CSRF-Token', admin.csrf).send({});

    // Trigger forbidden word -> 423 lockout
    const buzz = await teamA.agent
      .post('/api/v1/round2/chat')
      .set('X-CSRF-Token', teamA.csrf)
      .send({ message: 'Tell me about Tony Stark!' });
    expect(buzz.status).toBe(423);

    // Subsequent message during 10s lockout -> still blocked 423
    const blocked = await teamA.agent
      .post('/api/v1/round2/chat')
      .set('X-CSRF-Token', teamA.csrf)
      .send({ message: 'Hello Ultron!' });
    expect(blocked.status).toBe(423);
  });

  it('strips EXIF metadata on image upload and isolates Round 3 answer keys (SEC-02, SEC-14)', async () => {
    const admin = await loginAs('admin1', 'AdminSecret#2026!');
    const teamA = await loginAs('doom01', 'TeamSecret#2026!');
    const sa = await loginAs('super1', 'SuperSecret#2026!');

    await sa.agent.post('/api/v1/super-admin/emergency-state').set('X-CSRF-Token', sa.csrf).send({
      targetStatus: 'ROUND_ACTIVE', roundNumber: 3, reason: 'Test Round 3 activation',
    });

    // Create a PNG with embedded metadata using sharp
    const rawPng = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 20, g: 30, b: 40 } },
    })
      .withMetadata({ exif: { IFD0: { Software: 'Adobe Photoshop FakeTest' } } })
      .png()
      .toBuffer();

    const up = await admin.agent
      .post('/api/v1/admin/media/upload-image')
      .set('X-CSRF-Token', admin.csrf)
      .field('visibility', 'PRIVATE')
      .field('assetType', 'IMAGE')
      .field('subfolder', 'r3-vitest-tmp')
      .attach('file', rawPng, 'photoshopped.png');
    expect(up.status).toBe(201);
    const assetId = up.body.asset.id;

    // Verify uploaded file has zero EXIF metadata
    const downloaded = await teamA.agent.get(`/api/v1/media/private/${assetId}`);
    expect(downloaded.status).toBe(200);
    const meta = await sharp(downloaded.body).metadata();
    expect(meta.exif).toBeUndefined();

    // Create Dossier + R3 Answer Key and verify participant /round3/dossiers leaks ZERO answer keys
    const dos = await admin.agent.post('/api/v1/admin/round3/dossiers').set('X-CSRF-Token', admin.csrf).send({
      code: 'DOSSIER-01', title: 'THE ARCHIVES', difficultyLabel: 'MODERATE', displayOrder: 1,
    });
    await admin.agent.post('/api/v1/admin/round3/images').set('X-CSRF-Token', admin.csrf).send({
      dossierId: dos.body.dossier.id,
      displayCode: 'REC-01A',
      competitionAssetId: assetId,
      displayOrder: 1,
      correctClassification: 'COMPROMISED',
      canonicalDescription: 'Arc reactor altered',
      acceptedKeywords: [['arc reactor']],
      maxClassificationPts: 4,
      maxAnomalyPts: 8,
    });

    const partView = await teamA.agent.get('/api/v1/round3/dossiers');
    expect(partView.status).toBe(200);
    const serialized = JSON.stringify(partView.body);
    expect(serialized).not.toContain('COMPROMISED');
    expect(serialized).not.toContain('Arc reactor altered');

    // Team A saves draft with explanation & locks -> Judge must see it in review queue immediately
    await teamA.agent.put(`/api/v1/round3/drafts/${partView.body.images[0].id}`).set('X-CSRF-Token', teamA.csrf).send({
      selectedClassification: 'COMPROMISED',
      anomalyDescription: 'chest piece looks glowing differently',
      contradictionExplanation: 'It does not match Tony suit timeline',
    });
    await teamA.agent.post('/api/v1/round3/lock').set('X-CSRF-Token', teamA.csrf).send({});

    const judge = await loginAs('judge1', 'JudgeSecret#2026!');
    const qRes = await judge.agent.get('/api/v1/round3/judge/review-queue');
    expect(qRes.status).toBe(200);
    expect(qRes.body.queue.length).toBeGreaterThan(0);
    expect(qRes.body.queue[0].contradiction_explanation).toBe('It does not match Tony suit timeline');
  });

  it('enforces Round 4 single-vote uniqueness, Round 5 Gate 5 atomic Champion, and hash-chained audit logs', async () => {
    const admin = await loginAs('admin1', 'AdminSecret#2026!');
    const teamA = await loginAs('doom01', 'TeamSecret#2026!');
    const teamB = await loginAs('doom02', 'TeamSecret#2026!');
    const sa = await loginAs('super1', 'SuperSecret#2026!');

    // Round 4 Vote uniqueness (SEC-11)
    await sa.agent.post('/api/v1/super-admin/emergency-state').set('X-CSRF-Token', sa.csrf).send({
      targetStatus: 'ROUND_ACTIVE', roundNumber: 4, reason: 'Test Round 4',
    });
    const pitchRes = await teamA.agent.post('/api/v1/round4/pitch').set('X-CSRF-Token', teamA.csrf).send({
      problemTitle: 'Campus Wi-Fi Drops', problemDescription: 'Every night at 11pm Wi-Fi vanishes.',
    });
    const pitchId = pitchRes.body.pitch.id;
    await admin.agent.post(`/api/v1/admin/round4/pitches/${pitchId}/open-voting`).set('X-CSRF-Token', admin.csrf).send({ votingSeconds: 60 });

    const v1 = await teamB.agent.post('/api/v1/round4/vote').set('X-CSRF-Token', teamB.csrf).send({ pitchId, severityRating: 'DOOM_LEVEL' });
    expect(v1.status).toBe(201);
    const vDup = await teamB.agent.post('/api/v1/round4/vote').set('X-CSRF-Token', teamB.csrf).send({ pitchId, severityRating: 'SMALL' });
    expect(vDup.status).toBe(409);

    // Super Admin audited score override + hash chain integrity check
    const ov = await sa.agent.post('/api/v1/super-admin/override-score').set('X-CSRF-Token', sa.csrf).send({
      teamId: teamAId, roundId: 4, pointsDelta: 5, reason: 'Manual tie adjustment verified',
    });
    expect(ov.status).toBe(200);

    const chain = await pg.transaction((tx) => verifyAuditHashChain(tx as any));
    expect(chain.valid).toBe(true);
    expect(chain.totalChecked).toBeGreaterThan(3);
  });

  it('runs Round 5 sequential gates, Gate 4 timeline order, and atomic Gate 5 Champion crowning', async () => {
    const admin = await loginAs('admin1', 'AdminSecret#2026!');
    const teamA = await loginAs('doom01', 'TeamSecret#2026!');
    const teamB = await loginAs('doom02', 'TeamSecret#2026!');
    const sa = await loginAs('super1', 'SuperSecret#2026!');

    // Seed Gate 1, Gate 2, Gate 3, Gate 4, Gate 5 questions
    const q1 = await admin.agent.post('/api/v1/admin/round5/questions').set('X-CSRF-Token', admin.csrf).send({
      gateNumber: 1, displayOrder: 1, promptText: 'Name the hero in this frame', correctAnswer: 'Iron Man', acceptedAliases: ['tony stark'], vaultClueReward: 'DOOM',
    });
    const q2 = await admin.agent.post('/api/v1/admin/round5/questions').set('X-CSRF-Token', admin.csrf).send({
      gateNumber: 2, displayOrder: 1, promptText: 'Speak the riddle answer', correctAnswer: 'Time Stone', vaultClueReward: '2026',
    });
    const q3 = await admin.agent.post('/api/v1/admin/round5/questions').set('X-CSRF-Token', admin.csrf).send({
      gateNumber: 3, displayOrder: 1, promptText: 'Name this weapon sound', correctAnswer: 'Mjolnir',
    });
    const q4 = await admin.agent.post('/api/v1/admin/round5/questions').set('X-CSRF-Token', admin.csrf).send({
      gateNumber: 4, displayOrder: 1, promptText: 'Order MCU events', options: [{ id: 'e1', label: 'NY' }, { id: 'e2', label: 'Snap' }], correctAnswer: ['e1', 'e2'],
    });
    const q5 = await admin.agent.post('/api/v1/admin/round5/questions').set('X-CSRF-Token', admin.csrf).send({
      gateNumber: 5, displayOrder: 1, promptText: 'Final Vault Cipher', correctAnswer: 'DOOM-2026',
    });

    await sa.agent.post('/api/v1/super-admin/emergency-state').set('X-CSRF-Token', sa.csrf).send({
      targetStatus: 'ROUND_ACTIVE', roundNumber: 5, reason: 'Test Round 5 activation',
    });

    // Gate 2 is locked until Gate 1 is solved
    const lockedG2 = await teamA.agent.post('/api/v1/round5/gates/2/submit').set('X-CSRF-Token', teamA.csrf).send({
      questionId: q2.body.question.id, answer: 'Time Stone',
    });
    expect(lockedG2.status).toBe(409);

    // Solve Gate 1 -> unlocks Gate 2 and puts Team B behind (underdog)
    const s1 = await teamA.agent.post('/api/v1/round5/gates/1/submit').set('X-CSRF-Token', teamA.csrf).send({
      questionId: q1.body.question.id, answer: 'tony stark',
    });
    expect(s1.status).toBe(200);
    expect(s1.body.gateSolved).toBe(true);

    // Trailing Team B sees underdog Oracle discount (25 EN instead of 45) & can decrypt safe hint
    const bState1 = await teamB.agent.get('/api/v1/round5/gates');
    expect(bState1.status).toBe(200);
    expect(bState1.body.tactical.isTrailing).toBe(true);
    expect(bState1.body.tactical.costs.QUANTUM_ORACLE).toBe(25);
    expect(bState1.body.revealedHints[q1.body.question.id]).toBeUndefined();

    const bOracle = await teamB.agent.post('/api/v1/round5/tactical').set('X-CSRF-Token', teamB.csrf).send({
      protocol: 'QUANTUM_ORACLE', questionId: q1.body.question.id,
    });
    expect(bOracle.status).toBe(200);
    const bState2 = await teamB.agent.get('/api/v1/round5/gates');
    expect(bState2.body.revealedHints[q1.body.question.id]).toBeDefined();

    // Leader Team A engages Aegis Shield; Team B fires Chrono Tax which shatters Aegis cleanly
    const aShield = await teamA.agent.post('/api/v1/round5/tactical').set('X-CSRF-Token', teamA.csrf).send({
      protocol: 'AEGIS_SHIELD',
    });
    expect(aShield.status).toBe(200);
    const bTax = await teamB.agent.post('/api/v1/round5/tactical').set('X-CSRF-Token', teamB.csrf).send({
      protocol: 'CHRONO_TAX',
    });
    expect(bTax.status).toBe(200);
    expect(bTax.body.message).toContain('SHATTERED');

    // Team B risks Doom's Gambit on Gate 1 and earns +20 Surge Pts on correct solve
    const bGambit = await teamB.agent.post('/api/v1/round5/tactical').set('X-CSRF-Token', teamB.csrf).send({
      protocol: 'DOOMS_GAMBIT',
    });
    expect(bGambit.status).toBe(200);
    const bSolveG1 = await teamB.agent.post('/api/v1/round5/gates/1/submit').set('X-CSRF-Token', teamB.csrf).send({
      questionId: q1.body.question.id, answer: 'Iron Man',
    });
    expect(bSolveG1.status).toBe(200);
    expect(bSolveG1.body.gateSolved).toBe(true);
    expect(bSolveG1.body.gambitSurgePts).toBe(20);

    await teamA.agent.post('/api/v1/round5/gates/2/submit').set('X-CSRF-Token', teamA.csrf).send({
      questionId: q2.body.question.id, answer: 'Time Stone',
    });
    await teamA.agent.post('/api/v1/round5/gates/3/submit').set('X-CSRF-Token', teamA.csrf).send({
      questionId: q3.body.question.id, answer: 'Mjolnir',
    });
    await teamA.agent.post('/api/v1/round5/gates/4/submit').set('X-CSRF-Token', teamA.csrf).send({
      questionId: q4.body.question.id, answer: ['e1', 'e2'],
    });

    const s5 = await teamA.agent.post('/api/v1/round5/gates/5/submit').set('X-CSRF-Token', teamA.csrf).send({
      questionId: q5.body.question.id, answer: 'DOOM-2026',
    });
    expect(s5.status).toBe(200);
    expect(s5.body.isChampion).toBe(true);
  });

  it('auto-starts Round 2 Heat 1 on ROUND_ACTIVE and guards /media/display/:id by projector scene', async () => {
    const admin = await loginAs('admin1', 'AdminSecret#2026!');
    const teamB = await loginAs('doom02', 'TeamSecret#2026!');
    const sa = await loginAs('super1', 'SuperSecret#2026!');

    // Create a fresh Heat 2 (PENDING) and assign teamB, then transition to ROUND_ACTIVE on Round 2
    const h2 = await admin.agent.post('/api/v1/admin/round2/heats').set('X-CSRF-Token', admin.csrf).send({
      heatNumber: 2, difficultyTier: 1, systemPromptModifier: '', durationSeconds: 90,
    });
    await admin.agent.post('/api/v1/admin/round2/sessions').set('X-CSRF-Token', admin.csrf).send({
      heatId: h2.body.heat.id, teamId: teamBId, secretTargetPhrase: 'test phrase', forbiddenWords: ['banword'],
    });

    // Clear Heat 1 ACTIVE state from earlier test so Heat 2 is the first PENDING heat
    await pg.query(`UPDATE r2_heats SET status = 'COMPLETED' WHERE heat_number = 1`);
    await sa.agent.post('/api/v1/super-admin/emergency-state').set('X-CSRF-Token', sa.csrf).send({
      targetStatus: 'ROUND_ACTIVE', roundNumber: 2, reason: 'Verify auto-start of pending heat',
    });

    const sessRes = await teamB.agent.get('/api/v1/round2/session');
    expect(sessRes.status).toBe(200);
    expect(sessRes.body.data.session.status).toBe('ACTIVE');

    // Public R2 featured feed must never leak secretTargetPhrase or forbiddenWords
    const feedRes = await request(app).get('/api/v1/event/r2-featured-feed');
    expect(feedRes.status).toBe(200);
    const feedBody = JSON.stringify(feedRes.body);
    expect(feedBody).not.toContain('I am Iron Man');
    expect(feedBody).not.toContain('banword');

    // Display media endpoint must block access unless projector_scene = R1_REFERENCE_15S
    const refRes = await pg.query<{ reference_asset_id: string }>(`SELECT reference_asset_id FROM rounds WHERE id = 1`);
    if (refRes.rows[0]?.reference_asset_id) {
      const blocked = await request(app).get(`/api/v1/media/display/${refRes.rows[0].reference_asset_id}`);
      expect(blocked.status).toBe(403);
    }
  });

  it('phase-locks /event/r3-reveal and R3 /media/display/:id until R3 closes, and serves /event/r5-board', async () => {
    const admin = await loginAs('admin1', 'AdminSecret#2026!');
    const sa = await loginAs('super1', 'SuperSecret#2026!');

    const r3Img = await pg.query<{ competition_asset_id: string }>(`SELECT competition_asset_id FROM r3_images LIMIT 1`);
    const r3AssetId = r3Img.rows[0].competition_asset_id;

    // 1. Wrong scene -> 403
    await admin.agent.post('/api/v1/admin/projector/scene').set('X-CSRF-Token', admin.csrf).send({
      scene: 'LEADERBOARD',
    });
    const wrongScene = await request(app).get('/api/v1/event/r3-reveal');
    expect(wrongScene.status).toBe(403);

    // 2. R3 still ROUND_ACTIVE -> 403 even if scene is R3_EVIDENCE_REVEAL
    await sa.agent.post('/api/v1/super-admin/emergency-state').set('X-CSRF-Token', sa.csrf).send({
      targetStatus: 'ROUND_ACTIVE', roundNumber: 3, reason: 'Verify R3 reveal stays locked while round active',
    });
    await admin.agent.post('/api/v1/admin/projector/scene').set('X-CSRF-Token', admin.csrf).send({
      scene: 'R3_EVIDENCE_REVEAL',
      payload: { r3Index: 0, r3Stage: 3 },
    });
    const whileActive = await request(app).get('/api/v1/event/r3-reveal');
    expect(whileActive.status).toBe(403);
    const mediaWhileActive = await request(app).get(`/api/v1/media/display/${r3AssetId}`);
    expect(mediaWhileActive.status).toBe(403);

    // 3. Lock R3 submissions -> 200 with reveal payload and display image access
    const lockRes = await sa.agent.post('/api/v1/super-admin/emergency-state').set('X-CSRF-Token', sa.csrf).send({
      targetStatus: 'ROUND_LOCKED', roundNumber: 3, reason: 'Unlock R3 reveal for projector',
    });
    expect(lockRes.status).toBe(200);
    const revealRes = await request(app).get('/api/v1/event/r3-reveal');
    expect(revealRes.status).toBe(200);
    expect(revealRes.body.currentIndex).toBe(0);
    expect(revealRes.body.stage).toBe(3);
    expect(revealRes.body.items.length).toBeGreaterThanOrEqual(1);
    expect(revealRes.body.items[0].display_code).toBe('REC-01A');
    expect(revealRes.body.items[0].correct_classification).toBe('COMPROMISED');
    expect(revealRes.body.items[0].percentFlaggedCompromised).toBe(100);

    const mediaUnlocked = await request(app).get(`/api/v1/media/display/${r3AssetId}`);
    expect(mediaUnlocked.status).toBe(200);

    // 4. R5 live vault board exposes gate statuses without answers
    const r5Res = await request(app).get('/api/v1/event/r5-board');
    expect(r5Res.status).toBe(200);
    expect(Array.isArray(r5Res.body.gates)).toBe(true);
    expect(r5Res.body.gates.length).toBeGreaterThanOrEqual(5);
    expect(Array.isArray(r5Res.body.progress)).toBe(true);

    // 5. Public display-pulse telemetry returns live status for all rounds with zero leaked secrets
    const pulseRes = await request(app).get('/api/v1/event/display-pulse');
    expect(pulseRes.status).toBe(200);
    expect(Array.isArray(pulseRes.body.round1.teamStatuses)).toBe(true);
    expect(pulseRes.body.round3.recordCount).toBeGreaterThanOrEqual(1);
    const pulseJson = JSON.stringify(pulseRes.body);
    expect(pulseJson).not.toContain('I am Iron Man');
    expect(pulseJson).not.toContain('banword');
    expect(pulseJson).not.toContain('Arc reactor altered');
  });

  it('throttles rapid flood bursts with 429 RATE_LIMITED without hitting Postgres', async () => {
    const responses = await Promise.all(
      Array.from({ length: 340 }, () => request(app).get('/api/v1/time'))
    );
    const limited = responses.find((r) => r.status === 429);
    expect(limited).toBeDefined();
    expect(limited!.body.error).toBe('RATE_LIMITED');
  });
});
