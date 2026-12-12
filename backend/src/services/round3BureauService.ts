import crypto from 'crypto';
import { DbQueryable, pool, withTransaction } from '../db/pool';
import { writeAuditLog } from './shared/auditService';
import { ingestSanitizedImage } from './shared/mediaService';
import { appendScoreEntry, notifyLeaderboardUpdate } from './shared/scoringService';
import { sseHub } from './shared/sseHubService';
import { getPublicEventSnapshot, invalidateSnapshotCache, onSnapshotInvalidate } from './shared/stateMachineService';
import {
  BureauAssistanceLevel,
  askBureauInvestigationAssistant,
  generateProvisionalReasoningEvaluations,
} from './round3BureauAiService';
import { getForensicVisualAsset, validateCase1ForensicPair } from './round3ForensicAssets';
import {
  DEFAULT_OPERATION_FALSE_HORIZON_DOC,
  OperationFalseHorizonDocument,
  sanitizeOperationFalseHorizonForParticipant,
} from './round3OperationFalseHorizon';

export interface BureauRoundSettings {
  durationSeconds: number;
  published: boolean;
  aiEnabled: boolean;
  aiAssistanceLevel: BureauAssistanceLevel;
  userRateLimitPerMin: number;
  teamRateLimitPerMin: number;
  phasePacingSeconds: {
    briefing: number;
    case1: number;
    case2: number;
    case3: number;
    case4: number;
    case5: number;
    review: number;
  };
  testMode: {
    enabled: boolean;
    acceleratedDurationSeconds: number;
  };
}

export function extractBureauSettings(roundRow: any): BureauRoundSettings {
  const cfg = roundRow?.config_json ?? {};
  const pac = cfg.phase_pacing_seconds ?? {};
  const rates = cfg.ai_rate_limits ?? {};
  const tm = cfg.test_mode ?? {};
  const rawAssist = Number(cfg.ai_assistance_level ?? 2);
  return {
    durationSeconds: Math.max(5, Number(cfg.duration_seconds ?? 1800)),
    published: cfg.published !== false,
    aiEnabled: cfg.ai_enabled !== false,
    aiAssistanceLevel: (rawAssist >= 1 && rawAssist <= 4 ? Math.round(rawAssist) : 2) as BureauAssistanceLevel,
    userRateLimitPerMin: Math.max(1, Number(rates.userPerMin ?? 8)),
    teamRateLimitPerMin: Math.max(2, Number(rates.teamPerMin ?? 18)),
    phasePacingSeconds: {
      briefing: Number(pac.briefing ?? 120),
      case1: Number(pac.case1 ?? 360),
      case2: Number(pac.case2 ?? 300),
      case3: Number(pac.case3 ?? 360),
      case4: Number(pac.case4 ?? 300),
      case5: Number(pac.case5 ?? 240),
      review: Number(pac.review ?? 120),
    },
    testMode: {
      enabled: Boolean(tm.enabled),
      acceleratedDurationSeconds: Math.max(5, Number(tm.accelerated_duration_seconds ?? 30)),
    },
  };
}

export function computeStrictRound3Timer(roundRow: any, settings: BureauRoundSettings, nowMs = Date.now()) {
  const status = String(roundRow?.status ?? 'LOCKED');
  const opensAt = roundRow?.opens_at ? new Date(roundRow.opens_at).getTime() : null;
  const closesAt = roundRow?.closes_at ? new Date(roundRow.closes_at).getTime() : null;
  const pausedAt = roundRow?.paused_at ? new Date(roundRow.paused_at).getTime() : null;

  const durationSeconds =
    opensAt && closesAt && !pausedAt
      ? Math.max(1, Math.round((closesAt - opensAt) / 1000))
      : settings.testMode.enabled
      ? settings.testMode.acceleratedDurationSeconds
      : settings.durationSeconds;

  let remainingSeconds = durationSeconds;
  if (closesAt && (status === 'ACTIVE' || status === 'SUBMISSION_CLOSED' || status === 'EVALUATION' || status === 'FINALIZED')) {
    const refMs = pausedAt ?? nowMs;
    remainingSeconds = Math.max(0, Math.floor((closesAt - refMs) / 1000));
  }
  // Authoritative cutoff: NO grace period (`server_received_at <= closes_at`)
  const isDeadlineExpired =
    ['SUBMISSION_CLOSED', 'EVALUATION', 'REVEAL', 'FINALIZED'].includes(status) ||
    (status === 'ACTIVE' && closesAt !== null && !pausedAt && nowMs > closesAt);

  return {
    roundStatus: status,
    opensAtIso: roundRow?.opens_at ?? null,
    closesAtIso: roundRow?.closes_at ?? null,
    paused: Boolean(pausedAt),
    durationSeconds,
    remainingSeconds: status === 'LOCKED' || status === 'INTRO' ? durationSeconds : remainingSeconds,
    serverNowMs: nowMs,
    isDeadlineExpired,
    isTestMode: settings.testMode.enabled,
  };
}

// ==========================================
// LAYER A DETERMINISTIC SCORING ENGINE
// ==========================================
export function computePairwiseTimelineAccuracy(submittedOrder: unknown, correctOrder: string[]): {
  correctPairs: number;
  totalPairs: number;
  orderingScore: number;
} {
  const totalPairs = (correctOrder.length * (correctOrder.length - 1)) / 2; // 15 for 6 events
  if (!Array.isArray(submittedOrder)) {
    return { correctPairs: 0, totalPairs, orderingScore: 0 };
  }
  const clean = submittedOrder.map((x) => String(x || '').trim()).filter((x) => correctOrder.includes(x));
  // Deduplicate keeping first occurrence to prevent duplicate exploitation
  const unique = Array.from(new Set(clean));
  if (unique.length < 2) {
    return { correctPairs: 0, totalPairs, orderingScore: 0 };
  }

  const posMap = new Map<string, number>();
  unique.forEach((id, idx) => posMap.set(id, idx));

  let correctPairs = 0;
  for (let i = 0; i < correctOrder.length; i++) {
    for (let j = i + 1; j < correctOrder.length; j++) {
      const a = correctOrder[i];
      const b = correctOrder[j];
      const pa = posMap.get(a);
      const pb = posMap.get(b);
      if (pa !== undefined && pb !== undefined && pa < pb) {
        correctPairs += 1;
      }
    }
  }
  const orderingScore = Math.round(((correctPairs / totalPairs) * 15) * 100) / 100;
  return { correctPairs, totalPairs, orderingScore };
}

export function computeRound3LayerADeterministicScores(
  snapshot: Record<string, any>,
  cases: Array<any>
): {
  deterministicTotal: number;
  breakdown: Record<string, any>;
} {
  const c2 = snapshot.case2 ?? {};
  const c3 = snapshot.case3 ?? {};
  const c4 = snapshot.case4 ?? {};

  const k2 = cases.find((c) => Number(c.case_number) === 2)?.answer_key_json ?? {};
  const k3 = cases.find((c) => Number(c.case_number) === 3)?.answer_key_json ?? {};
  const k4 = cases.find((c) => Number(c.case_number) === 4)?.answer_key_json ?? {};

  // Case 1 (25 pts) is evaluated strictly by Judges on Visual Overlay + Technical Explanation
  // Case 2 Automated Objective (15 + 5 + 3 + 2 = 25 pts)
  const k2Map: Record<string, string> = k2.classifications ?? {};
  const c2Class: Record<string, string> = c2.classifications ?? {};
  let c2ClassPts = 0;
  const c2ItemResults: Record<string, boolean> = {};
  for (const [srcId, expectedClass] of Object.entries(k2Map)) {
    const got = String(c2Class[srcId] ?? '').trim().toUpperCase();
    const ok = got === expectedClass;
    c2ItemResults[srcId] = ok;
    if (ok) c2ClassPts += 3;
  }
  const supPick = String(c2.strongestSupport ?? '').trim().toUpperCase();
  const misPick = String(c2.misleadingSource ?? '').trim().toUpperCase();
  const supOk = (Array.isArray(k2.acceptedStrongestSupport) ? k2.acceptedStrongestSupport : ['SRC-2A', 'SRC-2E']).includes(supPick);
  const misOk = (Array.isArray(k2.acceptedMisleading) ? k2.acceptedMisleading : ['SRC-2C']).includes(misPick);
  const c2RelationPts = (supOk ? 5 : 0) + (misOk ? 3 : 0);
  const c2Conc = String(c2.overallConclusion ?? '').trim().toUpperCase();
  const c2ConclusionPts = (Array.isArray(k2.acceptedConclusions) ? k2.acceptedConclusions : ['CONTRADICTED']).includes(c2Conc) ? 2 : 0;

  // Case 3 Automated Objective (15 timeline + 10 objective inconsistency choice = 25 pts)
  const correctOrder: string[] = Array.isArray(k3.correctOrder) ? k3.correctOrder : ['EVT-01', 'EVT-02', 'EVT-03', 'EVT-04', 'EVT-05', 'EVT-06'];
  const pairEval = computePairwiseTimelineAccuracy(c3.orderedEventIds, correctOrder);
  const acceptedIncChoice = String(k3.acceptedInconsistencyChoiceId || 'INC_PRE_STAGED_TICKET').trim();
  const incChoice = String(c3.inconsistencyChoiceId ?? '').trim();
  const incChoiceOk = incChoice.length > 0 && incChoice === acceptedIncChoice;
  const c3InconsistencyPts = incChoiceOk ? 10 : 0;
  const blackoutStartOk = String(c3.blackoutStartEventId ?? '').trim().toUpperCase() === String(k3.acceptedBlackoutStartEventId || 'EVT-05');
  const recoveryEventOk = String(c3.recoveryEventId ?? '').trim().toUpperCase() === String(k3.acceptedRecoveryEventId || 'EVT-06');

  // Case 4 Automated Objective (4 x 4 = 16 witness + 5 evidence citation + 4 objective reconciliation = 25 pts)
  const k4Map: Record<string, string> = k4.classifications ?? {};
  const c4Class: Record<string, string> = c4.classifications ?? {};
  let c4ClassPts = 0;
  const c4ItemResults: Record<string, boolean> = {};
  for (const [witId, expectedClass] of Object.entries(k4Map)) {
    const got = String(c4Class[witId] ?? '').trim().toUpperCase();
    const ok = got === expectedClass;
    c4ItemResults[witId] = ok;
    if (ok) c4ClassPts += 4;
  }
  const c4RawRefs = Array.isArray(c4.citedEvidenceIds)
    ? c4.citedEvidenceIds.map((x: any) => String(x || '').trim().toUpperCase())
    : [];
  const validCanonRefs = new Set([
    'SRC-2A',
    'SRC-2C',
    'SRC-2D',
    'SRC-2E',
    'EVT-01',
    'EVT-02',
    'EVT-03',
    'EVT-04',
    'EVT-05',
    'EVT-06',
    'EV-1A',
    'EV-1B',
    'EV-1DIFF',
  ]);
  const c4UniqueValid = Array.from(new Set(c4RawRefs.filter((r: string) => validCanonRefs.has(r))));
  const c4RefPts = Math.min(5, Number((c4UniqueValid.length * 2.5).toFixed(2)));
  const acceptedRecChoice = String(k4.acceptedReconciliationChoiceId || 'REC_ISOLATED_CIRCUIT').trim();
  const recChoice = String(c4.reconciliationChoiceId ?? '').trim();
  const recChoiceOk = recChoice.length > 0 && recChoice === acceptedRecChoice;
  const c4RecPts = recChoiceOk ? 4 : 0;

  const deterministicTotal = Number(
    (
      c2ClassPts +
      c2RelationPts +
      c2ConclusionPts +
      pairEval.orderingScore +
      c3InconsistencyPts +
      c4ClassPts +
      c4RefPts +
      c4RecPts
    ).toFixed(2)
  );

  return {
    deterministicTotal,
    breakdown: {
      case1: { subtotalDeterministic: 0, maxDeterministic: 0, judgeMax: 25 },
      case2: { classifications: c2ClassPts, itemResults: c2ItemResults, claimRelation: c2RelationPts, conclusion: c2ConclusionPts, subtotalDeterministic: c2ClassPts + c2RelationPts + c2ConclusionPts, maxDeterministic: 25 },
      case3: {
        ...pairEval,
        inconsistencyChoiceOk: incChoiceOk,
        inconsistency: c3InconsistencyPts,
        blackoutStartOk,
        recoveryEventOk,
        subtotalDeterministic: Number((pairEval.orderingScore + c3InconsistencyPts).toFixed(2)),
        maxDeterministic: 25,
      },
      case4: { classifications: c4ClassPts, itemResults: c4ItemResults, evidenceRefs: c4RefPts, reconciliationChoiceOk: recChoiceOk, reconciliationPts: c4RecPts, subtotalDeterministic: Number((c4ClassPts + c4RefPts + c4RecPts).toFixed(2)), maxDeterministic: 25 },
    },
  };
}

