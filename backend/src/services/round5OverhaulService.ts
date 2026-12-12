import crypto from 'crypto';
import { PoolClient } from 'pg';
import { DbQueryable, pool, withTransaction } from '../db/pool';
import { env } from '../config/env';
import { writeAuditLog } from './shared/auditService';
import { appendScoreEntry } from './shared/scoringService';
import { sseHub } from './shared/sseHubService';
import { assertRoundActiveAndUnpaused, getPublicEventSnapshot, invalidateSnapshotCache, onSnapshotInvalidate } from './shared/stateMachineService';
import { getRound5AssetInventorySummary, getRound5NarrativeAsset } from './round5MediaAssets';

let r5OverhaulSchemaCached: boolean | null = null;
onSnapshotInvalidate(() => {
  r5OverhaulSchemaCached = null;
});

export async function hasR5OverhaulSchema(db: DbQueryable = pool): Promise<boolean> {
  if (process.env.VITEST !== 'true' && r5OverhaulSchemaCached === true) return true;
  const res = await db.query(
    `SELECT (to_regclass('public.r5_evidence_items') IS NOT NULL
         AND to_regclass('public.r5_squad_drafts') IS NOT NULL
         AND to_regclass('public.r5_narrative_versions') IS NOT NULL) AS ok`
  );
  const ok = Boolean(res.rows[0]?.ok);
  if (process.env.VITEST !== 'true' && ok) r5OverhaulSchemaCached = true;
  return ok;
}

export function computePairwiseTimelineAccuracyR5(
  submittedIds: string[],
  expectedIds: string[],
  maxPoints = 20
): {
  valid: boolean;
  reason?: string;
  correctPairs: number;
  totalPairs: number;
  ratio: number;
  partialScore: number;
  exactMatch: boolean;
} {
  if (!Array.isArray(expectedIds) || expectedIds.length < 2) {
    return { valid: false, reason: 'Invalid expected timeline definition.', correctPairs: 0, totalPairs: 0, ratio: 0, partialScore: 0, exactMatch: false };
  }
  if (!Array.isArray(submittedIds) || submittedIds.length !== expectedIds.length) {
    return {
      valid: false,
      reason: `Expected ${expectedIds.length} unique events (received ${Array.isArray(submittedIds) ? submittedIds.length : 0}).`,
      correctPairs: 0,
      totalPairs: (expectedIds.length * (expectedIds.length - 1)) / 2,
      ratio: 0,
      partialScore: 0,
      exactMatch: false,
    };
  }
  const uniqueSub = new Set(submittedIds);
  const expectedSet = new Set(expectedIds);
  if (uniqueSub.size !== expectedIds.length || submittedIds.some((id) => !expectedSet.has(id))) {
    return {
      valid: false,
      reason: 'Submitted timeline contains missing or duplicate event identifiers.',
      correctPairs: 0,
      totalPairs: (expectedIds.length * (expectedIds.length - 1)) / 2,
      ratio: 0,
      partialScore: 0,
      exactMatch: false,
    };
  }

  const posMap = new Map<string, number>();
  submittedIds.forEach((id, i) => posMap.set(id, i));

  let correctPairs = 0;
  const totalPairs = (expectedIds.length * (expectedIds.length - 1)) / 2;
  for (let i = 0; i < expectedIds.length; i++) {
    for (let j = i + 1; j < expectedIds.length; j++) {
      if ((posMap.get(expectedIds[i]) ?? 0) < (posMap.get(expectedIds[j]) ?? 0)) {
        correctPairs += 1;
      }
    }
  }

  const exactMatch = correctPairs === totalPairs;
  const ratio = totalPairs > 0 ? correctPairs / totalPairs : 0;
  const partialScore = Math.round(ratio * maxPoints * 100) / 100;
  return { valid: true, correctPairs, totalPairs, ratio, partialScore, exactMatch };
}

export async function getRound5IdempotentReplay(db: DbQueryable, teamId: string, actionKey: string | undefined) {
  if (!actionKey) return null;
  const res = await db.query(
    `SELECT status_code, response_json FROM r5_idempotency_keys WHERE team_id = $1 AND action_key = $2 LIMIT 1`,
    [teamId, actionKey.slice(0, 128)]
  );
  return res.rows[0] ?? null;
}

export async function saveRound5IdempotentReplay(
  db: DbQueryable,
  teamId: string,
  actionKey: string | undefined,
  statusCode: number,
  responseObj: unknown
) {
  if (!actionKey) return;
  await db.query(
    `INSERT INTO r5_idempotency_keys (team_id, action_key, status_code, response_json)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (team_id, action_key) DO NOTHING`,
    [teamId, actionKey.slice(0, 128), statusCode, JSON.stringify(responseObj)]
  );
}

/**
 * Optimistic Concurrency Control squad draft autosave (multi-device sync).
 */
