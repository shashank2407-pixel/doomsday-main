import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import sharp from 'sharp';
import { PGlite } from '@electric-sql/pglite';
import { setTestDbExecutor } from '../../backend/src/db/pool';
import { createApp } from '../../backend/src/app';
import { hashPassword } from '../../backend/src/services/shared/authService';
import { invalidateSnapshotCache } from '../../backend/src/services/shared/stateMachineService';
import { env } from '../../backend/src/config/env';

let pg: PGlite;
let app: ReturnType<typeof createApp>;
let uploadDir: string;
let originalUploadRoot: string;

async function loginAs(username: string, password: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/login').send({ username, password });
  return { res, agent, csrf: res.body?.csrfToken as string, user: res.body?.user };
}

async function makePng(r: number, g: number, b: number): Promise<Buffer> {
  return sharp({
    create: { width: 120, height: 120, channels: 3, background: { r, g, b } },
  })
    .png()
    .toBuffer();
}

describe('Rounds 1, 3, 4 & 5 Critical Fixes & Enhancements Verification', () => {
  const teamIds: string[] = [];

  beforeAll(async () => {
    uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doomsday_enh1345_'));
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
      hashPassword('SuperEnh#2026!'),
      hashPassword('AdminEnh#2026!'),
      hashPassword('JudgeEnh#2026!'),
      hashPassword('SquadEnh#2026!'),
    ]);

    await pg.query(
      `INSERT INTO users (username, password_hash, role_code, display_name)
       VALUES ('enh_super', $1, 'SUPER_ADMIN', 'Director Fury'),
              ('enh_admin', $2, 'ADMIN', 'Maria Hill'),
              ('enh_judge', $3, 'JUDGE', 'Judge Strange')`,
      [saHash, admHash, jHash]
    );

    // 2 ACTIVE teams + 1 ELIMINATED_MULTIVERSE team to test participating-team detection strictly
    const specs = [
      { code: 'ENH-01', name: 'Alpha Vanguard', uname: 'enh_sq1', status: 'ACTIVE' },
      { code: 'ENH-02', name: 'Beta Sentinels', uname: 'enh_sq2', status: 'ACTIVE' },
      { code: 'ENH-03', name: 'Multiverse Spectators', uname: 'enh_sq3', status: 'ELIMINATED_MULTIVERSE' },
    ];
    for (const s of specs) {
      const t = await pg.query<{ id: string }>(
        `INSERT INTO teams (team_code, team_name, status, is_checked_in) VALUES ($1, $2, $3, TRUE) RETURNING id`,
        [s.code, s.name, s.status]
      );
      teamIds.push(t.rows[0].id);
      const u = await pg.query<{ id: string }>(
        `INSERT INTO users (username, password_hash, role_code, team_id, display_name, api_onboarding_completed, api_key_status)
         VALUES ($1, $2, 'TEAM', $3, $4, TRUE, 'VERIFIED') RETURNING id`,
        [s.uname, teamHash, t.rows[0].id, `${s.name} Lead`]
      );
      await pg.query(`UPDATE teams SET designated_submitter_user_id = $1 WHERE id = $2`, [u.rows[0].id, t.rows[0].id]);
    }

    app = createApp();
  });

  afterAll(async () => {
    try {
      await pg?.close();
    } catch {
      // ignore close
    }
    (env as any).UPLOAD_ROOT = originalUploadRoot;
    fs.rmSync(uploadDir, { recursive: true, force: true });
  });

  it('Feature 1 (Round 1): Enforces 15-second reference display window independent of 5-minute prompt timer and refreshes', async () => {
    const admin = await loginAs('enh_admin', 'AdminEnh#2026!');
    const sa = await loginAs('enh_super', 'SuperEnh#2026!');

    // Bind curated reference scene & verify 15s default from migration 017
    const curRes = await admin.agent
      .post('/api/v1/admin/round1/use-curated-scene')
      .set('X-CSRF-Token', admin.csrf)
      .send({ sceneId: 'rooftop' });
    expect(curRes.status).toBe(200);
    const refAssetId = curRes.body.referenceAssetId as string;
    expect(refAssetId).toBeTruthy();

    const startR1 = await sa.agent
      .post('/api/v1/super-admin/emergency-state')
      .set('X-CSRF-Token', sa.csrf)
      .send({ targetStatus: 'ROUND_ACTIVE', roundNumber: 1, reason: 'Start Round 1 Timer Test' });
    expect(startR1.status).toBe(200);

    // Within 0..15s window: multiple display clients receive isReferenceVisibleNow=true and 200 OK image
    const [dispSnap1, dispSnap2, dispImg1, dispImg2] = await Promise.all([
      request(app).get('/api/v1/event/state'),
      request(app).get('/api/v1/event/state'),
      request(app).get(`/api/v1/media/display/${refAssetId}`),
      request(app).get(`/api/v1/media/display/${refAssetId}`),
    ]);
    expect(dispSnap1.status).toBe(200);
    expect(dispSnap1.body.round1Schedule.observationSeconds).toBe(15);
    expect(dispSnap1.body.round1Schedule.slotDurationSeconds).toBe(300);
    expect(dispSnap1.body.round1Schedule.isReferenceVisibleNow).toBe(true);
    expect(dispSnap1.body.round1Schedule.referenceRemainingSeconds).toBeGreaterThan(0);
    expect(dispSnap1.body.round1Schedule.referenceRemainingSeconds).toBeLessThanOrEqual(15);
    expect(dispSnap2.body.round1Schedule.activeSlotNumber).toBe(dispSnap1.body.round1Schedule.activeSlotNumber);
    expect(dispImg1.status).toBe(200);
    expect(dispImg2.status).toBe(200);

    // Simulate 20 seconds elapsed into Slot 1 (server-authoritative time, page refresh cannot restart 15s)
    const totalSec = Number(dispSnap1.body.round1Schedule.totalDurationSeconds);
    const pastClosesAt = new Date(Date.now() + (totalSec - 20) * 1000).toISOString();
    const pastStartedAt = Date.now() - 20_000;
    await pg.query(`UPDATE rounds SET closes_at = $1 WHERE id = 1`, [pastClosesAt]);
    await pg.query(
      `UPDATE event_state
          SET projector_payload_json = COALESCE(projector_payload_json, '{}'::jsonb) || jsonb_build_object('r1RevealStartedAtMs', $1::bigint)
        WHERE id = 1`,
      [pastStartedAt]
    );
    invalidateSnapshotCache();

    const [afterRefresh1, afterRefresh2, lockedDisplayImg] = await Promise.all([
      request(app).get('/api/v1/event/state'),
      request(app).get('/api/v1/event/state'),
      request(app).get(`/api/v1/media/display/${refAssetId}`),
    ]);
    expect(afterRefresh1.body.round1Schedule.activeSlotNumber).toBe(1);
    expect(afterRefresh1.body.round1Schedule.isReferenceVisibleNow).toBe(false);
    expect(afterRefresh1.body.round1Schedule.referenceRemainingSeconds).toBe(0);
    expect(afterRefresh1.body.round1Schedule.slotRemainingSeconds).toBeGreaterThan(250);
    expect(afterRefresh2.body.round1Schedule.isReferenceVisibleNow).toBe(false);
    expect(lockedDisplayImg.status).toBe(403);
    expect(lockedDisplayImg.body.error).toBe('DISPLAY_MEDIA_LOCKED');
  });

  it('Feature 2 (Round 3): Restores full Case 1 technical explanation viewing & 0-25 judge mark saving/editing', async () => {
    const sa = await loginAs('enh_super', 'SuperEnh#2026!');
    const sq1 = await loginAs('enh_sq1', 'SquadEnh#2026!');
    const judge = await loginAs('enh_judge', 'JudgeEnh#2026!');

    const startR3 = await sa.agent
      .post('/api/v1/super-admin/emergency-state')
      .set('X-CSRF-Token', sa.csrf)
      .send({ targetStatus: 'ROUND_ACTIVE', roundNumber: 3, reason: 'Start Round 3 Judging Test' });
    expect(startR3.status).toBe(200);

    const wsRes = await sq1.agent.get('/api/v1/round3/bureau/workspace');
    expect(wsRes.status).toBe(200);

    const expectedTechExpl =
      'The hangar roof truss shadow falls southwest while the foreground canister shadow angles east-northeast, proving dual-light compositing, and the gantry badge stamp reads CHK-9B42 instead of authentic Hangar Alpha.';

    const saveC1 = await sq1.agent
      .put('/api/v1/round3/bureau/workspace/case1')
      .set('X-CSRF-Token', sq1.csrf)
      .send({
        expectedVersion: 1,
        data: {
          tampered: true,
          suspectRegion: 'ROOF_REFLECTION_CANISTER',
          claimVerdict: 'AUTHENTIC',
          technicalExplanation: expectedTechExpl,
        },
      });
    expect(saveC1.status).toBe(200);

    const lockRes = await sq1.agent
      .post('/api/v1/round3/bureau/submit')
      .set('X-CSRF-Token', sq1.csrf)
      .set('Idempotency-Key', 'enh-r3-lock-01')
      .send({ confirmSubmission: true });
    expect([200, 201]).toContain(lockRes.status);

    // Judge queue shows team as NOT_EVALUATED + explanation preview even before any AI grading
    const queueRes = await judge.agent.get('/api/v1/round3/judge/bureau/submissions');
    expect(queueRes.status).toBe(200);
    const sq1Item = queueRes.body.submissions.find((s: any) => s.teamId === teamIds[0]);
    expect(sq1Item).toBeTruthy();
    expect(sq1Item.hasTechnicalExplanation).toBe(true);
    expect(sq1Item.evaluationStatus).toBe('NOT_EVALUATED');

    // Judge detail exposes full Case 1 technical explanation, ideal reference, and evidence assets
    const detailRes = await judge.agent.get(`/api/v1/round3/judge/bureau/submissions/${sq1Item.submissionId}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.submission.case1TechnicalExplanation).toBe(expectedTechExpl);
    expect(detailRes.body.submission.case1IdealExplanation).toBeTruthy();
    expect(Array.isArray(detailRes.body.submission.case1EvidenceAssets)).toBe(true);
    expect(detailRes.body.submission.case1EvidenceAssets.length).toBeGreaterThanOrEqual(2);

    // Marks above 25 are rejected cleanly
    const overMax = await judge.agent
      .post(`/api/v1/round3/judge/bureau/submissions/${sq1Item.submissionId}/score`)
      .set('X-CSRF-Token', judge.csrf)
      .send({
        expectedJudgeVersion: detailRes.body.submission.judgeVersion,
        freeTextScores: { c1_explanation: 26 },
        judgeComments: 'Invalid score test',
      });
    expect([400, 422]).toContain(overMax.status);

    // Assign 22.5 / 25 marks and confirm persistence
    const saveGrade1 = await judge.agent
      .post(`/api/v1/round3/judge/bureau/submissions/${sq1Item.submissionId}/score`)
      .set('X-CSRF-Token', judge.csrf)
      .send({
        expectedJudgeVersion: detailRes.body.submission.judgeVersion,
        freeTextScores: { c1_explanation: 22.5 },
        judgeComments: 'Clear dual-light inconsistency and emblem discrepancy.',
      });
    expect(saveGrade1.status).toBe(200);
    expect(Number(saveGrade1.body.submission.final_total_score)).toBe(22.5);

    const queueAfterGrade = await judge.agent.get('/api/v1/round3/judge/bureau/submissions');
    const gradedItem = queueAfterGrade.body.submissions.find((s: any) => s.teamId === teamIds[0]);
    expect(gradedItem.evaluationStatus).toBe('EVALUATED');
    expect(Number(gradedItem.case1JudgeScore)).toBe(22.5);

    // Edit marks -> requires audit overrideReason and updates cleanly
    const editGrade2 = await judge.agent
      .post(`/api/v1/round3/judge/bureau/submissions/${sq1Item.submissionId}/score`)
      .set('X-CSRF-Token', judge.csrf)
      .send({
        expectedJudgeVersion: saveGrade1.body.submission.judge_version,
        freeTextScores: { c1_explanation: 24 },
        judgeComments: 'Updated after second calibration review.',
        overrideReason: 'Moderated technical explanation depth upwards by 1.5 pts.',
      });
    expect(editGrade2.status).toBe(200);
    expect(Number(editGrade2.body.submission.final_total_score)).toBe(24);
  });

  it('Feature 3 (Round 4): Detects active team count, validates/limits portraits, handles discrepancies, prevents duplicate villains, and gates reveal', async () => {
    const admin = await loginAs('enh_admin', 'AdminEnh#2026!');
    const sq1 = await loginAs('enh_sq1', 'SquadEnh#2026!');
    const sq2 = await loginAs('enh_sq2', 'SquadEnh#2026!');
    const judge = await loginAs('enh_judge', 'JudgeEnh#2026!');

    // 1. Detects 2 ACTIVE teams (NOT the ELIMINATED_MULTIVERSE team)
    const ov0 = await admin.agent.get('/api/v1/admin/round4/villains');
    expect(ov0.status).toBe(200);
    expect(ov0.body.participatingTeamCount).toBe(2);
    expect(ov0.body.remainingToUpload).toBe(2);
    expect(ov0.body.canFinalize).toBe(false);
    expect(Array.isArray(ov0.body.curatedPresets)).toBe(true);
    expect(ov0.body.curatedPresets.length).toBeGreaterThanOrEqual(10);

    const pngA = await makePng(210, 40, 60);
    const pngB = await makePng(30, 140, 220);
    const pngC = await makePng(16, 185, 129);

    // Rejects invalid format
    const badMime = await admin.agent
      .post('/api/v1/admin/round4/villains/portraits')
      .set('X-CSRF-Token', admin.csrf)
      .field('villainName', 'Thanos')
      .attach('file', Buffer.from('not-an-image'), { filename: 'bad.txt', contentType: 'text/plain' });
    expect([400, 415]).toContain(badMime.status);

    // Rejects > 5MB portrait
    const oversized = await admin.agent
      .post('/api/v1/admin/round4/villains/portraits')
      .set('X-CSRF-Token', admin.csrf)
      .field('villainName', 'Thanos')
      .attach('file', Buffer.alloc(5 * 1024 * 1024 + 512, 1), { filename: 'huge.png', contentType: 'image/png' });
    expect(oversized.status).toBe(413);

    // Uploads portrait 1 cleanly
    const up1 = await admin.agent
      .post('/api/v1/admin/round4/villains/portraits')
      .set('X-CSRF-Token', admin.csrf)
      .field('villainName', 'Thanos')
      .field('villainTitle', 'The Mad Titan')
      .attach('file', pngA, { filename: 'thanos.png', contentType: 'image/png' });
    expect(up1.status).toBe(201);
    expect(up1.body.overview.remainingToUpload).toBe(1);
    const portrait1 = up1.body.overview.portraits[0];

    // Rejects duplicate binary upload
    const dupUp = await admin.agent
      .post('/api/v1/admin/round4/villains/portraits')
      .set('X-CSRF-Token', admin.csrf)
      .field('villainName', 'Doctor Doom')
      .attach('file', pngA, { filename: 'dup.png', contentType: 'image/png' });
    expect(dupUp.status).toBe(409);
    expect(dupUp.body.error).toBe('DUPLICATE_PORTRAIT');

    // Uploads portrait 2 cleanly
    const up2 = await admin.agent
      .post('/api/v1/admin/round4/villains/portraits')
      .set('X-CSRF-Token', admin.csrf)
      .field('villainName', 'Doctor Doom')
      .field('villainTitle', 'Sovereign of Latveria')
      .attach('file', pngB, { filename: 'doom.png', contentType: 'image/png' });
    expect(up2.status).toBe(201);
    expect(up2.body.overview.remainingToUpload).toBe(0);
    expect(up2.body.overview.canFinalize).toBe(true);

    // Rejects exceeding participating team count (3rd upload when 2 teams participating)
    const overLimit = await admin.agent
      .post('/api/v1/admin/round4/villains/portraits')
      .set('X-CSRF-Token', admin.csrf)
      .field('villainName', 'Loki')
      .attach('file', pngC, { filename: 'loki.png', contentType: 'image/png' });
    expect(overLimit.status).toBe(409);
    expect(overLimit.body.error).toBe('PORTRAIT_LIMIT_REACHED');

    // Replace existing unfinalized portrait cleanly
    const rep1 = await admin.agent
      .post('/api/v1/admin/round4/villains/portraits')
      .set('X-CSRF-Token', admin.csrf)
      .field('villainName', 'Magneto')
      .field('villainTitle', 'Master of Magnetism')
      .field('replacePortraitId', portrait1.id)
      .attach('file', pngC, { filename: 'magneto.png', contentType: 'image/png' });
    expect(rep1.status).toBe(200);
    expect(rep1.body.overview.portraits.some((p: any) => p.villainName === 'Magneto')).toBe(true);

    // Discrepancy check: temporarily activate team 3 -> backend detects mismatch without discarding portraits
    await pg.query(`UPDATE teams SET status = 'ACTIVE' WHERE id = $1`, [teamIds[2]]);
    const ovDisc = await admin.agent.get('/api/v1/admin/round4/villains');
    expect(ovDisc.body.participatingTeamCount).toBe(3);
    expect(ovDisc.body.portraits.length).toBe(2);
    expect(ovDisc.body.discrepancy.hasDiscrepancy).toBe(true);
    expect(ovDisc.body.canFinalize).toBe(false);

    // Restore team 3 back to spectator status before finalizing
    await pg.query(`UPDATE teams SET status = 'ELIMINATED_MULTIVERSE' WHERE id = $1`, [teamIds[2]]);

    const ovReady = await admin.agent.get('/api/v1/admin/round4/villains');
    const pIds = ovReady.body.portraits.map((p: any) => p.id);

    // Reject duplicate manual assignment unless allowDuplicates is true
    const dupAssign = await admin.agent
      .post('/api/v1/admin/round4/villains/assign')
      .set('X-CSRF-Token', admin.csrf)
      .send({
        mode: 'MANUAL',
        allowDuplicates: false,
        finalize: true,
        assignments: [
          { teamId: teamIds[0], portraitId: pIds[0] },
          { teamId: teamIds[1], portraitId: pIds[0] },
        ],
      });
    expect(dupAssign.status).toBe(409);

    // Perform unique RANDOM assignment + finalize
    const randAssign = await admin.agent
      .post('/api/v1/admin/round4/villains/assign')
      .set('X-CSRF-Token', admin.csrf)
      .send({ mode: 'RANDOM', allowDuplicates: false, finalize: true });
    expect(randAssign.status).toBe(200);
    expect(randAssign.body.assignmentsFinalized).toBe(true);
    expect(randAssign.body.assignments.length).toBe(2);
    expect(new Set(randAssign.body.assignments.map((a: any) => a.portraitId)).size).toBe(2);

    // Pre-reveal access control: participants & judges CANNOT view villain assignments or portrait binary
    const preArena1 = await sq1.agent.get('/api/v1/round4/arena');
    expect(preArena1.status).toBe(200);
    expect(preArena1.body.villainAssignmentsRevealed).toBe(false);
    expect(preArena1.body.myAssignedVillain).toBeNull();
    expect(preArena1.body.assignedVillains).toHaveLength(0);

    const hiddenAssetId = randAssign.body.assignments[0].assetId;
    const preAssetTeam = await sq1.agent.get(`/api/v1/media/private/${hiddenAssetId}`);
    const preAssetJudge = await judge.agent.get(`/api/v1/media/private/${hiddenAssetId}`);
    expect(preAssetTeam.status).toBe(403);
    expect(preAssetJudge.status).toBe(403);

    // Reveal villains cleanly + verify persistence & public display pulse
    const revealRes = await admin.agent
      .post('/api/v1/admin/round4/villains/reveal')
      .set('X-CSRF-Token', admin.csrf);
    expect(revealRes.status).toBe(200);
    expect(revealRes.body.assignmentsRevealed).toBe(true);

    const [postArena1, postArena2, postAssetTeam, pulseRes] = await Promise.all([
      sq1.agent.get('/api/v1/round4/arena'),
      sq2.agent.get('/api/v1/round4/arena'),
      sq1.agent.get(`/api/v1/media/private/${hiddenAssetId}`),
      request(app).get('/api/v1/event/display-pulse'),
    ]);
    expect(postArena1.body.villainAssignmentsRevealed).toBe(true);
    expect(postArena1.body.myAssignedVillain).toBeTruthy();
    expect(postArena2.body.myAssignedVillain).toBeTruthy();
    expect(postArena1.body.myAssignedVillain.villainName).not.toBe(postArena2.body.myAssignedVillain.villainName);
    expect(postAssetTeam.status).toBe(200);
    expect(pulseRes.body.round4?.villainAssignmentsRevealed).toBe(true);
    expect(pulseRes.body.round4?.assignedVillains).toHaveLength(2);
  });

  it('Features 4 & 5 (Round 5): Verifies bypass removal & atomic 4-stage Final Imposter Reveal unlock', async () => {
    const admin = await loginAs('enh_admin', 'AdminEnh#2026!');
    const sa = await loginAs('enh_super', 'SuperEnh#2026!');
    const sq1 = await loginAs('enh_sq1', 'SquadEnh#2026!');
    const sq2 = await loginAs('enh_sq2', 'SquadEnh#2026!');

    // Confirm dropped schema columns & removed bypass config keys
    const colRes = await pg.query(
      `SELECT column_name FROM information_schema.columns
        WHERE (table_name = 'r5_team_progress' AND column_name IN ('bypass_used', 'bypass_reason', 'bypass_at'))
           OR (table_name = 'r5_tactical_state' AND column_name = 'fallback_decrypted_json')`
    );
    expect(colRes.rows).toHaveLength(0);

    const startR5 = await sa.agent
      .post('/api/v1/super-admin/emergency-state')
      .set('X-CSRF-Token', sa.csrf)
      .send({ targetStatus: 'ROUND_ACTIVE', roundNumber: 5, reason: 'Start Round 5 Final Reveal Test' });
    expect(startR5.status).toBe(200);

    // Removed bypass endpoints must return 404
    const [bRes, fRes] = await Promise.all([
      sq1.agent.post('/api/v1/round5/gates/1/bypass').set('X-CSRF-Token', sq1.csrf).send({ confirmBypass: true }),
      sq1.agent.post('/api/v1/round5/fallback/decrypt').set('X-CSRF-Token', sq1.csrf).send({ fragmentId: 'FRAG-01', deductionInput: 'CRIMSON' }),
    ]);
    expect(bRes.status).toBe(404);
    expect(fRes.status).toBe(404);

    // Verify CMS policy endpoint strips bypass keys
    const cmsRes = await admin.agent.get('/api/v1/admin/round5/overhaul/cms');
    expect(cmsRes.status).toBe(200);
    expect(cmsRes.body.round?.config_json?.bypass_attempt_threshold).toBeUndefined();
    expect(cmsRes.body.round?.config_json?.bypass_time_threshold_seconds).toBeUndefined();

    // Load question IDs per gate
    const qRows = (await pg.query(`SELECT id, gate_number, question_role FROM r5_questions WHERE is_active = TRUE AND COALESCE(question_role, 'CORE') = 'CORE'`)).rows;
    const coreQ = new Map<number, string>(qRows.map((q: any) => [Number(q.gate_number), q.id]));

    // Both Squad 1 and Squad 2 reach Chapter 5
    for (const sq of [sq1, sq2]) {
      await sq.agent.post('/api/v1/round5/gates/1/submit').set('X-CSRF-Token', sq.csrf).send({ questionId: coreQ.get(1), answer: 'CRIMSON SCARF' });
      await sq.agent.post('/api/v1/round5/gates/2/submit').set('X-CSRF-Token', sq.csrf).send({ questionId: coreQ.get(2), answer: 'ORLOV' });
      await sq.agent.post('/api/v1/round5/gates/3/submit').set('X-CSRF-Token', sq.csrf).send({ questionId: coreQ.get(3), answer: '417925' });
      await sq.agent.post('/api/v1/round5/gates/4/submit').set('X-CSRF-Token', sq.csrf).send({
        questionId: coreQ.get(4),
        answer: ['EVT-5A', 'EVT-5B', 'EVT-5C', 'EVT-5D', 'EVT-5E', 'EVT-5F'],
      });
    }

    // Wrong Gate 5 answer must NOT unlock reveal or switch projector scene
    const wrongG5 = await sq1.agent
      .post('/api/v1/round5/gates/5/submit')
      .set('X-CSRF-Token', sq1.csrf)
      .send({ questionId: coreQ.get(5), answer: 'char_wrong' });
    expect(wrongG5.status).toBe(200);
    expect(wrongG5.body.correct).toBe(false);
    const snapBefore = await request(app).get('/api/v1/event/state');
    expect(snapBefore.body.event.projector_payload_json?.r5ImposterReveal).toBeUndefined();

    // Correct Gate 5 submission unlocks r5ImposterReveal atomically & triggers CHAMPION_REVEAL
    const win1 = await sq1.agent
      .post('/api/v1/round5/gates/5/submit')
      .set('X-CSRF-Token', sq1.csrf)
      .send({ questionId: coreQ.get(5), answer: 'char_orlov' });
    expect(win1.status).toBe(200);
    expect(win1.body.isChampion).toBe(true);
    expect(win1.body.imposterReveal?.revealId).toBeTruthy();
    expect(win1.body.imposterReveal?.unlockedAtMs).toBeGreaterThan(0);
    expect(win1.body.imposterReveal?.championTeamCode).toBe('ENH-01');
    expect(win1.body.imposterReveal?.imposterName).toContain('Orlov');

    // Duplicate/second team submission cannot overwrite revealId or reset unlockedAtMs
    const win2 = await sq2.agent
      .post('/api/v1/round5/gates/5/submit')
      .set('X-CSRF-Token', sq2.csrf)
      .send({ questionId: coreQ.get(5), answer: 'char_orlov' });
    expect([403, 409]).toContain(win2.status); // Round already completed -> round finalized / blocked!

    const [snapAfter1, snapAfter2, pState1] = await Promise.all([
      request(app).get('/api/v1/event/state'),
      request(app).get('/api/v1/event/state'),
      sq1.agent.get('/api/v1/round5/gates'),
    ]);
    expect(snapAfter1.body.event.projector_scene).toBe('CHAMPION_REVEAL');
    expect(snapAfter1.body.event.projector_payload_json.r5ImposterReveal.revealId).toBe(win1.body.imposterReveal.revealId);
    expect(snapAfter1.body.event.projector_payload_json.r5ImposterReveal.unlockedAtMs).toBe(win1.body.imposterReveal.unlockedAtMs);
    expect(snapAfter2.body.event.projector_payload_json.r5ImposterReveal.unlockedAtMs).toBe(win1.body.imposterReveal.unlockedAtMs);
    expect(pState1.body.imposterReveal?.imposterName).toBe(win1.body.imposterReveal.imposterName);
  });
});