// ==========================================
// DEADLINE ENFORCEMENT & PARTIAL AUTO-SUBMIT
// ==========================================
async function ensureWorkspaceRow(teamId: string, db: DbQueryable = pool) {
  const existing = (await db.query(`SELECT * FROM r3_bureau_team_workspaces WHERE team_id = $1`, [teamId])).rows[0];
  if (existing) return existing;
  const inserted = (
    await db.query(
      `INSERT INTO r3_bureau_team_workspaces (team_id)
       VALUES ($1)
       ON CONFLICT (team_id) DO UPDATE SET updated_at = NOW()
       RETURNING *`,
      [teamId]
    )
  ).rows[0];
  return inserted;
}

function buildSnapshotPayload(ws: any) {
  const c1Tech = String(ws.case1_json?.technicalExplanation || ws.case1_json?.explanation || '').trim();
  return {
    case1: ws.case1_json ?? {},
    case2: ws.case2_json ?? {},
    case3: ws.case3_json ?? {},
    case4: ws.case4_json ?? {},
    notesText: ws.notes_text ?? '',
    bookmarks: Array.isArray(ws.bookmarks_json) ? ws.bookmarks_json : [],
    incompleteFields: [
      !c1Tech ? 'Case 1: Visual Overlay Technical Explanation' : null,
      Object.keys(ws.case2_json?.classifications ?? {}).length < 5 ? 'Case 2: Missing Source Classifications' : null,
      !ws.case2_json?.strongestSupport || !ws.case2_json?.misleadingSource || !ws.case2_json?.overallConclusion
        ? 'Case 2: Objective Source Relationship Selection'
        : null,
      !Array.isArray(ws.case3_json?.orderedEventIds) || ws.case3_json.orderedEventIds.length < 6 ? 'Case 3: Complete 6-Event Timeline' : null,
      !ws.case3_json?.inconsistencyChoiceId ? 'Case 3: Temporal Contradiction Selection' : null,
      Object.keys(ws.case4_json?.classifications ?? {}).length < 4 ? 'Case 4: Missing Witness Classifications' : null,
      !ws.case4_json?.reconciliationChoiceId ? 'Case 4: Objective Reconciliation Selection' : null,
    ].filter(Boolean),
  };
}

/**
 * Transitions all unsubmitted team workspaces into immutable AUTO_SUBMITTED_PARTIAL submissions
 * cleanly upon round deadline expiration. Does NOT invent answers.
 */
export async function autoSubmitExpiredRound3Workspaces(reason = 'DEADLINE_EXPIRED'): Promise<number> {
  const roundRow = (await pool.query(`SELECT * FROM rounds WHERE id = 3`)).rows[0];
  if (!roundRow) return 0;
  const settings = extractBureauSettings(roundRow);
  const timer = computeStrictRound3Timer(roundRow, settings);
  if (!timer.isDeadlineExpired && reason === 'DEADLINE_EXPIRED') return 0;

  const cases = (await pool.query(`SELECT * FROM r3_bureau_cases WHERE is_active = TRUE ORDER BY case_number ASC`)).rows;

  const createdIds = await withTransaction(async (client) => {
    const newSubmissionIds: string[] = [];
    // Ensure every active/finalist team with a workspace (or all active teams if started) gets captured
    const teamsRes = await client.query<{ id: string }>(
      `SELECT id FROM teams WHERE status IN ('ACTIVE', 'FINALIST')`
    );
    for (const t of teamsRes.rows) {
      await ensureWorkspaceRow(t.id, client);
    }

    const pending = await client.query(
      `SELECT * FROM r3_bureau_team_workspaces WHERE submission_status = 'IN_PROGRESS' FOR UPDATE`
    );

    const serverStamp = roundRow.closes_at ? new Date(roundRow.closes_at) : new Date();

    for (const ws of pending.rows) {
      const alreadySub = await client.query(`SELECT id FROM r3_bureau_submissions WHERE team_id = $1`, [ws.team_id]);
      if (alreadySub.rows.length > 0) continue;

      const snapshot = buildSnapshotPayload(ws);
      const payloadStr = JSON.stringify(snapshot);
      const sha = crypto.createHash('sha256').update(payloadStr).digest('hex');
      const det = computeRound3LayerADeterministicScores(snapshot, cases);
      const receiptCode = `R3-P-${ws.team_id.slice(0, 6).toUpperCase()}-${sha.slice(0, 6).toUpperCase()}`;

      const subIns = await client.query<{ id: string }>(
        `INSERT INTO r3_bureau_submissions
          (team_id, submission_type, receipt_code, snapshot_json, payload_sha256,
           submitted_by_user_id, server_received_at, is_locked, is_test_record,
           deterministic_breakdown_json, deterministic_score, ai_grading_status)
         VALUES ($1, 'AUTO_SUBMITTED_PARTIAL', $2, $3, $4, NULL, $5, TRUE, $6, $7, $8, 'PENDING')
         ON CONFLICT (team_id) DO NOTHING
         RETURNING id`,
        [
          ws.team_id,
          receiptCode,
          JSON.stringify(snapshot),
          sha,
          serverStamp,
          settings.testMode.enabled,
          JSON.stringify(det.breakdown),
          det.deterministicTotal,
        ]
      );

      if (subIns.rows.length > 0) {
        const subId = subIns.rows[0].id;
        newSubmissionIds.push(subId);
        await client.query(
          `INSERT INTO r3_bureau_ai_grading_jobs (submission_id, status) VALUES ($1, 'QUEUED')`,
          [subId]
        );
        const autoScoreIns = await client.query<{ id: string }>(
          `INSERT INTO score_entries
            (team_id, round_id, category, points_delta, score_source, reason)
           VALUES ($1, 3, 'R3_BUREAU_FORENSICS', $2, 'AUTO_CALC', 'Cases 2-4 Automated Objective Score (deadline lock)')
           RETURNING id`,
          [ws.team_id, det.deterministicTotal]
        );
        await client.query(`UPDATE r3_bureau_submissions SET score_entry_id = $2 WHERE id = $1`, [subId, autoScoreIns.rows[0].id]);
        await client.query(
          `INSERT INTO round_participation (round_id, team_id, computed_total_score)
           VALUES (3, $1, $2)
           ON CONFLICT (round_id, team_id)
           DO UPDATE SET computed_total_score = COALESCE((
             SELECT SUM(points_delta) FROM score_entries WHERE round_id = 3 AND team_id = $1
                AND id NOT IN (SELECT supersedes_entry_id FROM score_entries WHERE supersedes_entry_id IS NOT NULL)
           ), 0)`,
          [ws.team_id, det.deterministicTotal]
        );
      }

      await client.query(
        `UPDATE r3_bureau_team_workspaces
            SET submission_status = 'AUTO_SUBMITTED_PARTIAL',
                submitted_at = $1,
                updated_at = NOW()
          WHERE id = $2`,
        [serverStamp, ws.id]
      );
    }

    if (roundRow.status === 'ACTIVE' && timer.isDeadlineExpired) {
      await client.query(
        `UPDATE r3_submissions SET status = 'LOCKED', locked_at = COALESCE(locked_at, $1) WHERE status = 'DRAFT'`,
        [serverStamp]
      );
      await client.query(
        `UPDATE rounds SET status = 'SUBMISSION_CLOSED', version = version + 1, updated_at = NOW() WHERE id = 3 AND status = 'ACTIVE'`
      );
      await client.query(
        `UPDATE event_state SET global_status = 'ROUND_LOCKED', version = version + 1, updated_at = NOW() WHERE id = 1 AND active_round_number = 3 AND global_status = 'ROUND_ACTIVE'`
      );
    }
    return newSubmissionIds;
  });

  if (createdIds.length > 0) {
    invalidateSnapshotCache();
    sseHub.emit('event:auth', 'round_update', { roundId: 3, type: 'R3_DEADLINE_AUTO_SUBMITTED', count: createdIds.length });
    scheduleAiGradingDrain();
  }
  return createdIds.length;
}

let aiDrainRunning = false;

export async function processNextRound3AiGradingJob(): Promise<boolean> {
  const job = await pool.query(
    `SELECT j.*, s.snapshot_json, s.submitted_by_user_id
       FROM r3_bureau_ai_grading_jobs j
       JOIN r3_bureau_submissions s ON s.id = j.submission_id
      WHERE j.status = 'QUEUED' AND j.attempts < j.max_attempts
      ORDER BY j.created_at ASC
      LIMIT 1`
  );
  if (job.rows.length === 0) return false;
  const row = job.rows[0];

  await pool.query(
    `UPDATE r3_bureau_ai_grading_jobs SET status = 'RUNNING', attempts = attempts + 1, started_at = NOW() WHERE id = $1`,
    [row.id]
  );
  await pool.query(`UPDATE r3_bureau_submissions SET ai_grading_status = 'RUNNING' WHERE id = $1`, [row.submission_id]);

  try {
    const cases = (await pool.query(`SELECT * FROM r3_bureau_cases WHERE is_active = TRUE ORDER BY case_number ASC`)).rows;
    const evalOut = await generateProvisionalReasoningEvaluations({
      snapshot: row.snapshot_json ?? {},
      cases,
      submitterUserId: row.submitted_by_user_id,
    });

    await pool.query(
      `UPDATE r3_bureau_submissions
          SET ai_grading_status = 'COMPLETED',
              ai_provisional_json = $1,
              ai_suggested_total = $2,
              ai_grading_error = NULL
        WHERE id = $3`,
      [JSON.stringify(evalOut), evalOut.suggestedFreeTextTotal, row.submission_id]
    );
    await pool.query(`UPDATE r3_bureau_ai_grading_jobs SET status = 'SUCCEEDED', completed_at = NOW() WHERE id = $1`, [row.id]);
  } catch (err: any) {
    const errMsg = String(err?.message || 'AI grading failed').slice(0, 300);
    const shouldRetry = Number(row.attempts) + 1 < Number(row.max_attempts);
    await pool.query(
      `UPDATE r3_bureau_ai_grading_jobs SET status = $1, last_error = $2, completed_at = NOW() WHERE id = $3`,
      [shouldRetry ? 'QUEUED' : 'FAILED', errMsg, row.id]
    );
    await pool.query(
      `UPDATE r3_bureau_submissions SET ai_grading_status = $1, ai_grading_error = $2 WHERE id = $3`,
      [shouldRetry ? 'PENDING' : 'FAILED', errMsg, row.submission_id]
    );
  }
  return true;
}

