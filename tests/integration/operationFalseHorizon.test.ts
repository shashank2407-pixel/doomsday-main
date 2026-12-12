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
import { computeRound3LayerADeterministicScores } from '../../backend/src/services/round3BureauService';
import { ensureDefaultRound3DossierArchive } from '../../backend/src/services/round3Service';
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

describe('Round 3 — Operation False Horizon Full Narrative, Media, Security & CMS Verification', () => {
  const teamIds: string[] = [];

  beforeAll(async () => {
    uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doomsday_false_horizon_'));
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
      hashPassword('SuperFH#2026!'),
      hashPassword('AdminFH#2026!'),
      hashPassword('JudgeFH#2026!'),
      hashPassword('SquadFH#2026!'),
    ]);

    await pg.query(
      `INSERT INTO users (username, password_hash, role_code, display_name)
       VALUES ('fh_super', $1, 'SUPER_ADMIN', 'Director Fury'),
              ('fh_admin', $2, 'ADMIN', 'Maria Hill'),
              ('fh_judge', $3, 'JUDGE', 'Judge Strange')`,
      [saHash, admHash, jHash]
    );

    await ensureDefaultRound3DossierArchive(true);

    const tRes = await pg.query<{ id: string }>(
      `INSERT INTO teams (team_code, team_name, status, is_checked_in) VALUES ('FH-01', 'Vanguard Forensics', 'ACTIVE', TRUE) RETURNING id`
    );
    teamIds.push(tRes.rows[0].id);
    const uRes = await pg.query<{ id: string }>(
      `INSERT INTO users (username, password_hash, role_code, team_id, display_name, api_onboarding_completed, api_key_status)
       VALUES ('fh_sq1', $1, 'TEAM', $2, 'Lead Analyst', TRUE, 'VERIFIED') RETURNING id`,
      [teamHash, tRes.rows[0].id]
    );
    await pg.query(`UPDATE teams SET designated_submitter_user_id = $1 WHERE id = $2`, [uRes.rows[0].id, tRes.rows[0].id]);

    app = createApp();
  });

  afterAll(async () => {
    try {
      await pg?.close();
    } catch {
      // ignore close error
    }
    (env as any).UPLOAD_ROOT = originalUploadRoot;
    fs.rmSync(uploadDir, { recursive: true, force: true });
  });

  it('QA-01..06: Preserves 6-Image Triage untouched & exposes sanitized Operation False Horizon narrative, dialogues, and satellite assets', async () => {
    const sa = await loginAs('fh_super', 'SuperFH#2026!');
    const sq1 = await loginAs('fh_sq1', 'SquadFH#2026!');
    const judge = await loginAs('fh_judge', 'JudgeFH#2026!');

    // Activate Round 3
    const startRes = await sa.agent
      .post('/api/v1/super-admin/emergency-state')
      .set('X-CSRF-Token', sa.csrf)
      .send({ targetStatus: 'ROUND_ACTIVE', roundNumber: 3, reason: 'Start Operation False Horizon QA' });
    expect(startRes.status).toBe(200);

    // 1. Verify Protected 6-Image Triage remains completely untouched (REC-01..REC-06 / 6 items)
    const dossiersRes = await sq1.agent.get('/api/v1/round3/dossiers');
    expect(dossiersRes.status).toBe(200);
    expect(Array.isArray(dossiersRes.body.images)).toBe(true);
    expect(dossiersRes.body.images).toHaveLength(6);
    expect(dossiersRes.body.images.map((i: any) => i.display_code)).toEqual(['REC-01', 'REC-02', 'REC-03', 'REC-04', 'REC-05', 'REC-06']);

    // 2. Fetch Participant Operation False Horizon Workspace
    const wsRes = await sq1.agent.get('/api/v1/round3/bureau/workspace');
    expect(wsRes.status).toBe(200);

    const body = wsRes.body;
    expect(body.round.title).toBe('THE AVENGERS INTELLIGENCE BUREAU');
    expect(body.narrative.story.investigationTitle).toBe('OPERATION FALSE HORIZON');
    expect(body.narrative.story.classification).toBe('AIB — LEVEL 07 / EYES ONLY');
    expect(body.narrative.story.openingTransmission.title).toBe('CHAPTER 0 — THE ALERT');
    expect(body.narrative.story.case4AuxiliaryLog.code).toBe('GND-PWR-4B');
    expect(body.narrative.story.closingTransmission.title).toBe('FINAL TRANSMISSION — THE HORIZON');

    // 3. Strict Security Check: NO answer keys, NO private rubric, NO withheld secrets, NO spoiler character Kharon
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('Veyr Kharon');
    expect(serialized).not.toContain('kharon');
    expect(serialized).not.toContain('case1JudgeRubric');
    expect(serialized).not.toContain('privateAnswerKeyMeta');
    expect(serialized).not.toContain('withheldInfo');
    expect(serialized).not.toContain('acceptedInconsistencyChoiceId');
    expect(serialized).not.toContain('acceptedReconciliationChoiceId');
    expect(serialized).not.toContain('seven minutes');
    expect(serialized).not.toContain('INC-9914');

    // 4. Verify Case 3 contradiction choice uses exact 5m 30s concept ("EM-882 before EVT-04")
    const case3 = body.cases.find((c: any) => c.caseNumber === 3);
    const incLabels = (case3.publicChoices?.inconsistencyChoices ?? []).map((x: any) => x.label);
    expect(incLabels.some((l: string) => l.includes('EVT-03 references emergency ticket EM-882 before EVT-04 generated that ticket'))).toBe(true);

    // 5. Verify Case 1 hangar descriptions match actual rendered PNGs (EV-1A LOCKED vs EV-1B BYPASS)
    const ev1a = body.evidence.find((e: any) => e.evidenceCode === 'EV-1A');
    const ev1b = body.evidence.find((e: any) => e.evidenceCode === 'EV-1B');
    expect(ev1a.contentBody).toContain('yellow upright triangular emblem');
    expect(ev1a.contentBody).toContain('LOCKED');
    expect(ev1b.contentBody).toContain('red inverted crossed triangle');
    expect(ev1b.contentBody).toContain('BYPASS');

    // 6. Verify all 6 timeline events & exact UTC order + 22m blackout
    const evtRows = body.evidence.filter((e: any) => e.caseNumber === 3);
    expect(evtRows).toHaveLength(6);
    const orderedUtc = [...evtRows].sort(
      (a: any, b: any) => Date.parse(a.metadata.occurredAtUtc) - Date.parse(b.metadata.occurredAtUtc)
    );
    expect(orderedUtc.map((e: any) => e.evidenceCode)).toEqual(['EVT-01', 'EVT-02', 'EVT-03', 'EVT-04', 'EVT-05', 'EVT-06']);
    const blackoutMs =
      Date.parse(orderedUtc[5].metadata.occurredAtUtc) - Date.parse(orderedUtc[4].metadata.occurredAtUtc);
    expect(blackoutMs).toBe(22 * 60 * 1000);

    // 7. Verify both Satellite Terrain images serve cleanly as supplemental imagery without entering 6-Image Triage
    expect(body.supplementalMedia.map((m: any) => m.assetKey)).toEqual(['SAT-TERRAIN-A', 'SAT-TERRAIN-B']);
    const [satA, satB, imgA, imgB, imgDiff] = await Promise.all([
      sq1.agent.get('/api/v1/round3/bureau/assets/SAT-TERRAIN-A'),
      sq1.agent.get('/api/v1/round3/bureau/assets/SAT-TERRAIN-B'),
      sq1.agent.get('/api/v1/round3/bureau/assets/EV-1A'),
      sq1.agent.get('/api/v1/round3/bureau/assets/EV-1B'),
      sq1.agent.get('/api/v1/round3/bureau/assets/EV-1DIFF'),
    ]);
    expect(satA.status).toBe(200);
    expect(satB.status).toBe(200);
    expect(imgA.status).toBe(200);
    expect(imgB.status).toBe(200);
    expect(imgDiff.status).toBe(200);

    // Role check: Judge & Team cannot call Admin CMS routes
    const jCms = await judge.agent.get('/api/v1/admin/round3/bureau/cms');
    const tCms = await sq1.agent.get('/api/v1/admin/round3/bureau/cms');
    expect(jCms.status).toBe(403);
    expect(tCms.status).toBe(403);
  });

  it('QA-07..19: Tests Case 1-4 submission, Judge Private Rubric access, full CMS edit/preview/publish/versioning/media replace without breaking historical submissions', async () => {
    const admin = await loginAs('fh_admin', 'AdminFH#2026!');
    const sq1 = await loginAs('fh_sq1', 'SquadFH#2026!');
    const judge = await loginAs('fh_judge', 'JudgeFH#2026!');

    // Team completes & locks all Cases 1–4 cleanly
    await sq1.agent.put('/api/v1/round3/bureau/workspace/case1').set('X-CSRF-Token', sq1.csrf).send({
      expectedVersion: 1,
      data: {
        compromisedImage: 'EV-1B',
        tampered: true,
        technicalExplanation:
          'EV-1B swaps yellow upright emblem for red inverted crossed crest, crate LOCKED for BYPASS, and CHK-4A19 for CHK-9B42 at identical 960x640 resolution.',
      },
    });
    await sq1.agent.put('/api/v1/round3/bureau/workspace/case2').set('X-CSRF-Token', sq1.csrf).send({
      expectedVersion: 1,
      data: {
        classifications: {
          'SRC-2A': 'AUTHENTIC_RELEVANT',
          'SRC-2B': 'AUTHENTIC_IRRELEVANT',
          'SRC-2C': 'ALTERED_OR_FABRICATED',
          'SRC-2D': 'INSUFFICIENT_TO_VERIFY',
          'SRC-2E': 'AUTHENTIC_RELEVANT',
        },
        strongestSupport: 'SRC-2E',
        misleadingSource: 'SRC-2C',
        overallConclusion: 'CONTRADICTED',
      },
    });
    await sq1.agent.put('/api/v1/round3/bureau/workspace/case3').set('X-CSRF-Token', sq1.csrf).send({
      expectedVersion: 1,
      data: {
        orderedEventIds: ['EVT-01', 'EVT-02', 'EVT-03', 'EVT-04', 'EVT-05', 'EVT-06'],
        inconsistencyChoiceId: 'INC_PRE_STAGED_TICKET',
        blackoutStartEventId: 'EVT-05',
        recoveryEventId: 'EVT-06',
      },
    });
    await sq1.agent.put('/api/v1/round3/bureau/workspace/case4').set('X-CSRF-Token', sq1.csrf).send({
      expectedVersion: 1,
      data: {
        classifications: {
          'WIT-4A': 'CONTRADICTED',
          'WIT-4B': 'SUPPORTED',
          'WIT-4C': 'NOT_RELEVANT',
          'WIT-4D': 'INSUFFICIENT_EVIDENCE',
        },
        citedEvidenceIds: ['SRC-2A', 'SRC-2E', 'EVT-03'],
        reconciliationChoiceId: 'REC_ISOLATED_CIRCUIT',
      },
    });

    const lockRes = await sq1.agent
      .post('/api/v1/round3/bureau/submit')
      .set('X-CSRF-Token', sq1.csrf)
      .set('Idempotency-Key', 'fh-final-01')
      .send({ confirmSubmission: true });
    expect([200, 201]).toContain(lockRes.status);
    expect(lockRes.body.receipt.receiptCode).toBeTruthy();

    // Judge views private Case 1 Rubric & submitted Q1.1 + Q1.2 + exact 75-pt automated Cases 2-4 score
    const jQueue = await judge.agent.get('/api/v1/round3/judge/bureau/submissions');
    const subId = jQueue.body.submissions[0].submissionId;
    const jDetail = await judge.agent.get(`/api/v1/round3/judge/bureau/submissions/${subId}`);
    expect(jDetail.status).toBe(200);
    expect(Number(jDetail.body.submission.deterministicScore)).toBe(75);
    expect(jDetail.body.submission.case1CompromisedImage).toBe('EV-1B');
    expect(jDetail.body.submission.case1JudgeRubric.maxPoints).toBe(25);
    expect(jDetail.body.submission.case1JudgeRubric.expectedObservations.length).toBeGreaterThanOrEqual(4);

    // Verify Layer A scoring handles blackoutStartOk / recoveryEventOk flags
    const detCheck = computeRound3LayerADeterministicScores(jDetail.body.submission.snapshot, jDetail.body.cases);
    expect(detCheck.deterministicTotal).toBe(75);
    expect(detCheck.breakdown.case3.blackoutStartOk).toBe(true);
    expect(detCheck.breakdown.case3.recoveryEventOk).toBe(true);

    // Admin CMS workflow: Draft -> Preview (Draft visible in Preview only, NOT live!) -> Publish -> Restore previous version
    const cms0 = await admin.agent.get('/api/v1/admin/round3/bureau/cms');
    expect(cms0.status).toBe(200);
    expect(cms0.body.draftDocument.characters).toHaveLength(8);
    expect(cms0.body.mediaManifest).toHaveLength(5);

    const editedDoc = structuredClone(cms0.body.draftDocument);
    editedDoc.story.openingTransmission.title = 'CHAPTER 0 — DRAFT TEST ALERT';
    const saveDraft = await admin.agent
      .put('/api/v1/admin/round3/bureau/cms/story')
      .set('X-CSRF-Token', admin.csrf)
      .send({ draftDocument: editedDoc });
    expect(saveDraft.status).toBe(200);

    // Participant workspace still shows PUBLISHED title until Admin publishes!
    const wsStillPublished = await sq1.agent.get('/api/v1/round3/bureau/workspace');
    expect(wsStillPublished.body.narrative.story.openingTransmission.title).toBe('CHAPTER 0 — THE ALERT');

    // Admin preview shows the Draft edit WITHOUT secrets
    const preview = await admin.agent.get('/api/v1/admin/round3/bureau/cms/preview');
    expect(preview.status).toBe(200);
    expect(preview.body.narrative.story.openingTransmission.title).toBe('CHAPTER 0 — DRAFT TEST ALERT');
    expect(JSON.stringify(preview.body)).not.toContain('Veyr Kharon');

    // Publish Draft live -> bumps version v2 & propagates to participant workspace cleanly
    const pub = await admin.agent
      .post('/api/v1/admin/round3/bureau/cms/publish')
      .set('X-CSRF-Token', admin.csrf)
      .send({ changeSummary: 'Updated Chapter 0 title' });
    expect(pub.status).toBe(200);
    expect(pub.body.currentVersion).toBe(2);

    const wsAfterPub = await sq1.agent.get('/api/v1/round3/bureau/workspace');
    expect(wsAfterPub.body.narrative.story.openingTransmission.title).toBe('CHAPTER 0 — DRAFT TEST ALERT');

    // Restore v1 baseline cleanly -> restores CHAPTER 0 — THE ALERT live
    const v1 = pub.body.versionHistory.find((v: any) => v.version_number === 1);
    const rest = await admin.agent
      .post(`/api/v1/admin/round3/bureau/cms/versions/${v1.id}/restore`)
      .set('X-CSRF-Token', admin.csrf)
      .send({ alsoPublish: true });
    expect(rest.status).toBe(200);

    const wsRestored = await sq1.agent.get('/api/v1/round3/bureau/workspace');
    expect(wsRestored.body.narrative.story.openingTransmission.title).toBe('CHAPTER 0 — THE ALERT');

    // Media Replacement via CMS works without breaking historical locked submissions
    const replPng = await sharp({ create: { width: 80, height: 80, channels: 3, background: { r: 22, g: 80, b: 140 } } }).png().toBuffer();
    const replRes = await admin.agent
      .post('/api/v1/admin/round3/bureau/cms/media/SAT-TERRAIN-B/replace')
      .set('X-CSRF-Token', admin.csrf)
      .field('title', 'SAT-TERRAIN-B Updated Crop')
      .attach('file', replPng, { filename: 'sat-b-v2.png', contentType: 'image/png' });
    expect(replRes.status).toBe(200);
    expect(Number(replRes.body.asset.current_version)).toBe(2);
    expect(replRes.body.asset.replacement_history_json).toHaveLength(1);

    // Locked historical submission remains immutable & untouched
    const lockedCheck = await judge.agent.get(`/api/v1/round3/judge/bureau/submissions/${subId}`);
    expect(lockedCheck.body.submission.receiptCode).toBe(lockRes.body.receipt.receiptCode);
    expect(Number(lockedCheck.body.submission.deterministicScore)).toBe(75);
  });
});
