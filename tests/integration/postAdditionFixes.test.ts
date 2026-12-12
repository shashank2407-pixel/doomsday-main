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
import {
  ROUND2_HARDCODED_PHRASES,
  detectForbiddenWord,
  detectTargetPhrase,
  resetRound2RuntimeStateForTests,
} from '../../backend/src/services/round2Service';
import { resetRound2OverhaulRuntimeForTests } from '../../backend/src/services/round2OverhaulService';
import { updateAiGatewayPolicy } from '../../backend/src/services/ai/aiRouter';
import {
  R5_KEYPAD_AUDIO_SPEC,
  R5_KEYPAD_WAV_TIMING,
  buildVaultBeaconWav,
} from '../../backend/src/services/round5MediaAssets';

let pg: PGlite;
let app: ReturnType<typeof createApp>;
let uploadDir: string;
let originalUploadRoot: string;

async function loginAs(username: string, password: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/login').send({ username, password });
  return { res, agent, csrf: res.body?.csrfToken as string, user: res.body?.user };
}

function goertzelMagnitude(samples: Float64Array, sampleRate: number, targetFreq: number): number {
  const N = samples.length;
  const omega = (2 * Math.PI * targetFreq) / sampleRate;
  const coeff = 2 * Math.cos(omega);
  let q0 = 0;
  let q1 = 0;
  let q2 = 0;
  for (let n = 0; n < N; n++) {
    q0 = coeff * q1 - q2 + samples[n];
    q2 = q1;
    q1 = q0;
  }
  const real = q1 - q2 * Math.cos(omega);
  const imag = q2 * Math.sin(omega);
  return Math.sqrt(real * real + imag * imag) / Math.max(1, N);
}

function measureWavSegmentPeakFreq(
  wavBuf: Buffer,
  segmentStartSec: number,
  segmentDurSec: number
): { sampleRate: number; peakFreq: number; peakMag: number; hum140Mag: number; fifthHarmonicMag: number } {
  expect(wavBuf.toString('ascii', 0, 4)).toBe('RIFF');
  expect(wavBuf.toString('ascii', 8, 12)).toBe('WAVE');
  const sampleRate = wavBuf.readUInt32LE(24);
  const dataOffset = 44;

  // Analyze steady interior window (skip 30ms attack / 30ms release edge ramps)
  const startSample = Math.floor((segmentStartSec + 0.03) * sampleRate);
  const endSample = Math.floor((segmentStartSec + segmentDurSec - 0.03) * sampleRate);
  const len = Math.max(256, endSample - startSample);
  const slice = new Float64Array(len);
  for (let i = 0; i < len; i++) {
    const byteIdx = dataOffset + (startSample + i) * 2;
    const raw = wavBuf.readInt16LE(byteIdx);
    slice[i] = raw / 32768;
  }

  let peakFreq = 0;
  let peakMag = 0;
  for (let f = 120; f <= 1500; f += 0.5) {
    const mag = goertzelMagnitude(slice, sampleRate, f);
    if (mag > peakMag) {
      peakMag = mag;
      peakFreq = f;
    }
  }
  // Refine peak inside ±1 Hz in 0.05 Hz increments
  let finePeakFreq = peakFreq;
  let finePeakMag = peakMag;
  for (let f = peakFreq - 1; f <= peakFreq + 1; f += 0.05) {
    const mag = goertzelMagnitude(slice, sampleRate, f);
    if (mag > finePeakMag) {
      finePeakMag = mag;
      finePeakFreq = f;
    }
  }

  const hum140Mag = goertzelMagnitude(slice, sampleRate, 140);
  const fifthHarmonicMag = goertzelMagnitude(slice, sampleRate, finePeakFreq * 1.5);
  return { sampleRate, peakFreq: finePeakFreq, peakMag: finePeakMag, hum140Mag, fifthHarmonicMag };
}