export function scheduleAiGradingDrain() {
  if (process.env.VITEST === 'true' || aiDrainRunning) return;
  aiDrainRunning = true;
  setImmediate(async () => {
    try {
      let processed = true;
      let guard = 0;
      while (processed && guard < 25) {
        processed = await processNextRound3AiGradingJob().catch(() => false);
        guard += 1;
      }
    } finally {
      aiDrainRunning = false;
    }
  });
}

let sweeperHandle: NodeJS.Timeout | null = null;
let sweeperInFlight = false;
export function startRound3DeadlineSweeper() {
  if (sweeperHandle) return;
  sweeperHandle = setInterval(() => {
    if (sweeperInFlight) return;
    sweeperInFlight = true;
    void (async () => {
      try {
        const snap = await getPublicEventSnapshot();
        const r3 = snap.rounds?.find((r: any) => r.id === 3);
        if (!r3 || r3.status !== 'ACTIVE' || !r3.closes_at || Date.now() <= new Date(r3.closes_at).getTime()) {
          return;
        }
        await autoSubmitExpiredRound3Workspaces('DEADLINE_EXPIRED');
      } finally {
        sweeperInFlight = false;
      }
    })().catch(() => {
      sweeperInFlight = false;
    });
  }, 2000);
  sweeperHandle.unref();
}

let r3BureauCatalogCache: { cases: any[]; evidence: any[]; expiresAtMs: number } | null = null;
let r3BureauCatalogInFlight: Promise<{ cases: any[]; evidence: any[] }> | null = null;
let r3BureauCacheGen = 0;

onSnapshotInvalidate(() => {
  r3BureauCacheGen += 1;
  r3BureauCatalogCache = null;
  r3BureauCatalogInFlight = null;
});

async function getCachedR3BureauCatalog() {
  if (process.env.VITEST !== 'true' && r3BureauCatalogCache && Date.now() < r3BureauCatalogCache.expiresAtMs) {
    return r3BureauCatalogCache;
  }
  if (r3BureauCatalogInFlight) return r3BureauCatalogInFlight;
  const gen = r3BureauCacheGen;
  const loader = Promise.all([
    // STRICT SECURITY: NEVER select secret answer keys for participants — only public choice lists for Cases 3 & 4!
    pool.query(
      `SELECT case_number, code, title, category, suggested_seconds, max_points, briefing_md, objective, prompt_config_json, public_rubric_json,
              jsonb_build_object(
                'inconsistencyChoices', answer_key_json->'inconsistencyChoices',
                'reconciliationChoices', answer_key_json->'reconciliationChoices'
              ) AS public_choices_json
         FROM r3_bureau_cases WHERE is_active = TRUE AND case_number <= 4 ORDER BY case_number ASC`
    ),
    pool.query(
      `SELECT id, evidence_code, case_number, evidence_type, title, subtitle, content_body, metadata_json, programmatic_variant, display_order
         FROM r3_bureau_evidence WHERE is_active = TRUE AND case_number <= 4 ORDER BY case_number ASC, display_order ASC`
    ),
  ])
    .then(([casesRes, evidenceRes]) => {
      const entry = { cases: casesRes.rows, evidence: evidenceRes.rows, expiresAtMs: Date.now() + 30_000 };
      if (r3BureauCacheGen === gen) r3BureauCatalogCache = entry;
      return entry;
    })
    .finally(() => {
      if (r3BureauCatalogInFlight === loader) r3BureauCatalogInFlight = null;
    });
  r3BureauCatalogInFlight = loader;
  return loader;
}

// ==========================================
// PARTICIPANT WORKSPACE & CONCURRENCY
// ==========================================
export async function getRound3BureauWorkspace(params: { teamId: string; userId: string }) {
  const snapshot = await getPublicEventSnapshot();
  let roundRow = snapshot.rounds?.find((r: any) => r.id === 3);
  if (!roundRow) {
    roundRow = (await pool.query(`SELECT * FROM rounds WHERE id = 3`)).rows[0];
  }
  if (!roundRow) throw Object.assign(new Error('Round 3 configuration not found.'), { statusCode: 404, code: 'NOT_FOUND' });

  const settings = extractBureauSettings(roundRow);
  let timer = computeStrictRound3Timer(roundRow, settings);

  if (timer.isDeadlineExpired) {
    await autoSubmitExpiredRound3Workspaces('DEADLINE_EXPIRED');
    const refreshedRound = (await pool.query(`SELECT * FROM rounds WHERE id = 3`)).rows[0];
    timer = computeStrictRound3Timer(refreshedRound, settings);
  }

  if (timer.roundStatus === 'LOCKED') {
    throw Object.assign(new Error('Round 3 has not been opened by Command yet.'), { statusCode: 403, code: 'ROUND_NOT_ACTIVE' });
  }

  const [ws, teamRes, membersRes, catalog, aiConvRes, submissionRes, cmsDoc, mediaManifestRes] = await Promise.all([
    ensureWorkspaceRow(params.teamId),
    pool.query(`SELECT id, team_code, team_name, designated_submitter_user_id FROM teams WHERE id = $1`, [params.teamId]),
    pool.query(
      `SELECT id, username, display_name FROM users WHERE team_id = $1 AND role_code = 'TEAM' ORDER BY created_at ASC`,
      [params.teamId]
    ),
    getCachedR3BureauCatalog(),
    // STRICT PRIVATE ISOLATION: query strictly by user_id (NOT team_id alone!) so teammates never see each other's chats
    pool.query(
      `SELECT id, case_number, turn_number, participant_prompt, assistant_reply, assistance_level_applied, injection_detected, provider_used, created_at
         FROM r3_bureau_ai_conversations WHERE user_id = $1 ORDER BY case_number ASC, turn_number ASC`,
      [params.userId]
    ),
    pool.query(
      `SELECT id, submission_type, receipt_code, server_received_at, payload_sha256, is_locked, snapshot_json
         FROM r3_bureau_submissions WHERE team_id = $1`,
      [params.teamId]
    ),
    ensureOperationFalseHorizonCmsDoc(),
    pool
      .query(
        `SELECT asset_key, case_number, evidence_code, title, description, current_version, participant_visible
           FROM r3_bureau_media_assets
          WHERE participant_visible = TRUE
          ORDER BY case_number ASC, asset_key ASC`
      )
      .then((r) => r.rows)
      .catch(() => []),
  ]);
  const casesRes = { rows: catalog.cases };
  const evidenceRes = { rows: catalog.evidence };
  const participantNarrative = sanitizeOperationFalseHorizonForParticipant(cmsDoc.publishedDoc);
  const supplementalMedia = mediaManifestRes
    .filter((m: any) => !['EV-1A', 'EV-1B', 'EV-1DIFF'].includes(String(m.asset_key)))
    .map((m: any) => ({
      assetKey: m.asset_key,
      caseNumber: Number(m.case_number),
      title: m.title,
      description: m.description,
      version: Number(m.current_version ?? 1),
      visualUrl: `/api/v1/round3/bureau/assets/${m.asset_key}`,
    }));

  const team = teamRes.rows[0];
  const isDesignatedSubmitter = Boolean(team?.designated_submitter_user_id && team.designated_submitter_user_id === params.userId);
  const subRow = submissionRes.rows[0] ?? null;

  return {
    round: {
      id: 3,
      title: roundRow.title,
      tagline: roundRow.tagline,
      status: timer.roundStatus,
    },
    narrative: participantNarrative,
    supplementalMedia,
    settings: {
      durationSeconds: timer.durationSeconds,
      phasePacingSeconds: settings.phasePacingSeconds,
      aiEnabled: settings.aiEnabled,
      aiAssistanceLevel: settings.aiAssistanceLevel,
      userRateLimitPerMin: settings.userRateLimitPerMin,
      teamRateLimitPerMin: settings.teamRateLimitPerMin,
      isTestMode: settings.testMode.enabled,
    },
    timer,
    team: {
      id: team.id,
      teamCode: team.team_code,
      teamName: team.team_name,
      designatedSubmitterUserId: team.designated_submitter_user_id,
      isDesignatedSubmitter,
      members: membersRes.rows.map((m) => ({
        userId: m.id,
        username: m.username,
        displayName: m.display_name,
        isDesignatedSubmitter: m.id === team.designated_submitter_user_id,
      })),
    },
    cases: casesRes.rows.map((c) => ({
      caseNumber: Number(c.case_number),
      code: c.code,
      title: c.title,
      category: c.category,
      suggestedSeconds: Number(c.suggested_seconds),
      maxPoints: Number(c.max_points),
      briefing: c.briefing_md,
      objective: c.objective,
      publicRubric: c.public_rubric_json,
      publicChoices: c.public_choices_json ?? {},
    })),
    evidence: evidenceRes.rows.map((e) => ({
      id: e.id,
      evidenceCode: e.evidence_code,
      caseNumber: Number(e.case_number),
      evidenceType: e.evidence_type,
      title: e.title,
      subtitle: e.subtitle,
      contentBody: e.content_body,
      metadata: e.metadata_json,
      visualUrl: e.evidence_type === 'IMAGE' || e.evidence_type === 'DIFF_IMAGE' ? `/api/v1/round3/bureau/assets/${e.evidence_code}` : null,
    })),
    workspace: {
      submissionStatus: subRow ? subRow.submission_type : ws.submission_status,
      case1: ws.case1_json ?? {},
      case1Version: Number(ws.case1_version),
      case2: ws.case2_json ?? {},
      case2Version: Number(ws.case2_version),
      case3: ws.case3_json ?? {},
      case3Version: Number(ws.case3_version),
      case4: ws.case4_json ?? {},
      case4Version: Number(ws.case4_version),
      case5: ws.case5_json ?? {},
      case5Version: Number(ws.case5_version),
      notesText: ws.notes_text ?? '',
      notesVersion: Number(ws.notes_version),
      bookmarks: Array.isArray(ws.bookmarks_json) ? ws.bookmarks_json : [],
      bookmarksVersion: Number(ws.bookmarks_version),
      lastSavedAt: ws.last_saved_at,
    },
    submission: subRow
      ? {
          id: subRow.id,
          submissionType: subRow.submission_type,
          receiptCode: subRow.receipt_code,
          serverReceivedAt: subRow.server_received_at,
          payloadSha256: subRow.payload_sha256,
          isLocked: Boolean(subRow.is_locked),
          incompleteFields: subRow.snapshot_json?.incompleteFields ?? [],
        }
      : null,
    privateAiHistory: aiConvRes.rows.map((a) => ({
      id: a.id,
      caseNumber: Number(a.case_number),
      turnNumber: Number(a.turn_number),
      participantPrompt: a.participant_prompt,
      assistantReply: a.assistant_reply,
      assistanceLevelApplied: Number(a.assistance_level_applied),
      injectionDetected: Boolean(a.injection_detected),
      providerUsed: a.provider_used,
      createdAt: a.created_at,
    })),
  };
}

export type SharedSectionKey = 'case1' | 'case2' | 'case3' | 'case4' | 'case5' | 'notes' | 'bookmarks';