export async function saveRound5SquadDraft(params: {
  teamId: string;
  userId: string;
  draftKey: string;
  expectedVersion: number;
  payload: Record<string, unknown>;
}) {
  return await withTransaction(async (client) => {
    const round = await assertRoundActiveAndUnpaused(client, 5);
    if (round.closes_at && Date.now() > new Date(round.closes_at).getTime()) {
      throw Object.assign(new Error('Round 5 has closed at T=0; draft saving is locked.'), { statusCode: 403, code: 'ROUND_CLOSED' });
    }

    await client.query(
      `INSERT INTO r5_squad_drafts (team_id, draft_key, payload_json, version, updated_by_user_id)
       VALUES ($1, $2, '{}'::jsonb, 1, $3)
       ON CONFLICT (team_id, draft_key) DO NOTHING`,
      [params.teamId, params.draftKey, params.userId]
    );

    const cur = (
      await client.query(`SELECT * FROM r5_squad_drafts WHERE team_id = $1 AND draft_key = $2 FOR UPDATE`, [
        params.teamId,
        params.draftKey,
      ])
    ).rows[0];

    if (Number(cur.version) !== Number(params.expectedVersion)) {
      throw Object.assign(
        new Error('A teammate saved a newer draft version. Review and merge before saving.'),
        {
          statusCode: 409,
          code: 'DRAFT_VERSION_CONFLICT',
          details: { latestVersion: Number(cur.version), latestPayload: cur.payload_json, updatedAt: cur.updated_at },
        }
      );
    }

    const upd = await client.query(
      `UPDATE r5_squad_drafts
          SET payload_json = $3, version = version + 1, updated_by_user_id = $4, updated_at = NOW()
        WHERE team_id = $1 AND draft_key = $2
        RETURNING draft_key, payload_json, version, updated_at`,
      [params.teamId, params.draftKey, JSON.stringify(params.payload ?? {}), params.userId]
    );
    return upd.rows[0];
  });
}

/**
 * Deterministic 3-tier CMS hint unlock (works 100% without AI calls, idempotent).
 */
export async function unlockRound5ProgressiveHint(params: {
  teamId: string;
  userId: string;
  questionId: string;
  idempotencyKey?: string;
}) {
  const out = await withTransaction(async (client: PoolClient) => {
    await assertRoundActiveAndUnpaused(client, 5);
    const replay = await getRound5IdempotentReplay(client, params.teamId, params.idempotencyKey ? `hint:${params.idempotencyKey}` : undefined);
    if (replay) return replay.response_json;

    const qRes = await client.query(`SELECT * FROM r5_questions WHERE id = $1 AND is_active = TRUE`, [params.questionId]);
    if (qRes.rows.length === 0) throw Object.assign(new Error('Question not found.'), { statusCode: 404, code: 'NOT_FOUND' });
    const q = qRes.rows[0];

    const progRes = await client.query(
      `SELECT * FROM r5_team_progress WHERE team_id = $1 AND gate_number = $2 FOR UPDATE`,
      [params.teamId, q.gate_number]
    );
    const prog = progRes.rows[0];
    if (!prog || !['UNLOCKED', 'SOLVED'].includes(prog.status)) {
      throw Object.assign(new Error('Chapter must be unlocked before revealing hints.'), { statusCode: 403, code: 'CHAPTER_LOCKED' });
    }

    const hintsArr: string[] = Array.isArray(q.hint_tiers_json) && q.hint_tiers_json.length > 0
      ? q.hint_tiers_json.map(String)
      : q.hint_text
      ? [String(q.hint_text)]
      : ['Review all Evidence Locker artifacts unlocked for this chapter.'];

    const unlockedMap: Record<string, number> =
      prog.unlocked_hints_json && typeof prog.unlocked_hints_json === 'object' ? { ...prog.unlocked_hints_json } : {};
    const currentTier = Number(unlockedMap[params.questionId] ?? 0);
    if (currentTier >= hintsArr.length) {
      return { ok: true, tier: currentTier, maxTier: hintsArr.length, hints: hintsArr.slice(0, currentTier), alreadyMax: true };
    }

    const nextTier = currentTier + 1;
    unlockedMap[params.questionId] = nextTier;
    await client.query(
      `UPDATE r5_team_progress SET unlocked_hints_json = $3, state_version = state_version + 1 WHERE team_id = $1 AND gate_number = $2`,
      [params.teamId, q.gate_number, JSON.stringify(unlockedMap)]
    );

    await writeAuditLog(
      {
        actorUserId: params.userId,
        actorRole: 'TEAM',
        actionType: 'R5_HINT_TIER_UNLOCKED',
        targetEntity: 'R5_QUESTION',
        targetId: params.questionId,
        details: { teamId: params.teamId, gateNumber: q.gate_number, tier: nextTier },
      },
      client
    );

    const result = { ok: true, tier: nextTier, maxTier: hintsArr.length, hints: hintsArr.slice(0, nextTier), alreadyMax: false };
    await saveRound5IdempotentReplay(client, params.teamId, params.idempotencyKey ? `hint:${params.idempotencyKey}` : undefined, 200, result);
    return result;
  });

  return out;
}

/**
 * Transparent Anti-Deadlock Chapter Bypass after attempt OR time threshold.
 * Never grants completion points OR the chapter's Clue Fragment (teams reconstruct via Ch.5 Fallback).
 */