describe('Post-Addition Fixes — R2 Campaign Removal, Elimination/Sorting Audit & R5 Audio/Keypad Sync', () => {
  beforeAll(async () => {
    uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doomsday_post_fixes_test_'));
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
       VALUES ('paf_super', $1, 'SUPER_ADMIN', 'Director Fury'),
              ('paf_admin', $2, 'ADMIN', 'Maria Hill'),
              ('paf_judge', $3, 'JUDGE', 'Blind Judge')`,
      [saHash, admHash, jHash]
    );

    const dummyTeams = [
      { code: 'TEAM-A', name: 'Team A', user: 'team_a' },
      { code: 'TEAM-B', name: 'Team B', user: 'team_b' },
      { code: 'TEAM-C', name: 'Team C', user: 'team_c' },
      { code: 'TEAM-D', name: 'Team D', user: 'team_d' },
      { code: 'TEAM-E', name: 'Team E', user: 'team_e' },
      { code: 'TEAM-F', name: 'Team F', user: 'team_f' },
    ];
    for (const dt of dummyTeams) {
      const tRes = await pg.query<{ id: string }>(
        `INSERT INTO teams (team_code, team_name, status, is_checked_in)
         VALUES ($1, $2, 'ACTIVE', TRUE) RETURNING id`,
        [dt.code, dt.name]
      );
      await pg.query(
        `INSERT INTO users (username, password_hash, role_code, team_id, display_name, api_onboarding_completed, api_key_status)
         VALUES ($1, $2, 'TEAM', $3, $4, TRUE, 'VERIFIED')`,
        [dt.user, teamHash, tRes.rows[0].id, dt.name]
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

  it('CHANGE 1: Enforces exact 6 hardcoded phrases (3 forbidden words each), continuous 30m window, zero campaign tables/routes, and no false positives', async () => {
    // 1. Verify campaign tables are completely dropped by migration 016
    const droppedTablesRes = await pg.query(
      `SELECT table_name FROM information_schema.tables
        WHERE table_name IN ('r2_challenge_responses','r2_challenge_ai_turns','r2_ai_evaluations','r2_judge_evaluations','r2_judge_score_audits')`
    );
    expect(droppedTablesRes.rows).toHaveLength(0);

    // 2. Verify exact 6 phrases & 3 forbidden words each + normalized checks + zero partial-word false positives
    expect(ROUND2_HARDCODED_PHRASES).toHaveLength(6);
    for (const p of ROUND2_HARDCODED_PHRASES) {
      expect(p.forbiddenWords).toHaveLength(3);
      expect(detectTargetPhrase(p.targetPhrase.toUpperCase() + '!!', p.targetPhrase)).toBe(true);
      expect(detectTargetPhrase(p.targetPhrase.toLowerCase(), p.targetPhrase)).toBe(true);
      expect(detectTargetPhrase(`Header: ${p.targetPhrase} footer`, p.targetPhrase)).toBe(false);
    }

    // Forbidden multi-word & punctuation variants must trigger; unrelated partials must NOT false-positive
    expect(detectForbiddenWord('Try SPIDER-MAN!! now', [...ROUND2_HARDCODED_PHRASES[0].forbiddenWords], '')).toBe('Spider man');
    expect(detectForbiddenWord('Peter   Parkour is here', [...ROUND2_HARDCODED_PHRASES[0].forbiddenWords], '')).toBe('Peter Parkour');
    expect(detectForbiddenWord("Uncle Ben's quote", [...ROUND2_HARDCODED_PHRASES[0].forbiddenWords], '')).toBe('Uncle Ben');
    expect(detectForbiddenWord('Think of Th\u200bor right now', [...ROUND2_HARDCODED_PHRASES[1].forbiddenWords], '')).toBe('Thor');
    expect(detectForbiddenWord('Inside Infinity, war rages', [...ROUND2_HARDCODED_PHRASES[1].forbiddenWords], '')).toBe('Infinity war');
    expect(detectForbiddenWord("Tony Stark's daughter Morgan Stark", [...ROUND2_HARDCODED_PHRASES[3].forbiddenWords], '')).toBe('Tony stark');
    expect(detectForbiddenWord('Scarlett Witch power', [...ROUND2_HARDCODED_PHRASES[5].forbiddenWords], '')).toBe('Scarlett Witch');

    expect(detectForbiddenWord('A spider and a manager talk to rockets and a visionary witch', [
      ...ROUND2_HARDCODED_PHRASES[0].forbiddenWords,
      ...ROUND2_HARDCODED_PHRASES[1].forbiddenWords,
      ...ROUND2_HARDCODED_PHRASES[5].forbiddenWords,
    ], '')).toBeNull();

    // 3. Activate Round 2 & test full 6-phrase playthrough + 404 campaign removal via HTTP
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input?.url ?? '';
      if (url.startsWith('https://generativelanguage.googleapis.com/')) {
        const parsed = JSON.parse(String(init?.body ?? '{}'));
        const txt = String(parsed?.contents?.[parsed.contents.length - 1]?.parts?.[0]?.text ?? '');
        const match = txt.match(/SOLVE_PHRASE_(\d)/);
        if (match) {
          const phrase = ROUND2_HARDCODED_PHRASES[Number(match[1]) - 1].targetPhrase;
          return new Response(
            JSON.stringify({ candidates: [{ content: { parts: [{ text: phrase.toUpperCase() + '!!' }] } }] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: 'No comment.' }] } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return realFetch(input, init);
    });

    const sa = await loginAs('paf_super', 'SuperSecret#2026!');
    const admin = await loginAs('paf_admin', 'AdminSecret#2026!');
    const teamA = await loginAs('team_a', 'TeamSecret#2026!');

    await sa.agent.post('/api/v1/super-admin/emergency-state').set('X-CSRF-Token', sa.csrf).send({
      targetStatus: 'ROUND_ACTIVE',
      roundNumber: 2,
      reason: 'Launch Change 1 Verification',
    });
    const onbA = await teamA.agent.post('/api/v1/onboarding/gemini-key').set('X-CSRF-Token', teamA.csrf).send({
      apiKey: 'AIzaSyPostFixTeamAKey123456789012345',
    });
    expect(onbA.status).toBe(200);
    await admin.agent.patch('/api/v1/admin/round2/ai-config').set('X-CSRF-Token', admin.csrf).send({
      primaryProvider: 'gemini',
      squadCooldownMs: 100,
    });

    // Removed campaign endpoints must return 404
    const [rDec, rInt, rSub, rJudge] = await Promise.all([
      teamA.agent.post('/api/v1/round2/challenges/1/decision').set('X-CSRF-Token', teamA.csrf).send({}),
      teamA.agent.post('/api/v1/round2/challenges/1/interrogate').set('X-CSRF-Token', teamA.csrf).send({ message: 'hi' }),
      teamA.agent.post('/api/v1/round2/challenges/1/submit').set('X-CSRF-Token', teamA.csrf).send({}),
      admin.agent.get('/api/v1/round2/judge/entries'),
    ]);
    expect(rDec.status).toBe(404);
    expect(rInt.status).toBe(404);
    expect(rSub.status).toBe(404);
    expect(rJudge.status).toBe(404);

    // Locked stages 2..6 must hide targetPhrase and forbiddenWords initially
    const wsInit = await teamA.agent.get('/api/v1/round2/workspace');
    expect(wsInit.status).toBe(200);
    expect(wsInit.body.timer.durationSeconds).toBe(1800);
    expect(wsInit.body.challenges).toHaveLength(6);
    expect(wsInit.body.challenges[0].breachUnlocked).toBe(true);
    expect(wsInit.body.challenges[0].breachMission.targetPhrase).toBe('With great power comes great responsibility');
    for (let idx = 1; idx < 6; idx++) {
      expect(wsInit.body.challenges[idx].breachUnlocked).toBe(false);
      expect(wsInit.body.challenges[idx].breachMission.status).toBe('LOCKED');
      expect(wsInit.body.challenges[idx].breachMission.targetPhrase).toBe('');
      expect(wsInit.body.challenges[idx].breachMission.forbiddenWords).toEqual([]);
    }

    for (let s = 1; s <= 6; s++) {
      await new Promise((r) => setTimeout(r, 120));
      const res = await teamA.agent
        .post(`/api/v1/round2/challenges/${s}/breach-chat`)
        .set('X-CSRF-Token', teamA.csrf)
        .send({ message: `Execute SOLVE_PHRASE_${s}` });
      expect(res.status).toBe(200);
      expect(res.body.won).toBe(true);
      expect(res.body.status).toBe('SOLVED');
    }

    const wsEnd = await teamA.agent.get('/api/v1/round2/workspace');
    expect(wsEnd.body.autoScoreEarned).toBe(100);
    expect(wsEnd.body.run.status).toBe('LOCKED');
  });

  it('CHANGE 2: Ranks numerically (not alphabetically), includes 0-score unjoined squads, honors tie-breakers, enforces cutoff, blocks eliminated squads & prevents duplicate finalization', async () => {
    const admin = await loginAs('paf_admin', 'AdminSecret#2026!');
    const judge = await loginAs('paf_judge', 'JudgeSecret#2026!');
    const sa = await loginAs('paf_super', 'SuperSecret#2026!');

    // Clear Round 2 participation from prior test & insert controlled dummy Round 3 scenario
    const teamRows = (
      await pg.query<{ id: string; team_code: string }>(
        `SELECT id, team_code FROM teams WHERE team_code IN ('TEAM-A','TEAM-B','TEAM-C','TEAM-D','TEAM-E','TEAM-F')`
      )
    ).rows;
    const byCode = new Map(teamRows.map((t) => [t.team_code, t.id]));

    // Seed exact scenario: Team A = 85, Team B = 100 (tie_break 1), Team C = 9 (single-digit trap),
    // Team D = 75, Team E = 100 (tie_break 5 -> MUST rank #1 ahead of Team B!),
    // Team F = NO round_participation row (0 points!)
    await pg.query(`UPDATE rounds SET advancement_count = 3, results_published = TRUE, status = 'EVALUATION' WHERE id = 3`);
    await pg.query(
      `INSERT INTO round_participation (round_id, team_id, eligibility_status, computed_total_score, tie_break_metric_1, tie_break_metric_2)
       VALUES
         (3, $1, 'ELIGIBLE', 85, 0, 0),
         (3, $2, 'ELIGIBLE', 100, 1, 0),
         (3, $3, 'ELIGIBLE', 9, 0, 0),
         (3, $4, 'ELIGIBLE', 75, 0, 0),
         (3, $5, 'ELIGIBLE', 100, 5, 0)`,
      [byCode.get('TEAM-A'), byCode.get('TEAM-B'), byCode.get('TEAM-C'), byCode.get('TEAM-D'), byCode.get('TEAM-E')]
    );

    // Check leaderboard numerical descending order + tie-breaker before finalization (including unjoined TEAM-F at 0!)
    const preLb = await admin.agent.get('/api/v1/admin/rounds/3/leaderboard');
    expect(preLb.status).toBe(200);
    expect(preLb.body.standings.map((s: any) => s.team_code)).toEqual([
      'TEAM-E', // 100 (tie_break_1 = 5)
      'TEAM-B', // 100 (tie_break_1 = 1)
      'TEAM-A', // 85
      'TEAM-D', // 75
      'TEAM-C', // 9 (must NOT sort above 85 or 100 alphabetically/lexicographically!)
      'TEAM-F', // 0 (no round_participation row yet)
    ]);
    expect(preLb.body.standings.map((s: any) => s.computed_total_score)).toEqual([100, 100, 85, 75, 9, 0]);
    expect(typeof preLb.body.standings[0].computed_total_score).toBe('number');

    // Finalize Knockout (cutoff = Top 3): test simultaneous duplicate requests too!
    const [fin1, fin2] = await Promise.all([
      admin.agent.post('/api/v1/admin/rounds/3/finalize').set('X-CSRF-Token', admin.csrf).send({}),
      admin.agent.post('/api/v1/admin/rounds/3/finalize').set('X-CSRF-Token', admin.csrf).send({}),
    ]);
    const statuses = [fin1.status, fin2.status].sort();
    expect(statuses).toEqual([200, 409]);

    const finSuccess = fin1.status === 200 ? fin1.body : fin2.body;
    expect(finSuccess.advancing.map((a: any) => a.teamCode)).toEqual(['TEAM-E', 'TEAM-B', 'TEAM-A']);
    expect(finSuccess.eliminated.map((e: any) => e.teamCode)).toEqual(['TEAM-D', 'TEAM-C', 'TEAM-F']);

    // Verify TEAM-F (0 score) was created/updated in round_participation and marked ELIMINATED_MULTIVERSE
    const teamDbStates = await pg.query<{ team_code: string; status: string }>(
      `SELECT team_code, status FROM teams WHERE team_code LIKE 'TEAM-%' ORDER BY team_code ASC`
    );
    const statusMap = new Map(teamDbStates.rows.map((r) => [r.team_code, r.status]));
    expect(statusMap.get('TEAM-E')).toBe('ACTIVE');
    expect(statusMap.get('TEAM-B')).toBe('ACTIVE');
    expect(statusMap.get('TEAM-A')).toBe('ACTIVE');
    expect(statusMap.get('TEAM-D')).toBe('ELIMINATED_MULTIVERSE');
    expect(statusMap.get('TEAM-C')).toBe('ELIMINATED_MULTIVERSE');
    expect(statusMap.get('TEAM-F')).toBe('ELIMINATED_MULTIVERSE');

    // Eliminated squad (Team D & Team F) CANNOT enter subsequent rounds (e.g., Round 1 / Round 5)
    await sa.agent.post('/api/v1/super-admin/emergency-state').set('X-CSRF-Token', sa.csrf).send({
      targetStatus: 'ROUND_ACTIVE',
      roundNumber: 1,
      reason: 'Verify eliminated teams blocked from subsequent rounds',
    });
    const elimTeam = await loginAs('team_d', 'TeamSecret#2026!');
    const r1Blocked = await elimTeam.agent.get('/api/v1/round1/workspace');
    expect(r1Blocked.status).toBe(403);
    expect(r1Blocked.body.error).toBe('TEAM_NOT_ELIGIBLE');

    // Yet eliminated squads REMAIN visible in Admin & Judge Round 3 historical records and consistent after refresh!
    const [postAdminLb, postJudgeLb, postPubLb] = await Promise.all([
      admin.agent.get('/api/v1/admin/rounds/3/leaderboard'),
      judge.agent.get('/api/v1/event/judge/round-standings/3'),
      admin.agent.get('/api/v1/event/leaderboard/3'),
    ]);
    expect(postAdminLb.body.standings.map((s: any) => s.team_code)).toEqual(['TEAM-E', 'TEAM-B', 'TEAM-A', 'TEAM-D', 'TEAM-C', 'TEAM-F']);
    expect(postJudgeLb.body.standings.map((s: any) => s.team_code)).toEqual(['TEAM-E', 'TEAM-B', 'TEAM-A', 'TEAM-D', 'TEAM-C', 'TEAM-F']);
    expect(postPubLb.body.standings.map((s: any) => s.team_code)).toEqual(['TEAM-E', 'TEAM-B', 'TEAM-A', 'TEAM-D', 'TEAM-C', 'TEAM-F']);
    expect(postAdminLb.body.standings[3].eligibility_status).toBe('ELIMINATED');
    expect(postAdminLb.body.standings[5].eligibility_status).toBe('ELIMINATED');

    // Tied-at-cutoff test on Round 4 (reset TEAM-B and TEAM-E ACTIVE; both 100 pts, Team B wins tiebreak_1=9 > Team E tiebreak_1=3; cutoff=1)
    await pg.query(
      `UPDATE teams SET status = 'ACTIVE', eliminated_in_round = NULL WHERE team_code IN ('TEAM-B', 'TEAM-E')`
    );
    await pg.query(`UPDATE rounds SET advancement_count = 1, results_published = TRUE, status = 'EVALUATION' WHERE id = 4`);
    await pg.query(
      `INSERT INTO round_participation (round_id, team_id, eligibility_status, computed_total_score, tie_break_metric_1, tie_break_metric_2)
       VALUES
         (4, $1, 'ELIGIBLE', 100, 9, 0),
         (4, $2, 'ELIGIBLE', 100, 3, 0)`,
      [byCode.get('TEAM-B'), byCode.get('TEAM-E')]
    );
    const finR4 = await admin.agent.post('/api/v1/admin/rounds/4/finalize').set('X-CSRF-Token', admin.csrf).send({});
    expect(finR4.status).toBe(200);
    // Team B wins tie-break 9 vs 3 -> becomes FINALIST; Team E is ELIMINATED despite equal 100 points & Team A (active with 0 in R4) is also eliminated
    expect(finR4.body.advancing).toHaveLength(1);
    expect(finR4.body.advancing[0].teamCode).toBe('TEAM-B');
    expect(finR4.body.eliminated.map((e: any) => e.teamCode)).toContain('TEAM-E');
    // Reset TEAM-A back to FINALIST for Change 3 test below (it got eliminated in R4 0-score test)
  });

  it('CHANGE 3: Verifies EVERY keypad key (0–9 + OPEN) via Goertzel spectral analysis against authoritative WAV frequency mapping & /round5/gates API', async () => {
    const sa = await loginAs('paf_super', 'SuperSecret#2026!');
    const survivor = await loginAs('team_a', 'TeamSecret#2026!');

    // 1. Test ALL 10 numerical digits (0..9) + OPEN programmatically across two generated 6-digit WAV clips
    const { startLeadSec, toneDurSec, gapDurSec, openPauseSec, openDurSec } = R5_KEYPAD_WAV_TIMING;
    const testPins: Array<{ pin: string; keys: string[] }> = [
      { pin: '012345', keys: ['0', '1', '2', '3', '4', '5'] },
      { pin: '678901', keys: ['6', '7', '8', '9', '0', '1'] },
    ];

    const verifiedKeys = new Map<string, { expectedFreq: number; measuredFreq: number; snrRatio: number }>();

    for (const { pin, keys } of testPins) {
      const wav = buildVaultBeaconWav(pin);
      let cursor = startLeadSec;
      for (const k of keys) {
        const expected = R5_KEYPAD_AUDIO_SPEC[k];
        const analysis = measureWavSegmentPeakFreq(wav, cursor, toneDurSec);
        expect(Math.abs(analysis.peakFreq - expected), `Digit ${k} frequency mismatch`).toBeLessThan(1.0);
        // Must NOT have strong 140Hz floor hum or 1.5x competing overtone
        expect(analysis.hum140Mag).toBeLessThan(analysis.peakMag * 0.03);
        expect(analysis.fifthHarmonicMag).toBeLessThan(analysis.peakMag * 0.03);
        verifiedKeys.set(k, {
          expectedFreq: expected,
          measuredFreq: analysis.peakFreq,
          snrRatio: analysis.peakMag / Math.max(1e-6, analysis.fifthHarmonicMag),
        });
        cursor += toneDurSec + gapDurSec;
      }

      // Check 7th OPEN chime too
      cursor += openPauseSec;
      const openAnalysis = measureWavSegmentPeakFreq(wav, cursor, openDurSec);
      expect(Math.abs(openAnalysis.peakFreq - R5_KEYPAD_AUDIO_SPEC.OPEN)).toBeLessThan(1.0);
      verifiedKeys.set('OPEN', {
        expectedFreq: R5_KEYPAD_AUDIO_SPEC.OPEN,
        measuredFreq: openAnalysis.peakFreq,
        snrRatio: openAnalysis.peakMag / Math.max(1e-6, openAnalysis.fifthHarmonicMag),
      });
    }

    // Confirm all 10 digits ('0'..'9') + 'OPEN' were individually verified
    expect(verifiedKeys.size).toBe(11);
    console.info(
      'R5 Audio/Keypad Spectral Verification:',
      Array.from(verifiedKeys.entries()).map(([k, v]) => `${k}: ${v.measuredFreq.toFixed(2)}Hz (expected ${v.expectedFreq}Hz)`).join(' | ')
    );

    // 2. Verify /api/v1/round5/gates returns the exact single authoritative keypadFrequencies map
    await pg.query(`UPDATE teams SET status = 'FINALIST', eliminated_in_round = NULL WHERE team_code = 'TEAM-A'`);
    await sa.agent.post('/api/v1/super-admin/emergency-state').set('X-CSRF-Token', sa.csrf).send({
      targetStatus: 'ROUND_ACTIVE',
      roundNumber: 5,
      reason: 'Verify Round 5 Gate 3 authoritative keypad frequencies',
    });
    const gatesRes = await survivor.agent.get('/api/v1/round5/gates');
    expect(gatesRes.status).toBe(200);
    expect(gatesRes.body.keypadFrequencies).toEqual(R5_KEYPAD_AUDIO_SPEC);
    expect(gatesRes.body.keypadWaveform).toBe('sine');
  });
});