const SECTION_COLUMNS: Record<SharedSectionKey, { dataCol: string; versionCol: string; isText?: boolean }> = {
  case1: { dataCol: 'case1_json', versionCol: 'case1_version' },
  case2: { dataCol: 'case2_json', versionCol: 'case2_version' },
  case3: { dataCol: 'case3_json', versionCol: 'case3_version' },
  case4: { dataCol: 'case4_json', versionCol: 'case4_version' },
  case5: { dataCol: 'case5_json', versionCol: 'case5_version' },
  notes: { dataCol: 'notes_text', versionCol: 'notes_version', isText: true },
  bookmarks: { dataCol: 'bookmarks_json', versionCol: 'bookmarks_version' },
};

export async function saveRound3WorkspaceSection(params: {
  teamId: string;
  userId: string;
  section: SharedSectionKey;
  expectedVersion: number;
  data: any;
  serverReceivedAt: Date;
}) {
  const cols = SECTION_COLUMNS[params.section];
  if (!cols) {
    throw Object.assign(new Error('Invalid workspace section.'), { statusCode: 400, code: 'INVALID_SECTION' });
  }

  return withTransaction(async (client) => {
    const roundRes = await client.query(
      `SELECT r.*, e.global_status FROM rounds r CROSS JOIN event_state e WHERE r.id = 3 AND e.id = 1 FOR UPDATE`
    );
    const roundRow = roundRes.rows[0];
    if (!roundRow || roundRow.global_status === 'EMERGENCY_PAUSED' || roundRow.paused_at !== null) {
      throw Object.assign(new Error('Round 3 is paused or unavailable.'), { statusCode: 403, code: 'ROUND_PAUSED' });
    }
    if (roundRow.status !== 'ACTIVE') {
      throw Object.assign(new Error('Round 3 is not open for editing.'), { statusCode: 403, code: 'ROUND_NOT_ACTIVE' });
    }

    // STRICT CUTOFF RULE (Part 2.5): server_received_at <= round_closes_at (ZERO grace period)
    if (roundRow.closes_at && params.serverReceivedAt.getTime() > new Date(roundRow.closes_at).getTime()) {
      throw Object.assign(
        new Error('Round 3 deadline expired before server received this request.'),
        { statusCode: 403, code: 'DEADLINE_PASSED' }
      );
    }

    await ensureWorkspaceRow(params.teamId, client);
    const ws = (
      await client.query(`SELECT * FROM r3_bureau_team_workspaces WHERE team_id = $1 FOR UPDATE`, [params.teamId])
    ).rows[0];

    if (ws.submission_status !== 'IN_PROGRESS') {
      throw Object.assign(new Error('Team workspace is already locked and submitted.'), {
        statusCode: 409,
        code: 'ALREADY_LOCKED',
      });
    }

    const currentVersion = Number(ws[cols.versionCol]);
    if (params.expectedVersion !== currentVersion) {
      throw Object.assign(
        new Error(`A teammate saved a newer version (v${currentVersion}) of ${params.section}. Reload or merge your unsaved changes.`),
        {
          statusCode: 409,
          code: 'VERSION_CONFLICT',
          details: {
            section: params.section,
            latestVersion: currentVersion,
            latestData: ws[cols.dataCol],
          },
        }
      );
    }

    const nextVersion = currentVersion + 1;
    const val = cols.isText ? String(params.data ?? '') : JSON.stringify(params.data ?? (params.section === 'bookmarks' ? [] : {}));
    const updated = (
      await client.query(
        `UPDATE r3_bureau_team_workspaces
            SET ${cols.dataCol} = $1,
                ${cols.versionCol} = $2,
                last_saved_at = NOW(),
                updated_by_user_id = $3,
                updated_at = NOW()
          WHERE id = $4
          RETURNING *`,
        [val, nextVersion, params.userId, ws.id]
      )
    ).rows[0];

    return {
      section: params.section,
      version: nextVersion,
      data: updated[cols.dataCol],
      lastSavedAt: updated.last_saved_at,
    };
  });
}

export async function submitRound3BureauFinal(params: {
  teamId: string;
  userId: string;
  confirmSubmission: boolean;
  idempotencyKey?: string;
  serverReceivedAt: Date;
}) {
  if (!params.confirmSubmission) {
    throw Object.assign(new Error('Explicit submission confirmation required.'), { statusCode: 400, code: 'CONFIRMATION_REQUIRED' });
  }

  const result = await withTransaction(async (client) => {
    const roundRow = (
      await client.query(`SELECT r.*, e.global_status FROM rounds r CROSS JOIN event_state e WHERE r.id = 3 AND e.id = 1 FOR UPDATE`)
    ).rows[0];
    if (!roundRow || roundRow.status !== 'ACTIVE' || roundRow.global_status === 'EMERGENCY_PAUSED' || roundRow.paused_at !== null) {
      throw Object.assign(new Error('Round 3 is not open for submissions.'), { statusCode: 403, code: 'ROUND_NOT_ACTIVE' });
    }

    // Strict deadline check: server_received_at <= round_closes_at (zero grace period)
    if (roundRow.closes_at && params.serverReceivedAt.getTime() > new Date(roundRow.closes_at).getTime()) {
      throw Object.assign(
        new Error('Round 3 deadline has expired (`server_received_at > round_closes_at`). Late manual submissions are rejected.'),
        { statusCode: 403, code: 'DEADLINE_PASSED' }
      );
    }

    // Check designated Team Submitter permission (Part 2.2)
    const teamRow = (await client.query(`SELECT * FROM teams WHERE id = $1 FOR UPDATE`, [params.teamId])).rows[0];
    if (!teamRow) {
      throw Object.assign(new Error('Team not found.'), { statusCode: 404, code: 'TEAM_NOT_FOUND' });
    }
    if (teamRow.designated_submitter_user_id !== params.userId) {
      throw Object.assign(
        new Error('Only your team\'s designated Team Submitter can lock the final official investigation report.'),
        { statusCode: 403, code: 'NOT_DESIGNATED_SUBMITTER' }
      );
    }

    // Idempotency replay check
    if (params.idempotencyKey) {
      const replay = (
        await client.query(`SELECT * FROM r3_bureau_submissions WHERE team_id = $1 AND idempotency_key = $2`, [
          params.teamId,
          params.idempotencyKey,
        ])
      ).rows[0];
      if (replay) {
        return { replayed: true, submission: replay };
      }
    }

    const existingSub = (await client.query(`SELECT * FROM r3_bureau_submissions WHERE team_id = $1`, [params.teamId])).rows[0];
    if (existingSub) {
      throw Object.assign(new Error('Official Round 3 submission has already been locked.'), {
        statusCode: 409,
        code: 'ALREADY_SUBMITTED',
      });
    }

    const ws = await ensureWorkspaceRow(params.teamId, client);
    const cases = (await client.query(`SELECT * FROM r3_bureau_cases WHERE is_active = TRUE ORDER BY case_number ASC`)).rows;
    const settings = extractBureauSettings(roundRow);
    const snapshot = buildSnapshotPayload(ws);
    const sha = crypto.createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
    const det = computeRound3LayerADeterministicScores(snapshot, cases);
    const receiptCode = `R3-${params.teamId.slice(0, 6).toUpperCase()}-${sha.slice(0, 8).toUpperCase()}`;

    const insSub = (
      await client.query(
        `INSERT INTO r3_bureau_submissions
          (team_id, submission_type, receipt_code, idempotency_key, snapshot_json, payload_sha256,
           submitted_by_user_id, server_received_at, is_locked, is_test_record,
           deterministic_breakdown_json, deterministic_score, ai_grading_status)
         VALUES ($1, 'OFFICIAL_SUBMITTED', $2, $3, $4, $5, $6, $7, TRUE, $8, $9, $10, 'PENDING')
         RETURNING *`,
        [
          params.teamId,
          receiptCode,
          params.idempotencyKey ?? null,
          JSON.stringify(snapshot),
          sha,
          params.userId,
          params.serverReceivedAt,
          settings.testMode.enabled,
          JSON.stringify(det.breakdown),
          det.deterministicTotal,
        ]
      )
    ).rows[0];

    await client.query(
      `UPDATE r3_bureau_team_workspaces
          SET submission_status = 'SUBMITTED',
              submitted_at = $1,
              submitted_by_user_id = $2,
              updated_at = NOW()
        WHERE id = $3`,
      [params.serverReceivedAt, params.userId, ws.id]
    );

    await client.query(`INSERT INTO r3_bureau_ai_grading_jobs (submission_id, status) VALUES ($1, 'QUEUED')`, [insSub.id]);

    // Immediately commit automated Cases 2-4 deterministic score into score_entries & round_participation
    const autoEntryRes = await client.query<{ id: string }>(
      `INSERT INTO score_entries
        (team_id, round_id, category, points_delta, score_source, actor_user_id, reason)
       VALUES ($1, 3, 'R3_BUREAU_FORENSICS', $2, 'AUTO_CALC', $3, 'Cases 2-4 Automated Objective Score')
       RETURNING id`,
      [params.teamId, det.deterministicTotal, params.userId]
    );
    await client.query(`UPDATE r3_bureau_submissions SET score_entry_id = $2 WHERE id = $1`, [insSub.id, autoEntryRes.rows[0].id]);
    await client.query(
      `INSERT INTO round_participation (round_id, team_id, eligibility_status, computed_total_score)
       VALUES (3, $1, 'ELIGIBLE', $2)
       ON CONFLICT (round_id, team_id)
       DO UPDATE SET computed_total_score = COALESCE((
         SELECT SUM(points_delta) FROM score_entries WHERE round_id = 3 AND team_id = $1
            AND id NOT IN (SELECT supersedes_entry_id FROM score_entries WHERE supersedes_entry_id IS NOT NULL)
       ), 0)`,
      [params.teamId, det.deterministicTotal]
    );

    await writeAuditLog(
      {
        actorUserId: params.userId,
        actorRole: 'TEAM',
        actionType: 'R3_BUREAU_OFFICIAL_SUBMITTED',
        targetEntity: 'R3_BUREAU_SUBMISSION',
        targetId: insSub.id,
        details: { teamId: params.teamId, receiptCode, deterministicScore: det.deterministicTotal },
      },
      client
    );

    return { replayed: false, submission: insSub };
  });

  if (!result.replayed) {
    scheduleAiGradingDrain();
    invalidateSnapshotCache();
    sseHub.emit('event:auth', 'round_update', { roundId: 3, type: 'R3_SUBMITTED', teamId: params.teamId });
  }

  return {
    replayed: result.replayed,
    receipt: {
      submissionId: result.submission.id,
      receiptCode: result.submission.receipt_code,
      submissionType: result.submission.submission_type,
      serverReceivedAt: result.submission.server_received_at,
      payloadSha256: result.submission.payload_sha256,
      aiGradingStatus: result.submission.ai_grading_status,
      incompleteFields: result.submission.snapshot_json?.incompleteFields ?? [],
    },
  };
}