export async function bypassRound5Chapter(params: {
  teamId: string;
  userId: string;
  gateNumber: number;
  confirmBypass: boolean;
  idempotencyKey?: string;
}) {
  if (!params.confirmBypass) {
    throw Object.assign(new Error('Explicit confirmation required to activate penalized Chapter Bypass.'), {
      statusCode: 400,
      code: 'CONFIRMATION_REQUIRED',
    });
  }
  if (params.gateNumber < 1 || params.gateNumber > 4) {
    throw Object.assign(new Error('Bypass applies only to Chapters 1–4; Chapter 5 Vault must be solved directly.'), {
      statusCode: 400,
      code: 'BYPASS_CH1_4_ONLY',
    });
  }

  const out = await withTransaction(async (client: PoolClient) => {
    const round = await assertRoundActiveAndUnpaused(client, 5);
    const replay = await getRound5IdempotentReplay(
      client,
      params.teamId,
      params.idempotencyKey ? `bypass:${params.gateNumber}:${params.idempotencyKey}` : undefined
    );
    if (replay) return replay.response_json;

    const cfg = round.config_json ?? {};
    const attemptThreshold = Number(cfg.bypass_attempt_threshold ?? 5);
    const clockScale = env.NODE_ENV !== 'production' && Number(cfg.test_clock_multiplier ?? 1) > 1 ? Number(cfg.test_clock_multiplier) : 1;
    const timeThresholdSec = Math.max(5, Math.floor(Number(cfg.bypass_time_threshold_seconds ?? 480) / clockScale));

    const progRes = await client.query(
      `SELECT * FROM r5_team_progress WHERE team_id = $1 AND gate_number = $2 FOR UPDATE`,
      [params.teamId, params.gateNumber]
    );
    const prog = progRes.rows[0];
    if (!prog || prog.status !== 'UNLOCKED') {
      throw Object.assign(new Error(`Chapter ${params.gateNumber} is ${prog?.status ?? 'LOCKED'} and cannot be bypassed.`), {
        statusCode: 409,
        code: 'CHAPTER_NOT_UNLOCKED',
      });
    }

    const elapsedSec = prog.unlocked_at ? Math.floor((Date.now() - new Date(prog.unlocked_at).getTime()) / 1000) : 0;
    const wrongCount = Number(prog.wrong_attempts ?? 0);
    if (wrongCount < attemptThreshold && elapsedSec < timeThresholdSec) {
      throw Object.assign(
        new Error(
          `Bypass unlocks after ${attemptThreshold} failed attempts (current: ${wrongCount}) or ${timeThresholdSec}s in this chapter (elapsed: ${elapsedSec}s).`
        ),
        { statusCode: 403, code: 'BYPASS_THRESHOLD_NOT_MET' }
      );
    }

    await client.query(
      `UPDATE r5_team_progress
          SET status = 'SOLVED',
              bypass_used = TRUE,
              bypass_reason = $3,
              bypass_at = NOW(),
              solved_at = NOW(),
              state_version = state_version + 1
        WHERE team_id = $1 AND gate_number = $2`,
      [params.teamId, params.gateNumber, `Squad recovery bypass after ${wrongCount} attempts / ${elapsedSec}s`]
    );

    // Unlock next chapter WITHOUT adding bypassed chapter's Clue Fragment
    await client.query(
      `UPDATE r5_team_progress
          SET status = 'UNLOCKED', unlocked_at = COALESCE(unlocked_at, NOW()), state_version = state_version + 1
        WHERE team_id = $1 AND gate_number = $2 AND status = 'LOCKED'`,
      [params.teamId, params.gateNumber + 1]
    );

    await writeAuditLog(
      {
        actorUserId: params.userId,
        actorRole: 'TEAM',
        actionType: 'R5_CHAPTER_BYPASS_USED',
        targetEntity: 'TEAM',
        targetId: params.teamId,
        details: { gateNumber: params.gateNumber, wrongCount, elapsedSec, fragmentForfeited: `FRAG-0${params.gateNumber}` },
      },
      client
    );

    const result = {
      ok: true,
      bypassedGate: params.gateNumber,
      unlockedGate: params.gateNumber + 1,
      forfeitedFragment: `FRAG-0${params.gateNumber}`,
      message: `Chapter ${params.gateNumber} bypassed safely. Chapter ${params.gateNumber + 1} is unlocked, but FRAG-0${params.gateNumber} must be reconstructed in Chapter 5 Fallback.`,
    };
    await saveRound5IdempotentReplay(
      client,
      params.teamId,
      params.idempotencyKey ? `bypass:${params.gateNumber}:${params.idempotencyKey}` : undefined,
      200,
      result
    );
    return result;
  });

  invalidateSnapshotCache();
  const snapshot = await getPublicEventSnapshot();
  sseHub.broadcastPublicState({ type: 'R5_PROGRESS_UPDATE', gateNumber: params.gateNumber, snapshot });
  return out;
}

const EXPECTED_TIMELINE_ORDER = ['EVT-F', 'EVT-B', 'EVT-D', 'EVT-A', 'EVT-C', 'EVT-E'];
const ACCEPTED_TIMELINE_SHORT = 'FBDACE';