export async function askParticipantPrivateAssistant(params: {
  teamId: string;
  userId: string;
  caseNumber: number;
  question: string;
}) {
  const roundRow = (await pool.query(`SELECT * FROM rounds WHERE id = 3`)).rows[0];
  if (!roundRow || roundRow.status !== 'ACTIVE' || roundRow.paused_at !== null) {
    throw Object.assign(new Error('Round 3 is not active.'), { statusCode: 403, code: 'ROUND_NOT_ACTIVE' });
  }
  const settings = extractBureauSettings(roundRow);
  const timer = computeStrictRound3Timer(roundRow, settings);
  if (timer.isDeadlineExpired) {
    throw Object.assign(new Error('Round 3 deadline expired.'), { statusCode: 403, code: 'DEADLINE_PASSED' });
  }
  if (!settings.aiEnabled) {
    throw Object.assign(new Error('AI Investigation Assistant is disabled for this session.'), { statusCode: 403, code: 'AI_DISABLED' });
  }

  const [caseRow, evidenceRows, historyRows] = await Promise.all([
    pool.query(`SELECT case_number, title, objective, briefing_md FROM r3_bureau_cases WHERE case_number = $1 AND is_active = TRUE`, [params.caseNumber]),
    pool.query(`SELECT evidence_code, title, subtitle, content_body FROM r3_bureau_evidence WHERE case_number = $1 AND is_active = TRUE`, [params.caseNumber]),
    pool.query(
      `SELECT participant_prompt, assistant_reply
         FROM r3_bureau_ai_conversations
        WHERE user_id = $1 AND case_number = $2
        ORDER BY turn_number ASC`,
      [params.userId, params.caseNumber]
    ),
  ]);

  if (caseRow.rows.length === 0) {
    throw Object.assign(new Error('Case not found.'), { statusCode: 404, code: 'CASE_NOT_FOUND' });
  }
  const c = caseRow.rows[0];

  const aiOut = await askBureauInvestigationAssistant({
    userId: params.userId,
    teamId: params.teamId,
    caseNumber: params.caseNumber,
    caseTitle: c.title,
    caseObjective: c.objective,
    publicBriefing: c.briefing_md,
    publicEvidenceSummaries: evidenceRows.rows.map((e) => `[${e.evidence_code}] ${e.title}: ${e.content_body}`),
    question: params.question,
    assistanceLevel: settings.aiAssistanceLevel,
    userPerMin: settings.userRateLimitPerMin,
    teamPerMin: settings.teamRateLimitPerMin,
    history: historyRows.rows,
  });

  const nextTurn = historyRows.rows.length + 1;
  const saved = (
    await pool.query(
      `INSERT INTO r3_bureau_ai_conversations
        (team_id, user_id, case_number, turn_number, participant_prompt, assistant_reply,
         assistance_level_applied, injection_detected, injection_flags_json, provider_used, latency_ms)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       RETURNING id, case_number, turn_number, participant_prompt, assistant_reply, assistance_level_applied, injection_detected, provider_used, created_at`,
      [
        params.teamId,
        params.userId,
        params.caseNumber,
        nextTurn,
        params.question.trim(),
        aiOut.replyText,
        settings.aiAssistanceLevel,
        aiOut.injectionDetected,
        JSON.stringify(aiOut.injectionFlags),
        aiOut.providerUsed,
        aiOut.latencyMs,
      ]
    )
  ).rows[0];

  if (aiOut.injectionDetected) {
    await writeAuditLog({
      actorUserId: params.userId,
      actorRole: 'TEAM',
      actionType: 'R3_AI_BOUNDARY_ALERT',
      targetEntity: 'R3_CASE',
      targetId: String(params.caseNumber),
      details: { teamId: params.teamId, flags: aiOut.injectionFlags },
    });
  }

  return {
    turn: {
      id: saved.id,
      caseNumber: Number(saved.case_number),
      turnNumber: Number(saved.turn_number),
      participantPrompt: saved.participant_prompt,
      assistantReply: saved.assistant_reply,
      assistanceLevelApplied: Number(saved.assistance_level_applied),
      injectionDetected: Boolean(saved.injection_detected),
      providerUsed: saved.provider_used,
      createdAt: saved.created_at,
    },
  };
}

// ==========================================
// JUDGE CONSOLE (COLLISION GUARD & AUDITS)
// ==========================================
export async function getRound3BureauJudgeSubmissions() {
  await autoSubmitExpiredRound3Workspaces('DEADLINE_EXPIRED').catch(() => {});

  const { rows } = await pool.query(
    `SELECT s.*, t.team_code, t.team_name, u.display_name AS submitter_name, j.display_name AS judge_name
       FROM r3_bureau_submissions s
       JOIN teams t ON t.id = s.team_id
       LEFT JOIN users u ON u.id = s.submitted_by_user_id
       LEFT JOIN users j ON j.id = s.finalized_by_judge_id
      ORDER BY s.server_received_at ASC`
  );

  return {
    submissions: rows.map((r) => {
      const c1Tech = String(
        r.snapshot_json?.case1?.technicalExplanation || r.snapshot_json?.case1?.explanation || ''
      ).trim();
      const c1JudgeVal = r.judge_scores_json?.c1_explanation;
      return {
        submissionId: r.id,
        teamId: r.team_id,
        teamCode: r.team_code,
        teamName: r.team_name,
        submissionType: r.submission_type,
        receiptCode: r.receipt_code,
        submitterName: r.submitter_name || 'Auto-Deadline Lock',
        serverReceivedAt: r.server_received_at,
        isTestRecord: Boolean(r.is_test_record),
        incompleteFieldsCount: Array.isArray(r.snapshot_json?.incompleteFields) ? r.snapshot_json.incompleteFields.length : 0,
        hasTechnicalExplanation: c1Tech.length > 0,
        explanationPreview: c1Tech.slice(0, 140),
        deterministicScore: Number(r.deterministic_score),
        aiGradingStatus: r.ai_grading_status,
        aiSuggestedTotal: r.ai_suggested_total !== null && r.ai_suggested_total !== undefined ? Number(r.ai_suggested_total) : null,
        judgeVersion: Number(r.judge_version),
        case1JudgeScore: c1JudgeVal !== undefined && c1JudgeVal !== null ? Number(c1JudgeVal) : null,
        evaluationStatus: r.finalized_at ? 'EVALUATED' : 'NOT_EVALUATED',
        finalTotalScore: r.final_total_score !== null && r.final_total_score !== undefined ? Number(r.final_total_score) : null,
        judgeName: r.judge_name ?? null,
        finalizedAt: r.finalized_at ?? null,
      };
    }),
  };
}

export async function getRound3BureauJudgeDetail(submissionId: string) {
  const row = (
    await pool.query(
      `SELECT s.*, t.team_code, t.team_name, u.display_name AS submitter_name, j.display_name AS judge_name
         FROM r3_bureau_submissions s
         JOIN teams t ON t.id = s.team_id
         LEFT JOIN users u ON u.id = s.submitted_by_user_id
         LEFT JOIN users j ON j.id = s.finalized_by_judge_id
        WHERE s.id = $1`,
      [submissionId]
    )
  ).rows[0];
  if (!row) throw Object.assign(new Error('Submission not found.'), { statusCode: 404, code: 'SUBMISSION_NOT_FOUND' });

  const [casesRes, evidenceRes, auditsRes, cmsDoc] = await Promise.all([
    pool.query(`SELECT * FROM r3_bureau_cases WHERE is_active = TRUE ORDER BY case_number ASC`),
    pool.query(`SELECT * FROM r3_bureau_evidence WHERE is_active = TRUE ORDER BY case_number ASC, display_order ASC`),
    pool.query(
      `SELECT a.*, u.display_name AS actor_name
         FROM r3_bureau_judge_audits a
         JOIN users u ON u.id = a.actor_user_id
        WHERE a.submission_id = $1
        ORDER BY a.created_at DESC`,
      [submissionId]
    ),
    ensureOperationFalseHorizonCmsDoc(),
  ]);

  const c1Case = casesRes.rows.find((c: any) => Number(c.case_number) === 1);
  const c1TechText = String(
    row.snapshot_json?.case1?.technicalExplanation || row.snapshot_json?.case1?.explanation || ''
  ).trim();

  return {
    submission: {
      submissionId: row.id,
      teamId: row.team_id,
      teamCode: row.team_code,
      teamName: row.team_name,
      submitterName: row.submitter_name || 'Auto-Deadline Lock',
      submissionType: row.submission_type,
      receiptCode: row.receipt_code,
      serverReceivedAt: row.server_received_at,
      payloadSha256: row.payload_sha256,
      snapshot: row.snapshot_json,
      case1CompromisedImage: row.snapshot_json?.case1?.compromisedImage ?? null,
      case1TechnicalExplanation: c1TechText,
      case1IdealExplanation: String(
        c1Case?.answer_key_json?.idealExplanation ||
          'EV-1B swaps the chest crest (yellow upright -> red inverted crossed), crate seal (LOCKED -> BYPASS), and checksum (CHK-4A19 -> CHK-9B42) inside an identical 960x640 layout.'
      ),
      case1JudgeRubric: cmsDoc.publishedDoc.case1JudgeRubric,
      case1EvidenceAssets: ['EV-1A', 'EV-1B', 'EV-1DIFF'],
      deterministicBreakdown: row.deterministic_breakdown_json,
      deterministicScore: Number(row.deterministic_score),
      aiGradingStatus: row.ai_grading_status,
      aiProvisional: row.ai_provisional_json,
      aiSuggestedTotal: row.ai_suggested_total !== null && row.ai_suggested_total !== undefined ? Number(row.ai_suggested_total) : null,
      aiGradingError: row.ai_grading_error,
      judgeVersion: Number(row.judge_version),
      judgeScores: row.judge_scores_json,
      finalTotalScore: row.final_total_score !== null && row.final_total_score !== undefined ? Number(row.final_total_score) : null,
      judgeComments: row.judge_comments ?? '',
      judgeName: row.judge_name ?? null,
      finalizedAt: row.finalized_at,
    },
    cases: casesRes.rows,
    evidence: evidenceRes.rows,
    audits: auditsRes.rows,
  };
}

export async function saveRound3BureauJudgeScore(params: {
  submissionId: string;
  judgeUserId: string;
  expectedJudgeVersion: number;
  freeTextScores: Record<string, number>;
  judgeComments: string;
  overrideReason?: string;
}) {
  // Judges evaluate ONLY Case 1 Technical Explanation (0..25 pts); Cases 2-4 (0..75 pts) are auto-scored!
  const MAX_BY_CRITERION: Record<string, number> = {
    c1_explanation: 25,
  };

  let freeTextTotal = 0;
  const cleanFreeText: Record<string, number> = {};
  for (const [k, maxPts] of Object.entries(MAX_BY_CRITERION)) {
    const val = Number(params.freeTextScores[k] ?? 0);
    if (!Number.isFinite(val) || val < 0 || val > maxPts) {
      throw Object.assign(new Error(`Score for "${k}" must be between 0 and ${maxPts}.`), {
        statusCode: 400,
        code: 'INVALID_SCORE_RANGE',
      });
    }
    cleanFreeText[k] = Number(val.toFixed(2));
    freeTextTotal += cleanFreeText[k];
  }

  const subCheck = (await pool.query(`SELECT * FROM r3_bureau_submissions WHERE id = $1`, [params.submissionId])).rows[0];
  if (!subCheck) throw Object.assign(new Error('Submission not found.'), { statusCode: 404, code: 'SUBMISSION_NOT_FOUND' });
  if (Number(subCheck.judge_version) !== params.expectedJudgeVersion) {
    throw Object.assign(
      new Error('Another judge saved changes concurrently. Reload latest evaluation before saving.'),
      { statusCode: 409, code: 'JUDGE_EDIT_CONFLICT', details: { latestJudgeVersion: Number(subCheck.judge_version) } }
    );
  }
  if (subCheck.finalized_at && (!params.overrideReason || params.overrideReason.trim().length < 5)) {
    throw Object.assign(new Error('Mandatory override reason (min 5 chars) required to update finalized evaluation.'), {
      statusCode: 400,
      code: 'OVERRIDE_REASON_REQUIRED',
    });
  }

  const detScore = Number(subCheck.deterministic_score ?? 0);
  const grandTotal = Math.min(100, Number((detScore + freeTextTotal).toFixed(2)));

  // Record append-only ledger score entry cleanly
  const scoreRes = await appendScoreEntry({
    teamId: subCheck.team_id,
    roundId: 3,
    category: 'R3_BUREAU_FORENSICS',
    pointsDelta: grandTotal,
    scoreSource: 'HUMAN_JUDGE',
    actorUserId: params.judgeUserId,
    reason: params.overrideReason?.trim() || params.judgeComments.trim() || 'Round 3 Forensic Investigation Evaluated',
    supersedesEntryId: subCheck.score_entry_id ?? undefined,
  });

  const saved = await withTransaction(async (client) => {
    const locked = (
      await client.query(`SELECT * FROM r3_bureau_submissions WHERE id = $1 FOR UPDATE`, [params.submissionId])
    ).rows[0];
    if (Number(locked.judge_version) !== params.expectedJudgeVersion) {
      throw Object.assign(new Error('Judge edit conflict detected during commit.'), {
        statusCode: 409,
        code: 'JUDGE_EDIT_CONFLICT',
      });
    }

    const nextVer = Number(locked.judge_version) + 1;
    const upd = (
      await client.query(
        `UPDATE r3_bureau_submissions
            SET judge_scores_json = $1,
                final_total_score = $2,
                judge_comments = $3,
                judge_version = $4,
                finalized_by_judge_id = $5,
                finalized_at = NOW(),
                score_entry_id = $6
          WHERE id = $7
          RETURNING *`,
        [JSON.stringify(cleanFreeText), grandTotal, params.judgeComments.trim(), nextVer, params.judgeUserId, scoreRes.entry.id, params.submissionId]
      )
    ).rows[0];

    await client.query(
      `INSERT INTO r3_bureau_judge_audits
        (submission_id, actor_user_id, action_type, previous_total_score, new_total_score, previous_scores_json, new_scores_json, reason)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        params.submissionId,
        params.judgeUserId,
        locked.finalized_at ? 'JUDGE_OVERRIDE' : 'FINAL_EVALUATION',
        locked.final_total_score !== null ? Number(locked.final_total_score) : null,
        grandTotal,
        locked.judge_scores_json ? JSON.stringify(locked.judge_scores_json) : null,
        JSON.stringify(cleanFreeText),
        params.overrideReason?.trim() || 'Initial judge confirmation',
      ]
    );

    return upd;
  });

  invalidateSnapshotCache();
  await notifyLeaderboardUpdate(3).catch(() => {});
  return saved;
}

// ==========================================
// ADMIN CMS, VALIDATION & TEST MODE
// ==========================================
export async function validateRound3BureauCms(): Promise<{ valid: boolean; checks: Array<{ name: string; ok: boolean; detail: string }> }> {
  const roundRow = (await pool.query(`SELECT * FROM rounds WHERE id = 3`)).rows[0];
  const settings = extractBureauSettings(roundRow);
  const cases = (await pool.query(`SELECT * FROM r3_bureau_cases WHERE is_active = TRUE ORDER BY case_number ASC`)).rows;
  const evidence = (await pool.query(`SELECT * FROM r3_bureau_evidence WHERE is_active = TRUE`)).rows;

  const checks: Array<{ name: string; ok: boolean; detail: string }> = [];

  const activeCases = cases.filter((c) => Number(c.case_number) <= 4);
  checks.push({ name: 'Cases 1–4 Present', ok: activeCases.length === 4, detail: `Found ${activeCases.length}/4 active cases (Case 5 disabled).` });
  const sumMax = activeCases.reduce((s, c) => s + Number(c.max_points ?? 0), 0);
  checks.push({ name: 'Total Points Equal 100', ok: Math.abs(sumMax - 100) < 0.01, detail: `Total points = ${sumMax}/100.` });

  const case1Pair = await validateCase1ForensicPair();
  checks.push({
    name: 'Case 1 Visual Pair Diff Verified',
    ok: case1Pair.valid,
    detail: case1Pair.valid ? `Verified ${case1Pair.changedPixels} differing pixels on EV-1A vs EV-1B.` : (case1Pair.reason || 'Invalid'),
  });

  const c2 = activeCases.find((c) => Number(c.case_number) === 2);
  const c2Keys = Object.keys(c2?.answer_key_json?.classifications ?? {});
  checks.push({ name: 'Case 2 Five Source Keys', ok: c2Keys.length === 5, detail: `${c2Keys.length}/5 source classifications defined.` });

  const c3 = activeCases.find((c) => Number(c.case_number) === 3);
  const c3Order = c3?.answer_key_json?.correctOrder ?? [];
  const evtRows = evidence.filter((e) => Number(e.case_number) === 3 && e.evidence_type === 'TIMELINE_EVENT');
  const utcTimes = evtRows.map((e) => ({ id: e.evidence_code, ms: Date.parse(e.metadata_json?.occurredAtUtc ?? '') })).sort((a, b) => a.ms - b.ms);
  const timelineConsistent =
    c3Order.length === 6 &&
    utcTimes.length === 6 &&
    c3Order.every((id: string, idx: number) => utcTimes[idx]?.id === id && Number.isFinite(utcTimes[idx].ms));
  checks.push({ name: 'Case 3 Timeline UTC Consistency', ok: timelineConsistent, detail: timelineConsistent ? 'All 6 UTC timestamps strictly ordered and consistent.' : 'Timeline mismatch or missing UTC dates.' });

  const c4 = activeCases.find((c) => Number(c.case_number) === 4);
  const c4Keys = Object.keys(c4?.answer_key_json?.classifications ?? {});
  checks.push({ name: 'Case 4 Four Witness Keys', ok: c4Keys.length === 4, detail: `${c4Keys.length}/4 witness classifications defined.` });

  const pacSum =
    settings.phasePacingSeconds.briefing +
    settings.phasePacingSeconds.case1 +
    settings.phasePacingSeconds.case2 +
    settings.phasePacingSeconds.case3 +
    settings.phasePacingSeconds.case4 +
    settings.phasePacingSeconds.review;
  checks.push({
    name: 'Duration & Phase Pacing Align',
    ok: pacSum <= settings.durationSeconds,
    detail: `Advisory phase pacing sums to ${pacSum}s inside ${settings.durationSeconds}s window.`,
  });

  return { valid: checks.every((c) => c.ok), checks };
}

export async function ensureOperationFalseHorizonCmsDoc(): Promise<{
  draftDoc: OperationFalseHorizonDocument;
  publishedDoc: OperationFalseHorizonDocument;
  currentVersion: number;
  updatedAt: string | null;
  publishedAt: string | null;
}> {
  const existing = await pool
    .query(`SELECT * FROM r3_bureau_cms_documents WHERE id = 1`)
    .then((r) => r.rows[0])
    .catch(() => null);

  if (existing?.draft_json && existing?.published_json) {
    return {
      draftDoc: existing.draft_json as OperationFalseHorizonDocument,
      publishedDoc: existing.published_json as OperationFalseHorizonDocument,
      currentVersion: Number(existing.current_version ?? 1),
      updatedAt: existing.updated_at ?? null,
      publishedAt: existing.published_at ?? null,
    };
  }

  const defJson = JSON.stringify(DEFAULT_OPERATION_FALSE_HORIZON_DOC);
  try {
    const ins = (
      await pool.query(
        `INSERT INTO r3_bureau_cms_documents (id, draft_json, published_json, current_version)
         VALUES (1, $1::jsonb, $1::jsonb, 1)
         ON CONFLICT (id) DO UPDATE SET updated_at = r3_bureau_cms_documents.updated_at
         RETURNING *`,
        [defJson]
      )
    ).rows[0];
    const verCount = await pool.query(`SELECT COUNT(*)::int AS cnt FROM r3_bureau_cms_versions`).catch(() => ({ rows: [{ cnt: 1 }] }));
    if (Number(verCount.rows[0]?.cnt ?? 0) === 0) {
      const [casesRes, evRes] = await Promise.all([
        pool.query(`SELECT * FROM r3_bureau_cases ORDER BY case_number ASC`),
        pool.query(`SELECT * FROM r3_bureau_evidence ORDER BY case_number ASC, display_order ASC`),
      ]);
      await pool.query(
        `INSERT INTO r3_bureau_cms_versions (version_number, snapshot_json, cases_snapshot_json, evidence_snapshot_json, change_summary)
         VALUES (1, $1::jsonb, $2::jsonb, $3::jsonb, 'Initial Operation False Horizon Baseline')`,
        [defJson, JSON.stringify(casesRes.rows), JSON.stringify(evRes.rows)]
      );
    }
    return {
      draftDoc: (ins?.draft_json ?? DEFAULT_OPERATION_FALSE_HORIZON_DOC) as OperationFalseHorizonDocument,
      publishedDoc: (ins?.published_json ?? DEFAULT_OPERATION_FALSE_HORIZON_DOC) as OperationFalseHorizonDocument,
      currentVersion: Number(ins?.current_version ?? 1),
      updatedAt: ins?.updated_at ?? null,
      publishedAt: ins?.published_at ?? null,
    };
  } catch {
    return {
      draftDoc: DEFAULT_OPERATION_FALSE_HORIZON_DOC,
      publishedDoc: DEFAULT_OPERATION_FALSE_HORIZON_DOC,
      currentVersion: 1,
      updatedAt: null,
      publishedAt: null,
    };
  }
}

export async function getRound3BureauCmsState() {
  const cmsDoc = await ensureOperationFalseHorizonCmsDoc();
  const roundRow = (await pool.query(`SELECT * FROM rounds WHERE id = 3`)).rows[0];
  const [casesRes, evRes, validation, mediaManifestRes, versionsRes] = await Promise.all([
    pool.query(`SELECT * FROM r3_bureau_cases ORDER BY case_number ASC`),
    pool.query(`SELECT * FROM r3_bureau_evidence ORDER BY case_number ASC, display_order ASC`),
    validateRound3BureauCms(),
    pool
      .query(`SELECT * FROM r3_bureau_media_assets ORDER BY case_number ASC, asset_key ASC`)
      .then((r) => r.rows)
      .catch(() => []),
    pool
      .query(
        `SELECT v.id, v.version_number, v.change_summary, v.created_at, u.display_name AS author_name
           FROM r3_bureau_cms_versions v
           LEFT JOIN users u ON u.id = v.created_by
          ORDER BY v.version_number DESC
          LIMIT 25`
      )
      .then((r) => r.rows)
      .catch(() => []),
  ]);
  return {
    round: roundRow,
    settings: extractBureauSettings(roundRow),
    cases: casesRes.rows,
    evidence: evRes.rows,
    validation,
    draftDocument: cmsDoc.draftDoc,
    publishedDocument: cmsDoc.publishedDoc,
    currentVersion: cmsDoc.currentVersion,
    updatedAt: cmsDoc.updatedAt,
    publishedAt: cmsDoc.publishedAt,
    mediaManifest: mediaManifestRes.map((m: any) => ({
      ...m,
      previewUrl: `/api/v1/round3/bureau/assets/${m.asset_key}`,
    })),
    versionHistory: versionsRes,
  };
}

export async function updateRound3BureauCmsConfig(params: {
  title: string;
  tagline: string;
  durationSeconds: number;
  aiEnabled: boolean;
  aiAssistanceLevel: BureauAssistanceLevel;
  userRateLimitPerMin: number;
  teamRateLimitPerMin: number;
  published: boolean;
  actorUserId: string;
  actorRole: string;
}) {
  const validation = await validateRound3BureauCms();
  if (params.published && !validation.valid) {
    throw Object.assign(new Error('Cannot publish Round 3 while critical CMS validation checks fail.'), {
      statusCode: 400,
      code: 'R3_CMS_VALIDATION_FAILED',
      details: { checks: validation.checks },
    });
  }

  await withTransaction(async (client) => {
    const prev = (await client.query(`SELECT config_json FROM rounds WHERE id = 3 FOR UPDATE`)).rows[0]?.config_json ?? {};
    const merged = {
      ...prev,
      duration_seconds: params.durationSeconds,
      ai_enabled: params.aiEnabled,
      ai_assistance_level: params.aiAssistanceLevel,
      ai_rate_limits: { userPerMin: params.userRateLimitPerMin, teamPerMin: params.teamRateLimitPerMin },
      published: params.published,
    };
    await client.query(
      `UPDATE rounds SET title = $1, tagline = $2, config_json = $3, grace_buffer_seconds = 0, updated_at = NOW() WHERE id = 3`,
      [params.title.trim(), params.tagline.trim(), JSON.stringify(merged)]
    );
    await writeAuditLog(
      {
        actorUserId: params.actorUserId,
        actorRole: params.actorRole,
        actionType: 'R3_BUREAU_CMS_UPDATED',
        targetEntity: 'ROUND',
        targetId: '3',
        details: { durationSeconds: params.durationSeconds, aiAssistanceLevel: params.aiAssistanceLevel, published: params.published },
      },
      client
    );
  });

  invalidateSnapshotCache();
  return getRound3BureauCmsState();
}

export async function configureAcceleratedTestMode(params: {
  enabled: boolean;
  acceleratedDurationSeconds: number;
  resetExistingWorkspaces?: boolean;
  actorUserId: string;
  actorRole: string;
}) {
  await withTransaction(async (client) => {
    await client.query(`SET LOCAL app.allow_admin_purge = 'on'`);
    const prev = (await client.query(`SELECT config_json FROM rounds WHERE id = 3 FOR UPDATE`)).rows[0]?.config_json ?? {};
    const merged = {
      ...prev,
      test_mode: {
        enabled: params.enabled,
        accelerated_duration_seconds: Math.max(5, Math.min(600, params.acceleratedDurationSeconds)),
      },
    };
    await client.query(`UPDATE rounds SET config_json = $1, grace_buffer_seconds = 0, updated_at = NOW() WHERE id = 3`, [
      JSON.stringify(merged),
    ]);

    if (params.resetExistingWorkspaces) {
      await client.query(
        `DELETE FROM r3_bureau_judge_audits
          WHERE submission_id IN (
            SELECT id FROM r3_bureau_submissions WHERE is_test_record = TRUE OR submission_type = 'AUTO_SUBMITTED_PARTIAL'
          )`
      );
      await client.query(
        `DELETE FROM r3_bureau_ai_grading_jobs
          WHERE submission_id IN (
            SELECT id FROM r3_bureau_submissions WHERE is_test_record = TRUE OR submission_type = 'AUTO_SUBMITTED_PARTIAL'
          )`
      );
      await client.query(
        `DELETE FROM r3_bureau_submissions WHERE is_test_record = TRUE OR submission_type = 'AUTO_SUBMITTED_PARTIAL'`
      );
      await client.query(`DELETE FROM r3_bureau_team_workspaces`);
      await client.query(`DELETE FROM r3_answers`);
      await client.query(`DELETE FROM r3_submissions`);
    }

    await writeAuditLog(
      {
        actorUserId: params.actorUserId,
        actorRole: params.actorRole,
        actionType: 'R3_TEST_MODE_CONFIGURED',
        targetEntity: 'ROUND',
        targetId: '3',
        details: merged.test_mode,
      },
      client
    );
  });
  invalidateSnapshotCache();
  return getRound3BureauCmsState();
}

export async function resetRound3Session(params: {
  actorUserId: string;
  actorRole: string;
  reopenActive?: boolean;
}) {
  await withTransaction(async (client) => {
    await client.query(`SET LOCAL app.allow_admin_purge = 'on'`);
    await client.query(`DELETE FROM r3_bureau_judge_audits`);
    await client.query(`DELETE FROM r3_bureau_ai_grading_jobs`);
    await client.query(`DELETE FROM r3_bureau_submissions`);
    await client.query(`DELETE FROM r3_bureau_ai_conversations`);
    await client.query(`DELETE FROM r3_bureau_team_workspaces`);
    await client.query(`DELETE FROM r3_answers`);
    await client.query(`DELETE FROM r3_submissions`);

    const roundRow = (await client.query(`SELECT * FROM rounds WHERE id = 3 FOR UPDATE`)).rows[0];
    const prevCfg = roundRow?.config_json ?? {};
    const durationSec = Math.max(60, Number(prevCfg.duration_seconds ?? 1800));
    const nextCfg = {
      ...prevCfg,
      duration_seconds: durationSec,
      test_mode: {
        ...(prevCfg.test_mode ?? {}),
        enabled: false,
      },
    };

    const evtRow = (await client.query(`SELECT * FROM event_state WHERE id = 1 FOR UPDATE`)).rows[0];
    const shouldReopen =
      params.reopenActive ||
      (Number(evtRow?.active_round_number) === 3 &&
        ['ACTIVE', 'SUBMISSION_CLOSED'].includes(String(roundRow?.status ?? '')));

    if (shouldReopen) {
      await client.query(
        `UPDATE rounds
            SET status = 'ACTIVE',
                grace_buffer_seconds = 0,
                opens_at = NOW(),
                closes_at = NOW() + ($1 || ' seconds')::interval,
                paused_at = NULL,
                config_json = $2,
                version = version + 1,
                updated_at = NOW()
          WHERE id = 3`,
        [String(durationSec), JSON.stringify(nextCfg)]
      );
      await client.query(
        `UPDATE event_state
            SET global_status = 'ROUND_ACTIVE',
                active_round_number = 3,
                version = version + 1,
                updated_at = NOW()
          WHERE id = 1`
      );
    } else {
      await client.query(
        `UPDATE rounds
            SET grace_buffer_seconds = 0,
                config_json = $1,
                version = version + 1,
                updated_at = NOW()
          WHERE id = 3`,
        [JSON.stringify(nextCfg)]
      );
    }

    await writeAuditLog(
      {
        actorUserId: params.actorUserId,
        actorRole: params.actorRole,
        actionType: 'R3_SESSION_RESET',
        targetEntity: 'ROUND',
        targetId: '3',
        details: { reopened: shouldReopen, durationSeconds: durationSec },
      },
      client
    );
  });

  invalidateSnapshotCache();
  const snapshot = await getPublicEventSnapshot();
  sseHub.broadcastPublicState(snapshot);
  sseHub.emit('event:auth', 'round_update', { roundId: 3, type: 'R3_SESSION_RESET' });
  return getRound3BureauCmsState();
}

export async function updateOperationFalseHorizonDraft(params: {
  draftDocument: OperationFalseHorizonDocument;
  actorUserId: string;
  actorRole: string;
}) {
  await ensureOperationFalseHorizonCmsDoc();
  await withTransaction(async (client) => {
    await client.query(
      `UPDATE r3_bureau_cms_documents
          SET draft_json = $1::jsonb,
              updated_by = $2,
              updated_at = NOW()
        WHERE id = 1`,
      [JSON.stringify(params.draftDocument), params.actorUserId]
    );
    await writeAuditLog(
      {
        actorUserId: params.actorUserId,
        actorRole: params.actorRole,
        actionType: 'R3_STORY_DRAFT_SAVED',
        targetEntity: 'R3_BUREAU_CMS',
        targetId: '1',
        details: { investigationTitle: params.draftDocument?.story?.investigationTitle },
      },
      client
    );
  });
  return getRound3BureauCmsState();
}

export async function updateRound3BureauCase(params: {
  caseNumber: number;
  title?: string;
  category?: string;
  suggestedSeconds?: number;
  briefing?: string;
  objective?: string;
  publicRubric?: any[];
  answerKey?: Record<string, any>;
  isActive?: boolean;
  actorUserId: string;
  actorRole: string;
}) {
  const updated = await withTransaction(async (client) => {
    const cur = (await client.query(`SELECT * FROM r3_bureau_cases WHERE case_number = $1 FOR UPDATE`, [params.caseNumber])).rows[0];
    if (!cur) {
      throw Object.assign(new Error(`Case ${params.caseNumber} not found.`), { statusCode: 404, code: 'CASE_NOT_FOUND' });
    }
    const upd = (
      await client.query(
        `UPDATE r3_bureau_cases
            SET title = COALESCE($2, title),
                category = COALESCE($3, category),
                suggested_seconds = COALESCE($4, suggested_seconds),
                briefing_md = COALESCE($5, briefing_md),
                objective = COALESCE($6, objective),
                public_rubric_json = COALESCE($7::jsonb, public_rubric_json),
                answer_key_json = COALESCE($8::jsonb, answer_key_json),
                is_active = COALESCE($9, is_active),
                updated_at = NOW()
          WHERE case_number = $1
          RETURNING *`,
        [
          params.caseNumber,
          params.title ?? null,
          params.category ?? null,
          params.suggestedSeconds ?? null,
          params.briefing ?? null,
          params.objective ?? null,
          params.publicRubric ? JSON.stringify(params.publicRubric) : null,
          params.answerKey ? JSON.stringify(params.answerKey) : null,
          params.isActive ?? null,
        ]
      )
    ).rows[0];

    await writeAuditLog(
      {
        actorUserId: params.actorUserId,
        actorRole: params.actorRole,
        actionType: 'R3_CASE_UPDATED',
        targetEntity: 'R3_CASE',
        targetId: String(params.caseNumber),
        details: { title: upd.title },
      },
      client
    );
    return upd;
  });

  invalidateSnapshotCache();
  return updated;
}

export async function updateRound3BureauEvidence(params: {
  evidenceCode: string;
  title?: string;
  subtitle?: string;
  contentBody?: string;
  metadata?: Record<string, any>;
  displayOrder?: number;
  isActive?: boolean;
  actorUserId: string;
  actorRole: string;
}) {
  const updated = await withTransaction(async (client) => {
    const cur = (
      await client.query(`SELECT * FROM r3_bureau_evidence WHERE UPPER(evidence_code) = UPPER($1) FOR UPDATE`, [params.evidenceCode])
    ).rows[0];
    if (!cur) {
      throw Object.assign(new Error(`Evidence "${params.evidenceCode}" not found.`), { statusCode: 404, code: 'EVIDENCE_NOT_FOUND' });
    }
    const upd = (
      await client.query(
        `UPDATE r3_bureau_evidence
            SET title = COALESCE($2, title),
                subtitle = COALESCE($3, subtitle),
                content_body = COALESCE($4, content_body),
                metadata_json = COALESCE($5::jsonb, metadata_json),
                display_order = COALESCE($6, display_order),
                is_active = COALESCE($7, is_active)
          WHERE UPPER(evidence_code) = UPPER($1)
          RETURNING *`,
        [
          params.evidenceCode,
          params.title ?? null,
          params.subtitle ?? null,
          params.contentBody ?? null,
          params.metadata ? JSON.stringify(params.metadata) : null,
          params.displayOrder ?? null,
          params.isActive ?? null,
        ]
      )
    ).rows[0];

    await writeAuditLog(
      {
        actorUserId: params.actorUserId,
        actorRole: params.actorRole,
        actionType: 'R3_EVIDENCE_UPDATED',
        targetEntity: 'R3_EVIDENCE',
        targetId: cur.evidence_code,
        details: { title: upd.title },
      },
      client
    );
    return upd;
  });

  invalidateSnapshotCache();
  return updated;
}

const ALLOWED_MEDIA_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_R3_MEDIA_BYTES = 5 * 1024 * 1024;

export async function replaceRound3MediaAsset(params: {
  assetKey: string;
  fileBuffer?: Buffer;
  mimeType?: string;
  filename?: string;
  title?: string;
  description?: string;
  authenticityStatus?: string;
  participantVisible?: boolean;
  actorUserId: string;
  actorRole: string;
}) {
  const cleanKey = params.assetKey.trim().toUpperCase();
  let newUploadedAssetId: string | null = null;
  if (params.fileBuffer && params.fileBuffer.byteLength > 0) {
    const mime = String(params.mimeType || '').toLowerCase();
    if (!ALLOWED_MEDIA_MIMES.has(mime)) {
      throw Object.assign(new Error('Unsupported image format. Use PNG, JPEG, or WEBP.'), {
        statusCode: 415,
        code: 'INVALID_IMAGE_FORMAT',
      });
    }
    if (params.fileBuffer.byteLength > MAX_R3_MEDIA_BYTES) {
      throw Object.assign(new Error('Replacement image exceeds 5 MB maximum.'), {
        statusCode: 413,
        code: 'INVALID_FILE_SIZE',
      });
    }
    const ingested = await ingestSanitizedImage({
      buffer: params.fileBuffer,
      originalMime: mime,
      assetType: 'IMAGE',
      visibility: 'PRIVATE',
      subfolder: 'r3-bureau-media',
      uploadedBy: params.actorUserId,
    });
    newUploadedAssetId = ingested.id;
  }

  const updated = await withTransaction(async (client) => {
    const cur = (
      await client.query(`SELECT * FROM r3_bureau_media_assets WHERE UPPER(asset_key) = UPPER($1) FOR UPDATE`, [cleanKey])
    ).rows[0];
    if (!cur) {
      throw Object.assign(new Error(`Managed media asset "${cleanKey}" not found.`), { statusCode: 404, code: 'ASSET_NOT_FOUND' });
    }

    const nextVer = newUploadedAssetId ? Number(cur.current_version ?? 1) + 1 : Number(cur.current_version ?? 1);
    const history: any[] = Array.isArray(cur.replacement_history_json) ? [...cur.replacement_history_json] : [];
    if (newUploadedAssetId) {
      history.unshift({
        version: nextVer,
        previousUploadedAssetId: cur.uploaded_asset_id ?? null,
        newUploadedAssetId,
        filename: params.filename ?? cur.filename,
        replacedBy: params.actorUserId,
        replacedAt: new Date().toISOString(),
      });
    }

    const upd = (
      await client.query(
        `UPDATE r3_bureau_media_assets
            SET title = COALESCE($2, title),
                description = COALESCE($3, description),
                authenticity_status = COALESCE($4, authenticity_status),
                participant_visible = COALESCE($5, participant_visible),
                uploaded_asset_id = COALESCE($6, uploaded_asset_id),
                filename = COALESCE($7, filename),
                file_type = COALESCE($8, file_type),
                current_version = $9,
                replacement_history_json = $10::jsonb,
                updated_by = $11,
                updated_at = NOW()
          WHERE UPPER(asset_key) = UPPER($1)
          RETURNING *`,
        [
          cleanKey,
          params.title ?? null,
          params.description ?? null,
          params.authenticityStatus ?? null,
          params.participantVisible ?? null,
          newUploadedAssetId,
          params.filename ?? null,
          params.mimeType ?? null,
          nextVer,
          JSON.stringify(history.slice(0, 20)),
          params.actorUserId,
        ]
      )
    ).rows[0];

    // Also keep linked Case 1 evidence row synced without breaking historical submissions
    if (newUploadedAssetId && cur.evidence_code) {
      await client.query(`UPDATE r3_bureau_evidence SET asset_id = $2 WHERE evidence_code = $1`, [cur.evidence_code, newUploadedAssetId]);
    }

    await writeAuditLog(
      {
        actorUserId: params.actorUserId,
        actorRole: params.actorRole,
        actionType: 'R3_MEDIA_ASSET_UPDATED',
        targetEntity: 'R3_MEDIA_ASSET',
        targetId: cleanKey,
        details: { version: nextVer, fileReplaced: Boolean(newUploadedAssetId) },
      },
      client
    );
    return upd;
  });

  invalidateSnapshotCache();
  return { ...updated, previewUrl: `/api/v1/round3/bureau/assets/${updated.asset_key}` };
}

export async function getOperationFalseHorizonDraftPreview() {
  const cmsDoc = await ensureOperationFalseHorizonCmsDoc();
  const [casesRes, evRes, mediaRes] = await Promise.all([
    pool.query(`SELECT case_number, code, title, category, suggested_seconds, max_points, briefing_md, objective FROM r3_bureau_cases WHERE is_active = TRUE AND case_number <= 4 ORDER BY case_number ASC`),
    pool.query(`SELECT evidence_code, case_number, evidence_type, title, subtitle, content_body, metadata_json FROM r3_bureau_evidence WHERE is_active = TRUE AND case_number <= 4 ORDER BY case_number ASC, display_order ASC`),
    pool
      .query(`SELECT asset_key, case_number, title, description, current_version, participant_visible FROM r3_bureau_media_assets ORDER BY case_number ASC, asset_key ASC`)
      .then((r) => r.rows)
      .catch(() => []),
  ]);

  return {
    narrative: sanitizeOperationFalseHorizonForParticipant(cmsDoc.draftDoc),
    cases: casesRes.rows,
    evidence: evRes.rows,
    supplementalMedia: mediaRes.filter((m: any) => !['EV-1A', 'EV-1B', 'EV-1DIFF'].includes(m.asset_key) && m.participant_visible !== false),
  };
}

export async function publishOperationFalseHorizonCms(params: {
  changeSummary?: string;
  actorUserId: string;
  actorRole: string;
}) {
  const validation = await validateRound3BureauCms();
  if (!validation.valid) {
    throw Object.assign(new Error('Cannot publish Operation False Horizon while CMS validation checks fail.'), {
      statusCode: 400,
      code: 'R3_CMS_VALIDATION_FAILED',
      details: { checks: validation.checks },
    });
  }

  await ensureOperationFalseHorizonCmsDoc();
  await withTransaction(async (client) => {
    const docRow = (await client.query(`SELECT * FROM r3_bureau_cms_documents WHERE id = 1 FOR UPDATE`)).rows[0];
    const [casesRes, evRes] = await Promise.all([
      client.query(`SELECT * FROM r3_bureau_cases ORDER BY case_number ASC`),
      client.query(`SELECT * FROM r3_bureau_evidence ORDER BY case_number ASC, display_order ASC`),
    ]);
    const nextVer = Number(docRow.current_version ?? 1) + 1;
    await client.query(
      `UPDATE r3_bureau_cms_documents
          SET published_json = draft_json,
              current_version = $1,
              updated_by = $2,
              published_at = NOW(),
              updated_at = NOW()
        WHERE id = 1`,
      [nextVer, params.actorUserId]
    );
    await client.query(
      `INSERT INTO r3_bureau_cms_versions
        (version_number, snapshot_json, cases_snapshot_json, evidence_snapshot_json, change_summary, created_by)
       VALUES ($1, $2::jsonb, $3::jsonb, $4::jsonb, $5, $6)`,
      [
        nextVer,
        JSON.stringify(docRow.draft_json),
        JSON.stringify(casesRes.rows),
        JSON.stringify(evRes.rows),
        params.changeSummary?.trim() || `Published Revision v${nextVer}`,
        params.actorUserId,
      ]
    );
    await writeAuditLog(
      {
        actorUserId: params.actorUserId,
        actorRole: params.actorRole,
        actionType: 'R3_STORY_CMS_PUBLISHED',
        targetEntity: 'R3_BUREAU_CMS',
        targetId: String(nextVer),
        details: { version: nextVer, changeSummary: params.changeSummary ?? '' },
      },
      client
    );
  });

  invalidateSnapshotCache();
  sseHub.emit('event:auth', 'round_update', { roundId: 3, type: 'R3_CMS_PUBLISHED' });
  return getRound3BureauCmsState();
}

export async function restoreOperationFalseHorizonVersion(params: {
  versionId: string;
  alsoPublish?: boolean;
  actorUserId: string;
  actorRole: string;
}) {
  await withTransaction(async (client) => {
    const verRow = (await client.query(`SELECT * FROM r3_bureau_cms_versions WHERE id = $1`, [params.versionId])).rows[0];
    if (!verRow) {
      throw Object.assign(new Error('CMS version snapshot not found.'), { statusCode: 404, code: 'VERSION_NOT_FOUND' });
    }
    const curDoc = (await client.query(`SELECT current_version FROM r3_bureau_cms_documents WHERE id = 1 FOR UPDATE`)).rows[0];
    const nextVer = Number(curDoc?.current_version ?? 1) + 1;

    await client.query(
      `UPDATE r3_bureau_cms_documents
          SET draft_json = $1::jsonb,
              published_json = CASE WHEN $2 THEN $1::jsonb ELSE published_json END,
              current_version = CASE WHEN $2 THEN $3 ELSE current_version END,
              published_at = CASE WHEN $2 THEN NOW() ELSE published_at END,
              updated_by = $4,
              updated_at = NOW()
        WHERE id = 1`,
      [JSON.stringify(verRow.snapshot_json), Boolean(params.alsoPublish), nextVer, params.actorUserId]
    );

    if (Array.isArray(verRow.cases_snapshot_json)) {
      for (const c of verRow.cases_snapshot_json) {
        await client.query(
          `UPDATE r3_bureau_cases
              SET title = $2, category = $3, suggested_seconds = $4, briefing_md = $5,
                  objective = $6, public_rubric_json = $7::jsonb, answer_key_json = $8::jsonb,
                  is_active = $9, updated_at = NOW()
            WHERE case_number = $1`,
          [
            c.case_number,
            c.title,
            c.category,
            c.suggested_seconds,
            c.briefing_md,
            c.objective,
            JSON.stringify(c.public_rubric_json ?? []),
            JSON.stringify(c.answer_key_json ?? {}),
            c.is_active ?? true,
          ]
        );
      }
    }

    if (Array.isArray(verRow.evidence_snapshot_json)) {
      for (const e of verRow.evidence_snapshot_json) {
        await client.query(
          `UPDATE r3_bureau_evidence
              SET title = $2, subtitle = $3, content_body = $4, metadata_json = $5::jsonb,
                  display_order = $6, is_active = $7
            WHERE evidence_code = $1`,
          [
            e.evidence_code,
            e.title,
            e.subtitle,
            e.content_body,
            JSON.stringify(e.metadata_json ?? {}),
            e.display_order,
            e.is_active ?? true,
          ]
        );
      }
    }

    await writeAuditLog(
      {
        actorUserId: params.actorUserId,
        actorRole: params.actorRole,
        actionType: 'R3_STORY_VERSION_RESTORED',
        targetEntity: 'R3_BUREAU_CMS',
        targetId: String(verRow.version_number),
        details: { restoredFromVersion: verRow.version_number, alsoPublish: Boolean(params.alsoPublish) },
      },
      client
    );
  });

  invalidateSnapshotCache();
  return getRound3BureauCmsState();
}

export { getForensicVisualAsset };