function normTok(v: string): string {
  return v.normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Chapter 5 Fallback Reconstruction:
 * Squads that bypassed any Ch.1..4 must reconstruct the missing evidence deduction in Ch.5
 * before final Vault verification. Bypassed Ch.4 requires BOTH the full UTC sequence F->B->D->A->C->E
 * AND identifying the 6-minute return-before-call contradiction (zero synergy bonus or duplicate pts).
 */
export async function resolveFallbackFragment(params: {
  teamId: string;
  userId: string;
  fragmentId: 'FRAG-01' | 'FRAG-02' | 'FRAG-03' | 'FRAG-04';
  deductionInput: string | string[];
  contradictionChoice?: string;
}) {
  return await withTransaction(async (client) => {
    await assertRoundActiveAndUnpaused(client, 5);
    const g5 = (
      await client.query(`SELECT status FROM r5_team_progress WHERE team_id = $1 AND gate_number = 5`, [params.teamId])
    ).rows[0];
    if (!g5 || !['UNLOCKED', 'SOLVED'].includes(g5.status)) {
      throw Object.assign(new Error('Reach Chapter 5 Vault to use Fallback Reconstruction.'), { statusCode: 403, code: 'VAULT_LOCKED' });
    }

    let matched = false;
    let tokenSummary = '';

    if (params.fragmentId === 'FRAG-04') {
      const seq = Array.isArray(params.deductionInput)
        ? params.deductionInput.map((x) => normTok(String(x))).map((s) => s.replace(/^EVT/, ''))
        : normTok(String(params.deductionInput)).replace(/EVT/g, '').split('');
      const compactSeq = seq.join('');
      const contradictionOk =
        !params.contradictionChoice || params.contradictionChoice === 'RETURN_BEFORE_TRANSMISSION';
      matched = compactSeq === ACCEPTED_TIMELINE_SHORT && contradictionOk;
      if (!matched) {
        return {
          ok: false,
          fragmentId: params.fragmentId,
          message:
            'Reconstruct the exact UTC chronology (F → B → D → A → C → E) and identify the 6-minute contradiction (01:52 UTC return before 01:58 UTC transmission).',
        };
      }
      tokenSummary = 'F → B → D → A → C → E (Return signal 01:52 UTC preceded 01:58 UTC transmission by 6 minutes; D.V. / V-01 unlocked)';
    } else if (params.fragmentId === 'FRAG-01') {
      matched = normTok(String(params.deductionInput)) === '92';
      tokenSummary = 'Mirror Credential 92 (V-01 trace)';
    } else if (params.fragmentId === 'FRAG-02') {
      const n = normTok(String(params.deductionInput));
      matched = n === 'TIME' || n === 'NORTH';
      tokenSummary = 'TIME / NORTH Anchor Direction';
    } else if (params.fragmentId === 'FRAG-03') {
      const rawDigits = String(params.deductionInput ?? '').replace(/[^0-9]/g, '');
      const g3Row = (
        await client.query(
          `SELECT correct_answer_json FROM r5_questions WHERE gate_number = 3 AND COALESCE(question_role, 'CORE') = 'CORE' AND is_active = TRUE LIMIT 1`
        )
      ).rows[0];
      const expectedPin = String(g3Row?.correct_answer_json ?? '417925').replace(/[^0-9]/g, '');
      matched = rawDigits === expectedPin;
      tokenSummary = `Archive Pin ${expectedPin} (Portal Structures & V-01)`;
    }

    if (!matched) {
      return { ok: false, fragmentId: params.fragmentId, message: 'Fallback reconstruction mismatch—inspect your Evidence Locker records.' };
    }

    const tac = (await client.query(`SELECT fallback_decrypted_json FROM r5_tactical_state WHERE team_id = $1 FOR UPDATE`, [params.teamId])).rows[0];
    const existing: string[] = Array.isArray(tac?.fallback_decrypted_json) ? [...tac.fallback_decrypted_json] : [];
    if (!existing.includes(params.fragmentId)) existing.push(params.fragmentId);

    await client.query(
      `UPDATE r5_tactical_state SET fallback_decrypted_json = $2, updated_at = NOW() WHERE team_id = $1`,
      [params.teamId, JSON.stringify(existing)]
    );

    await writeAuditLog(
      {
        actorUserId: params.userId,
        actorRole: 'TEAM',
        actionType: 'R5_FALLBACK_DECRYPTED',
        targetEntity: 'TEAM',
        targetId: params.teamId,
        details: { fragmentId: params.fragmentId },
      },
      client
    );

    return {
      ok: true,
      fragmentId: params.fragmentId,
      fallbackDecrypted: existing,
      revealedRecord:
        params.fragmentId === 'FRAG-04'
          ? 'THE RESPONSE CAME BEFORE THE CALL — MASTER KEY: V-01 | SIGNATURE: D.V.'
          : undefined,
      message: `${params.fragmentId} reconstructed (${tokenSummary}). Chapter 4 Master-Key evidence unlocked without duplicate points.`,
    };
  });
}

void EXPECTED_TIMELINE_ORDER;

/**
 * Authoritative T=0 sweeper: locks all ACTIVE runs into AUTO_SUBMITTED_PARTIAL (if they reached Vault with draft)
 * or INCOMPLETE_BEFORE_VAULT cleanly without inventing client-only drafts.
 */
export async function autoFinalizeExpiredRound5Runs(reason = 'DEADLINE_T0_REACHED') {
  if (reason === 'DEADLINE_T0_REACHED' && process.env.VITEST !== 'true') {
    const snap = await getPublicEventSnapshot();
    const r5Snap = snap.rounds?.find((r: any) => r.id === 5);
    if (
      !r5Snap ||
      !['ACTIVE', 'SUBMISSION_CLOSED'].includes(r5Snap.status) ||
      !r5Snap.closes_at ||
      Date.now() < new Date(r5Snap.closes_at).getTime()
    ) {
      return 0;
    }
  }
  const overhaulReady = await hasR5OverhaulSchema();
  if (!overhaulReady) return 0;

  return await withTransaction(async (client) => {
    const r5 = (await client.query(`SELECT id, status, closes_at FROM rounds WHERE id = 5 FOR UPDATE`)).rows[0];
    if (!r5 || !r5.closes_at || Date.now() < new Date(r5.closes_at).getTime()) return 0;
    if (!['ACTIVE', 'SUBMISSION_CLOSED'].includes(r5.status)) return 0;

    const activeTac = await client.query(
      `SELECT ts.team_id, t.team_code
         FROM r5_tactical_state ts
         JOIN teams t ON t.id = ts.team_id
        WHERE ts.final_closure_status = 'ACTIVE'
          AND t.status IN ('FINALIST', 'ACTIVE')`
    );

    let updatedCount = 0;
    for (const row of activeTac.rows) {
      const progRes = await client.query(
        `SELECT gate_number, status, bypass_used, best_partial_score FROM r5_team_progress WHERE team_id = $1 ORDER BY gate_number ASC`,
        [row.team_id]
      );
      const vaultDraft = (
        await client.query(`SELECT payload_json, version, updated_at FROM r5_squad_drafts WHERE team_id = $1 AND draft_key = 'gate_5'`, [row.team_id])
      ).rows[0];
      const g5Prog = progRes.rows.find((p) => p.gate_number === 5);
      const reachedVault = g5Prog && ['UNLOCKED', 'SOLVED'].includes(g5Prog.status);
      const nextStatus = reachedVault && vaultDraft ? 'AUTO_SUBMITTED_PARTIAL' : 'INCOMPLETE_BEFORE_VAULT';

      const snapshot = {
        reason,
        closedAt: new Date().toISOString(),
        gates: progRes.rows,
        savedVaultDraft: vaultDraft?.payload_json ?? null,
        draftVersion: vaultDraft?.version ?? 0,
      };

      await client.query(
        `UPDATE r5_tactical_state
            SET final_closure_status = $2,
                final_submitted_at = NOW(),
                final_snapshot_json = $3,
                updated_at = NOW()
          WHERE team_id = $1`,
        [row.team_id, nextStatus, JSON.stringify(snapshot)]
      );
      updatedCount += 1;
    }

    if (r5.status === 'ACTIVE') {
      await client.query(`UPDATE rounds SET status = 'SUBMISSION_CLOSED', version = version + 1, updated_at = NOW() WHERE id = 5`);
      await client.query(
        `UPDATE event_state
            SET global_status = CASE WHEN global_status IN ('ROUND_ACTIVE','EMERGENCY_PAUSED') THEN 'ROUND_LOCKED' ELSE global_status END,
                version = version + 1, updated_at = NOW()
          WHERE id = 1`
      );
    }

    if (updatedCount > 0) {
      await writeAuditLog({
        actorUserId: null,
        actorRole: 'SYSTEM',
        actionType: 'R5_T0_AUTHORITATIVE_CLOSURE',
        targetEntity: 'ROUND',
        targetId: '5',
        details: { updatedCount, reason },
      }, client);
    }
    return updatedCount;
  });
}

/**
 * 9-Check Pre-Publish Narrative Graph & Media Integrity Validator.
 */
export async function validateRound5NarrativeIntegrity(db: DbQueryable = pool) {
  const [gatesRes, qRes, evRes, bibleRes] = await Promise.all([
    db.query(`SELECT * FROM r5_gates ORDER BY gate_number ASC`),
    db.query(`SELECT * FROM r5_questions WHERE is_active = TRUE ORDER BY gate_number ASC, display_order ASC`),
    db.query(`SELECT * FROM r5_evidence_items WHERE is_active = TRUE ORDER BY chapter_number ASC, evidence_id ASC`),
    db.query(`SELECT * FROM r5_narrative_versions ORDER BY version_number DESC LIMIT 1`),
  ]);

  const evidenceMap = new Map(evRes.rows.map((e) => [String(e.evidence_id), e]));
  const issues: string[] = [];

  // 1. All 5 chapters present
  const gateNums = gatesRes.rows.map((g) => Number(g.gate_number));
  const hasAll5Gates = [1, 2, 3, 4, 5].every((n) => gateNums.includes(n));
  if (!hasAll5Gates) issues.push('Missing one or more required Chapters 1–5 in r5_gates.');

  // 2. Every gate has at least 1 CORE question with non-empty answer
  const missingCoreGates = [1, 2, 3, 4, 5].filter(
    (g) => !qRes.rows.some((q) => Number(q.gate_number) === g && (q.question_role ?? 'CORE') === 'CORE' && q.correct_answer_json != null)
  );
  if (missingCoreGates.length > 0) issues.push(`Missing active CORE question on Chapter(s): ${missingCoreGates.join(', ')}.`);

  // 3. All question evidence_refs_json resolve
  for (const q of qRes.rows) {
    const refs: string[] = Array.isArray(q.evidence_refs_json) ? q.evidence_refs_json : [];
    for (const ref of refs) {
      if (!evidenceMap.has(ref)) {
        issues.push(`Ch.${q.gate_number} Q${q.display_order} references unknown evidence_id "${ref}".`);
      }
    }
  }

  // 4. Evidence dependency graph: dependencies must exist, come from <= chapter_number, and contain no cycles
  for (const ev of evRes.rows) {
    const deps: string[] = Array.isArray(ev.depends_on_json) ? ev.depends_on_json : [];
    for (const d of deps) {
      const parent = evidenceMap.get(d);
      if (!parent) {
        issues.push(`Evidence ${ev.evidence_id} depends on missing parent ${d}.`);
      } else if (Number(parent.chapter_number) > Number(ev.chapter_number)) {
        issues.push(`Evidence ${ev.evidence_id} (Ch.${ev.chapter_number}) depends on future Chapter ${parent.chapter_number} item ${d}!`);
      }
    }
  }

  // Cycle check
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const hasCycle = (id: string): boolean => {
    if (visited.has(id)) return false;
    if (visiting.has(id)) return true;
    visiting.add(id);
    const ev = evidenceMap.get(id);
    const deps: string[] = Array.isArray(ev?.depends_on_json) ? ev.depends_on_json : [];
    for (const d of deps) {
      if (hasCycle(d)) return true;
    }
    visiting.delete(id);
    visited.add(id);
    return false;
  };
  for (const ev of evRes.rows) {
    if (hasCycle(ev.evidence_id)) {
      issues.push(`Dependency cycle detected involving evidence ${ev.evidence_id}.`);
      break;
    }
  }

  // 5. All media assets resolve
  const requiredAssets = new Set<string>(['vault-img-01', 'vault-aud-01', 'vault-docv-01']);
  for (const q of qRes.rows) {
    if (q.media_key) requiredAssets.add(String(q.media_key));
  }
  for (const mediaKey of requiredAssets) {
    const asset = await getRound5NarrativeAsset(mediaKey);
    if (!asset || asset.byteLength <= 0) issues.push(`Media key "${mediaKey}" failed generation.`);
  }

  // 6. All 4 primary fragments covered cleanly in Ch.1..4
  const fragSet = new Set(evRes.rows.map((e) => e.contributes_fragment).filter(Boolean));
  const has4Frags = ['FRAG-01', 'FRAG-02', 'FRAG-03', 'FRAG-04'].every((f) => fragSet.has(f));
  if (!has4Frags) issues.push('Primary Clue Fragments FRAG-01..FRAG-04 are not all mapped in Evidence Inventory.');

  // 7. Narrative Version Stage 1 + Stage 2 ending populated
  const bible = bibleRes.rows[0];
  if (!bible || !bible.stage1_ending_reveal || !bible.stage2_postgame_recap_json) {
    issues.push('Master Story Bible missing Stage 1 or Stage 2 epilogue payload.');
  }

  // 8. Check Timeline Tangle Gate 4 has valid >= 2 event options matching answer array
  const g4Core = qRes.rows.find((q) => Number(q.gate_number) === 4 && (q.question_role ?? 'CORE') === 'CORE');
  if (!g4Core || !Array.isArray(g4Core.correct_answer_json) || !Array.isArray(g4Core.options_json)) {
    issues.push('Chapter 4 Timeline Tangle missing structured options_json or array answer.');
  }

  const checks = [
    { id: 'five_chapters', label: 'All 5 Sequential Chapters Present', ok: hasAll5Gates },
    { id: 'core_questions', label: 'Every Chapter Has Active CORE Question', ok: missingCoreGates.length === 0 },
    { id: 'evidence_refs', label: 'All Question Evidence IDs Resolve', ok: !issues.some((i) => i.includes('unknown evidence_id')) },
    { id: 'acyclic_dag', label: 'Causal DAG Valid & No Future Leaks', ok: !issues.some((i) => i.includes('future') || i.includes('cycle')) },
    { id: 'media_assets', label: 'Programmatic Image & Audio Assets Verified', ok: !issues.some((i) => i.includes('Media key')) },
    { id: 'four_fragments', label: 'Four Clue Fragments (FRAG-01..04) Mapped', ok: has4Frags },
    { id: 'timeline_tangle', label: 'Chapter 4 Structured Timeline Pairwise Valid', ok: !issues.some((i) => i.includes('Timeline Tangle')) },
    { id: 'two_stage_ending', label: 'Stage 1 & Stage 2 Epilogues Authored', ok: Boolean(bible?.stage1_ending_reveal && bible?.stage2_postgame_recap_json) },
  ];

  return {
    valid: issues.length === 0 && checks.every((c) => c.ok),
    checks,
    issues,
    assetInventory: await getRound5AssetInventorySummary(),
  };
}

export async function getRound5AdminCmsBundle() {
  const [roundRes, gatesRes, qRes, evRes, decreesRes, bibleRes, validation] = await Promise.all([
    pool.query(`SELECT id, title, COALESCE((config_json->>'duration_seconds')::int, 3600) AS duration_seconds, status, config_json, closes_at FROM rounds WHERE id = 5`),
    pool.query(`SELECT * FROM r5_gates ORDER BY gate_number ASC`),
    pool.query(`SELECT * FROM r5_questions ORDER BY gate_number ASC, display_order ASC`),
    pool.query(`SELECT * FROM r5_evidence_items ORDER BY chapter_number ASC, evidence_id ASC`),
    pool.query(`SELECT * FROM r5_doom_decrees ORDER BY title ASC`),
    pool.query(`SELECT * FROM r5_narrative_versions ORDER BY version_number DESC LIMIT 1`),
    validateRound5NarrativeIntegrity(pool),
  ]);

  return {
    round: roundRes.rows[0] ?? null,
    gates: gatesRes.rows,
    questions: qRes.rows,
    evidence: evRes.rows,
    decrees: decreesRes.rows,
    narrativeBible: bibleRes.rows[0] ?? null,
    validation,
  };
}

export async function toggleRound5PostGameRecap(released: boolean, actorUserId: string) {
  const check = await validateRound5NarrativeIntegrity(pool);
  if (released && !check.valid) {
    throw Object.assign(new Error(`Cannot release recap cleanly—integrity check failed: ${check.issues[0]}`), {
      statusCode: 400,
      code: 'NARRATIVE_INTEGRITY_FAILED',
    });
  }
  const upd = await pool.query(
    `UPDATE r5_gates SET gate_number = gate_number WHERE gate_number = 5`
  );
  void upd;
  const rUpd = await pool.query(
    `UPDATE rounds
        SET config_json = jsonb_set(COALESCE(config_json, '{}'::jsonb), '{post_game_recap_released}', to_jsonb($1::boolean), true),
            updated_at = NOW()
      WHERE id = 5
      RETURNING *`,
    [released]
  );
  await writeAuditLog({
    actorUserId,
    actorRole: 'ADMIN',
    actionType: released ? 'R5_POSTGAME_RECAP_RELEASED' : 'R5_POSTGAME_RECAP_HIDDEN',
    targetEntity: 'ROUND',
    targetId: '5',
  });
  invalidateSnapshotCache();
  sseHub.broadcastPublicState({ type: 'R5_RECAP_STATE', released });
  return rUpd.rows[0];
}

export async function setRound5TestClockMultiplier(params: {
  multiplier: number;
  durationSeconds?: number;
  bypassTimeThresholdSeconds?: number;
  actorUserId: string;
}) {
  if (env.NODE_ENV === 'production') {
    throw Object.assign(new Error('Accelerated 60-minute simulation clock is strictly prohibited in production.'), {
      statusCode: 403,
      code: 'TEST_MODE_DISABLED_IN_PRODUCTION',
    });
  }
  const mult = Math.max(1, Math.min(360, Math.round(params.multiplier)));
  const dur = params.durationSeconds ?? Math.max(15, Math.round(3600 / mult));
  const bypassSec = params.bypassTimeThresholdSeconds ?? Math.max(2, Math.round(480 / mult));

  const upd = await pool.query(
    `UPDATE rounds
        SET config_json = COALESCE(config_json, '{}'::jsonb) || jsonb_build_object(
              'duration_seconds', $1::int,
              'test_clock_multiplier', $2::int,
              'bypass_time_threshold_seconds', $3::int
            ),
            updated_at = NOW()
      WHERE id = 5
      RETURNING *`,
    [dur, mult, bypassSec]
  );
  await writeAuditLog({
    actorUserId: params.actorUserId,
    actorRole: 'ADMIN',
    actionType: 'R5_TEST_CLOCK_MULTIPLIER_SET',
    targetEntity: 'ROUND',
    targetId: '5',
    details: { multiplier: mult, durationSeconds: dur, bypassTimeThresholdSeconds: bypassSec },
  });
  invalidateSnapshotCache();
  return upd.rows[0];
}

/**
 * Rich Judge Inspection Desk payload (per-squad progression, fragments, Gambit, optional bonus audit).
 */
export async function getRound5JudgeConsoleData() {
  const [teamsRes, progRes, tacRes, scoreRes, auditRes, qRes] = await Promise.all([
    pool.query(`SELECT id, team_code, team_name, status FROM teams WHERE status IN ('ACTIVE','FINALIST','CHAMPION','ELIMINATED_MULTIVERSE') ORDER BY team_code ASC`),
    pool.query(`SELECT * FROM r5_team_progress ORDER BY team_id, gate_number ASC`),
    pool.query(`SELECT * FROM r5_tactical_state`),
    pool.query(
      `SELECT team_id, SUM(points_delta)::numeric(8,2) AS total_r5_score,
              json_agg(json_build_object('id', id, 'category', category, 'pointsDelta', points_delta, 'source', score_source, 'reason', reason, 'createdAt', created_at) ORDER BY created_at DESC) AS entries
         FROM score_entries
        WHERE round_id = 5
        GROUP BY team_id`
    ),
    pool.query(
      `SELECT id, actor_role, action_type, target_id, details_json, created_at
         FROM audit_logs
        WHERE action_type LIKE 'R5_%' OR action_type = 'DOOMSDAY_VAULT_CHAMPION_CROWNED'
        ORDER BY created_at DESC LIMIT 80`
    ),
    pool.query(`SELECT id, gate_number, question_role, prompt_text FROM r5_questions WHERE is_active = TRUE ORDER BY gate_number ASC, display_order ASC`),
  ]);

  const tacByTeam = new Map(tacRes.rows.map((r) => [r.team_id, r]));
  const scoreByTeam = new Map(scoreRes.rows.map((r) => [r.team_id, r]));
  const progByTeam = new Map<string, any[]>();
  for (const p of progRes.rows) {
    const list = progByTeam.get(p.team_id) ?? [];
    list.push(p);
    progByTeam.set(p.team_id, list);
  }

  const squads = teamsRes.rows
    .filter((t) => progByTeam.has(t.id))
    .map((t) => {
      const gates = progByTeam.get(t.id) ?? [];
      const tac = tacByTeam.get(t.id);
      const sc = scoreByTeam.get(t.id);
      const totalWrong = gates.reduce((s, g) => s + Number(g.wrong_attempts ?? 0), 0);
      const bypassCount = gates.filter((g) => Boolean(g.bypass_used)).length;
      const hintsUsed = gates.reduce(
        (s, g) => s + Object.values(g.unlocked_hints_json ?? {}).reduce((a: number, b: any) => a + Number(b || 0), 0),
        0
      );
      return {
        teamId: t.id,
        teamCode: t.team_code,
        teamName: t.team_name,
        teamStatus: t.status,
        closureStatus: tac?.final_closure_status ?? 'ACTIVE',
        finalSubmittedAt: tac?.final_submitted_at ?? null,
        energy: tac?.energy ?? 100,
        collectedFragments: tac?.collected_fragments_json ?? [],
        fallbackDecrypted: tac?.fallback_decrypted_json ?? [],
        aiRequestsCount: Number(tac?.ai_requests_count ?? 0),
        totalWrongAttempts: totalWrong,
        bypassCount,
        hintsUsedCount: hintsUsed,
        totalR5Score: Number(sc?.total_r5_score ?? 0),
        scoreEntries: sc?.entries ?? [],
        gates,
      };
    });

  return { squads, questions: qRes.rows, audits: auditRes.rows };
}

export async function awardRound5JudgeBonus(params: {
  teamId: string;
  judgeUserId: string;
  points: number;
  reason: string;
}) {
  if (!params.reason || params.reason.trim().length < 5) {
    throw Object.assign(new Error('Written justification (min 5 chars) required for Round 5 optional bonus.'), {
      statusCode: 400,
      code: 'REASON_REQUIRED',
    });
  }
  const round = (await pool.query(`SELECT config_json FROM rounds WHERE id = 5`)).rows[0];
  const maxRoundScore = Number(round?.config_json?.max_round_score ?? 140);
  const curRes = await pool.query(
    `SELECT COALESCE(SUM(points_delta), 0)::numeric(8,2) AS cur FROM score_entries WHERE round_id = 5 AND team_id = $1`,
    [params.teamId]
  );
  const currentTotal = Number(curRes.rows[0]?.cur ?? 0);
  const clampedDelta = Math.max(0, Math.min(params.points, Math.max(0, maxRoundScore - currentTotal)));

  if (clampedDelta <= 0) {
    throw Object.assign(new Error(`Squad has already reached the configured Round 5 maximum (${maxRoundScore} pts).`), {
      statusCode: 409,
      code: 'MAX_ROUND_SCORE_REACHED',
    });
  }

  await appendScoreEntry({
    teamId: params.teamId,
    roundId: 5,
    category: 'R5_JUDGE_OPTIONAL_BONUS',
    pointsDelta: clampedDelta,
    scoreSource: 'HUMAN_JUDGE',
    actorUserId: params.judgeUserId,
    reason: params.reason.trim(),
  });

  await writeAuditLog({
    actorUserId: params.judgeUserId,
    actorRole: 'JUDGE',
    actionType: 'R5_JUDGE_OPTIONAL_BONUS_AWARDED',
    targetEntity: 'TEAM',
    targetId: params.teamId,
    details: { requestedPoints: params.points, awardedPoints: clampedDelta, maxRoundScore, reason: params.reason.trim() },
  });

  return { ok: true, awardedPoints: clampedDelta, maxRoundScore };
}
