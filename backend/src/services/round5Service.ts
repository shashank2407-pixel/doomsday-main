import crypto from 'crypto';
import { PoolClient } from 'pg';
import { DbQueryable, pool, withTransaction } from '../db/pool';
import { writeAuditLog } from './shared/auditService';
import { sseHub } from './shared/sseHubService';
import { R5_KEYPAD_AUDIO_SPEC } from './round5MediaAssets';
import { appendScoreEntry } from './shared/scoringService';
import { assertRoundActiveAndUnpaused, getPublicEventSnapshot, invalidateSnapshotCache, onSnapshotInvalidate } from './shared/stateMachineService';
import {
  computePairwiseTimelineAccuracyR5,
  getRound5IdempotentReplay,
  hasR5OverhaulSchema,
  saveRound5IdempotentReplay,
} from './round5OverhaulService';

export type TacticalProtocol = 'AEGIS_SHIELD' | 'QUANTUM_ORACLE' | 'CHRONO_TAX' | 'DOOMS_GAMBIT';

let schemaEnsured = false;
const ensuredTacticalTeams = new Set<string>();
let r5CatalogCache: { gates: any[]; questions: any[]; activeDecree: any | null; expiresAtMs: number } | null = null;
let r5CatalogInFlight: Promise<{ gates: any[]; questions: any[]; activeDecree: any | null }> | null = null;
let r5StandingCache: { data: { standings: any[]; leader: any | null }; expiresAtMs: number } | null = null;
let r5StandingInFlight: Promise<{ standings: any[]; leader: any | null }> | null = null;
let r5CacheGen = 0;

onSnapshotInvalidate(() => {
  r5CacheGen += 1;
  r5CatalogCache = null;
  r5CatalogInFlight = null;
  r5StandingCache = null;
  r5StandingInFlight = null;
  ensuredTacticalTeams.clear();
});

export async function ensureRound5TacticalSchema(db: DbQueryable = pool) {
  if (schemaEnsured) return;
  await db.query(`
    CREATE TABLE IF NOT EXISTS r5_tactical_state (
      team_id               UUID PRIMARY KEY REFERENCES teams(id) ON DELETE CASCADE,
      energy                INT NOT NULL DEFAULT 100 CHECK (energy BETWEEN 0 AND 200),
      shield_until          TIMESTAMPTZ,
      gambit_until          TIMESTAMPTZ,
      revealed_question_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
      last_bounty_decree_id UUID,
      last_sabotage_at      TIMESTAMPTZ,
      sabotaged_by_code     VARCHAR(32),
      sabotage_note         TEXT,
      updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  schemaEnsured = true;
}

function normalizeAnswer(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildSafeOracleHint(question: any): string {
  if (question.hint_text && String(question.hint_text).trim().length > 0) {
    return String(question.hint_text).trim();
  }
  if (question.gate_number === 4) {
    return 'Chronological Anchor: trace cause-and-effect order across the listed events.';
  }
  const ans = String(question.correct_answer_json ?? '').trim();
  const cleanLen = ans.replace(/\s+/g, '').length;
  const firstChar = ans.charAt(0).toUpperCase();
  return ans.length > 0
    ? `Cipher signature: starts with "${firstChar}..." (${cleanLen} alphanumeric chars).`
    : 'Inspect the prompt wording carefully.';
}

async function getActiveDecree(db: DbQueryable) {
  const res = await db.query(
    `SELECT * FROM r5_doom_decrees
      WHERE is_currently_active = TRUE AND (expires_at IS NULL OR expires_at > NOW())
      LIMIT 1`
  );
  return res.rows[0] ?? null;
}

async function getVaultStanding(db: DbQueryable) {
  const res = await db.query(
    `SELECT t.id AS team_id, t.team_code, t.team_name,
            COUNT(*) FILTER (WHERE p.status = 'SOLVED')::int AS solved_count,
            MAX(CASE WHEN p.status IN ('UNLOCKED','SOLVED') THEN p.gate_number ELSE 0 END)::int AS max_gate,
            MAX(p.solved_at) AS last_solved_at
       FROM teams t
       JOIN r5_team_progress p ON p.team_id = t.id
      WHERE t.status IN ('FINALIST', 'CHAMPION')
      GROUP BY t.id, t.team_code, t.team_name
      ORDER BY solved_count DESC, max_gate DESC, last_solved_at ASC NULLS LAST, t.team_code ASC`
  );
  return {
    standings: res.rows,
    leader: res.rows[0] ?? null,
  };
}

async function getCachedRound5Catalog() {
  const now = Date.now();
  const decreeValid = !r5CatalogCache?.activeDecree?.expires_at || now < new Date(r5CatalogCache.activeDecree.expires_at).getTime();
  if (r5CatalogCache && now < r5CatalogCache.expiresAtMs && decreeValid) {
    return r5CatalogCache;
  }
  if (r5CatalogInFlight) return r5CatalogInFlight;

  const gen = r5CacheGen;
  const overhaul = await hasR5OverhaulSchema(pool);
  const loader = Promise.all([
    pool.query(
      overhaul
        ? `SELECT gate_number, title, gate_type, survivors_after_gate, chapter_subtitle, story_intro, story_unlock_note, suggested_minutes, max_points
             FROM r5_gates ORDER BY gate_number ASC`
        : `SELECT gate_number, title, gate_type, survivors_after_gate FROM r5_gates ORDER BY gate_number ASC`
    ),
    pool.query(
      overhaul
        ? `SELECT id, gate_number, display_order, COALESCE(question_role, 'CORE') AS question_role,
                  prompt_text, media_asset_id, media_key, options_json,
                  hint_text, hint_tiers_json, COALESCE(max_points, 20) AS max_points,
                  evidence_refs_json, correct_answer_json,
                  COALESCE(unlocked_clue_text, '') AS unlocked_clue_text
             FROM r5_questions
            WHERE is_active = TRUE
            ORDER BY gate_number ASC, display_order ASC`
        : `SELECT id, gate_number, display_order, 'CORE' AS question_role,
                  prompt_text, media_asset_id, NULL AS media_key, options_json,
                  hint_text, '[]'::jsonb AS hint_tiers_json, 20 AS max_points,
                  '[]'::jsonb AS evidence_refs_json, correct_answer_json,
                  '' AS unlocked_clue_text
             FROM r5_questions
            WHERE is_active = TRUE
            ORDER BY gate_number ASC, display_order ASC`
    ),
    getActiveDecree(pool),
  ])
    .then(([gatesRes, questionsRes, activeDecree]) => {
      const entry = {
        gates: gatesRes.rows,
        questions: questionsRes.rows,
        activeDecree,
        expiresAtMs: Date.now() + 5000,
      };
      if (r5CacheGen === gen) r5CatalogCache = entry;
      return entry;
    })
    .finally(() => {
      if (r5CatalogInFlight === loader) r5CatalogInFlight = null;
    });

  r5CatalogInFlight = loader;
  return loader;
}

async function getCachedVaultStanding() {
  if (r5StandingCache && Date.now() < r5StandingCache.expiresAtMs) {
    return r5StandingCache.data;
  }
  if (r5StandingInFlight) return r5StandingInFlight;

  const gen = r5CacheGen;
  const loader = getVaultStanding(pool)
    .then((data) => {
      if (r5CacheGen === gen) r5StandingCache = { data, expiresAtMs: Date.now() + 1500 };
      return data;
    })
    .finally(() => {
      if (r5StandingInFlight === loader) r5StandingInFlight = null;
    });

  r5StandingInFlight = loader;
  return loader;
}

async function ensureTeamTacticalRow(db: DbQueryable, teamId: string) {
  if (db === pool && ensuredTacticalTeams.has(teamId)) return;
  await db.query(
    `INSERT INTO r5_tactical_state (team_id) VALUES ($1) ON CONFLICT (team_id) DO NOTHING`,
    [teamId]
  );
  if (ensuredTacticalTeams.size > 2000) ensuredTacticalTeams.clear();
  ensuredTacticalTeams.add(teamId);
}

/**
 * Participant view for Round 5: strictly OMITS correct_answer_json, accepted_aliases_json,
 * unrevealed progressive hints, locked chapters, and unreleased Stage 2 post-game recap.
 */
export async function getRound5ParticipantState(teamId: string, userId?: string) {
  await ensureRound5TacticalSchema();
  await ensureTeamTacticalRow(pool, teamId);
  const overhaul = await hasR5OverhaulSchema(pool);

  const [catalog, progressRes, tacticalRes, standing, roundRes] = await Promise.all([
    getCachedRound5Catalog(),
    pool.query(
      overhaul
        ? `SELECT gate_number, status, unlocked_at, solved_at, wrong_attempts, cooldown_until,
                  solved_question_ids_json, collected_clues_json, unlocked_hints_json,
                  bypass_used, bypass_reason, bypass_at,
                  best_partial_score, core_attempts, state_version
             FROM r5_team_progress WHERE team_id = $1 ORDER BY gate_number ASC`
        : `SELECT gate_number, status, unlocked_at, solved_at, wrong_attempts, cooldown_until,
                  solved_question_ids_json, collected_clues_json
             FROM r5_team_progress WHERE team_id = $1 ORDER BY gate_number ASC`,
      [teamId]
    ),
    pool.query(`SELECT * FROM r5_tactical_state WHERE team_id = $1`, [teamId]),
    getCachedVaultStanding(),
    pool.query(`SELECT status, COALESCE((config_json->>'duration_seconds')::int, 3600) AS duration_seconds, closes_at, config_json FROM rounds WHERE id = 5`),
  ]);

  const gatesRes = { rows: catalog.gates };
  const questionsRes = { rows: catalog.questions };
  const activeDecree = catalog.activeDecree;
  const roundMeta = roundRes.rows[0] ?? {};
  const roundCfg = roundMeta.config_json ?? {};

  const tactical = tacticalRes.rows[0];
  const revealedSet = new Set<string>(Array.isArray(tactical?.revealed_question_ids) ? tactical.revealed_question_ids : []);
  const fallbackDecrypted: string[] = Array.isArray(tactical?.fallback_decrypted_json) ? tactical.fallback_decrypted_json : [];
  const fallbackSet = new Set<string>(fallbackDecrypted);
  const unlockedGates = new Set(
    progressRes.rows.filter((p) => p.status === 'UNLOCKED' || p.status === 'SOLVED').map((p) => p.gate_number)
  );

  const revealedHints: Record<string, string> = {};
  const progressiveHints: Record<string, { tier: number; maxTier: number; hints: string[] }> = {};
  const visibleQuestions = questionsRes.rows
    .filter((q) => unlockedGates.has(q.gate_number))
    .map((q) => {
      if (revealedSet.has(q.id)) {
        revealedHints[q.id] = buildSafeOracleHint(q);
      }
      const gateProg = progressRes.rows.find((p) => p.gate_number === q.gate_number);
      const allTiers: string[] = Array.isArray(q.hint_tiers_json) && q.hint_tiers_json.length > 0
        ? q.hint_tiers_json.map(String)
        : q.hint_text
        ? [String(q.hint_text)]
        : [];
      const unlockedTier = Number(gateProg?.unlocked_hints_json?.[q.id] ?? 0);
      progressiveHints[q.id] = {
        tier: unlockedTier,
        maxTier: allTiers.length,
        hints: allTiers.slice(0, unlockedTier),
      };

      const { hint_text: _h, hint_tiers_json: _ht, correct_answer_json: _a, unlocked_clue_text: rawClueText, ...safeQ } = q;
      const isGateOrQuestionSolved =
        gateProg?.status === 'SOLVED' ||
        (Array.isArray(gateProg?.solved_question_ids_json) && gateProg.solved_question_ids_json.includes(q.id));
      const bypassStillNeedsFallback = Boolean(gateProg?.bypass_used) && !fallbackSet.has(`FRAG-0${q.gate_number}`);
      const revealedGateClue =
        isGateOrQuestionSolved && !bypassStillNeedsFallback && typeof rawClueText === 'string' && rawClueText.trim().length > 0
          ? rawClueText.trim()
          : null;
      if (Array.isArray(safeQ.options_json) && safeQ.gate_number === 4) {
        const copy = [...safeQ.options_json].sort((a: any, b: any) => {
          const ha = crypto.createHash('sha256').update(`${teamId}:${a.id}`).digest('hex');
          const hb = crypto.createHash('sha256').update(`${teamId}:${b.id}`).digest('hex');
          return ha.localeCompare(hb);
        });
        return { ...safeQ, options_json: copy, unlockedClueText: revealedGateClue };
      }
      return { ...safeQ, unlockedClueText: revealedGateClue };
    });

  const myRow = standing.standings.find((s) => s.team_id === teamId);
  const leader = standing.leader;
  const isLeader = Boolean(leader && leader.team_id === teamId);
  const isTrailing = Boolean(leader && leader.team_id !== teamId && ((myRow?.solved_count ?? 0) < leader.solved_count || (myRow?.max_gate ?? 1) < leader.max_gate));

  const baseOracleCost = isTrailing ? 25 : 45;
  const oracleCost = activeDecree?.effect_code === 'SWAPPED_CLUES' ? Math.floor(baseOracleCost / 2) : baseOracleCost;
  const freeBountyAvailable = Boolean(
    activeDecree?.effect_code === 'CUSTOM_BANNER' &&
    !isLeader &&
    tactical?.last_bounty_decree_id !== activeDecree.id
  );
  const chronoTaxCost = freeBountyAvailable ? 0 : 50;

  let overhaulData: Record<string, unknown> = {};
  if (overhaul) {
    const unlockedNums = Array.from(unlockedGates);
    const [evRes, draftRes, tutorRes, bibleRes, evStateRes] = await Promise.all([
      unlockedNums.length > 0
        ? pool.query(
            `SELECT evidence_id, chapter_number, title, category, is_primary_clue, authenticity_status,
                    source_label, occurred_at_utc, displayed_timestamp, created_at_utc,
                    narrative_summary, content_text, media_key, contributes_fragment, accessibility_json
               FROM r5_evidence_items
              WHERE is_active = TRUE AND chapter_number = ANY($1::int[])
              ORDER BY chapter_number ASC, is_primary_clue DESC, evidence_id ASC`,
            [unlockedNums]
          )
        : Promise.resolve({ rows: [] }),
      pool.query(`SELECT draft_key, payload_json, version, updated_at FROM r5_squad_drafts WHERE team_id = $1`, [teamId]),
      userId
        ? pool.query(
            `SELECT id, chapter_number, user_prompt, assistant_reply, provider_used, created_at
               FROM r5_ai_tutor_turns WHERE team_id = $1 ORDER BY created_at DESC LIMIT 20`,
            [teamId]
          )
        : Promise.resolve({ rows: [] }),
      pool.query(
        `SELECT title, opening_briefing, stage1_ending_reveal, stage2_postgame_recap_json, characters_json
           FROM r5_narrative_versions ORDER BY version_number DESC LIMIT 1`
      ),
      pool.query(`SELECT projector_payload_json FROM event_state WHERE id = 1`),
    ]);

    const bible = bibleRes.rows[0];
    const g5Solved = progressRes.rows.some((p) => p.gate_number === 5 && p.status === 'SOLVED');
    const vaultCompleted = tactical?.final_closure_status === 'VAULT_COMPLETED' || g5Solved;
    const recapReleased = Boolean(roundCfg.post_game_recap_released) && ['SUBMISSION_CLOSED', 'FINALIZED'].includes(roundMeta.status);

    const p1 = progressRes.rows.find((p) => Number(p.gate_number) === 1);
    const p4 = progressRes.rows.find((p) => Number(p.gate_number) === 4);
    const g1Resolved = p1?.status === 'SOLVED' && (!p1?.bypass_used || fallbackSet.has('FRAG-01'));
    const g4Resolved = p4?.status === 'SOLVED' && (!p4?.bypass_used || fallbackSet.has('FRAG-04'));

    const filteredEvidence = evRes.rows.filter((ev: any) => {
      if (ev.evidence_id === 'EV5-02') return g1Resolved;
      if (ev.evidence_id === 'EV5-06') return g4Resolved;
      if (ev.evidence_id === 'EV5-13') return vaultCompleted;
      return true;
    });

    const bypassAttemptThreshold = Number(roundCfg.bypass_attempt_threshold ?? 5);
    const clockScale = Number(roundCfg.test_clock_multiplier ?? 1) > 1 ? Number(roundCfg.test_clock_multiplier) : 1;
    const bypassTimeThresholdSec = Math.max(5, Math.floor(Number(roundCfg.bypass_time_threshold_seconds ?? 480) / clockScale));
    const bypassEligibility: Record<number, { eligible: boolean; attempts: number; attemptThreshold: number; elapsedSec: number; timeThresholdSec: number; bypassUsed: boolean }> = {};
    for (const p of progressRes.rows) {
      const gn = Number(p.gate_number);
      if (gn >= 1 && gn <= 4) {
        const attempts = Number(p.wrong_attempts ?? 0);
        const elapsedSec = p.unlocked_at ? Math.max(0, Math.floor((Date.now() - new Date(p.unlocked_at).getTime()) / 1000)) : 0;
        bypassEligibility[gn] = {
          eligible: p.status === 'UNLOCKED' && (attempts >= bypassAttemptThreshold || elapsedSec >= bypassTimeThresholdSec),
          attempts,
          attemptThreshold: bypassAttemptThreshold,
          elapsedSec,
          timeThresholdSec: bypassTimeThresholdSec,
          bypassUsed: Boolean(p.bypass_used),
        };
      }
    }

    const collectedFragments: string[] = Array.isArray(tactical?.collected_fragments_json) ? tactical.collected_fragments_json : [];

    overhaulData = {
      storyTitle: bible?.title ?? 'The Missing Six Minutes',
      openingBriefing: bible?.opening_briefing ?? null,
      characters: Array.isArray(bible?.characters_json)
        ? bible.characters_json.map((c: any) => ({
            id: String(c?.id ?? c?.name ?? ''),
            name: String(c?.name ?? c?.id ?? ''),
          }))
        : [],
      evidenceLocker: filteredEvidence,
      progressiveHints,
      drafts: Object.fromEntries(draftRes.rows.map((d) => [d.draft_key, { payload: d.payload_json, version: Number(d.version), updatedAt: d.updated_at }])),
      collectedFragments,
      fallbackDecrypted,
      bypassEligibility,
      closureStatus: tactical?.final_closure_status ?? 'ACTIVE',
      finalSubmittedAt: tactical?.final_submitted_at ?? null,
      imposterReveal: vaultCompleted ? evStateRes.rows[0]?.projector_payload_json?.r5ImposterReveal ?? null : null,
      stage1EndingReveal: vaultCompleted ? bible?.stage1_ending_reveal ?? null : null,
      stage2PostGameRecap: recapReleased ? bible?.stage2_postgame_recap_json ?? null : null,
      recapReleased,
      aiTutorEnabled: Boolean(roundCfg.ai_tutor_enabled ?? true),
      aiTutorHistory: [...tutorRes.rows].reverse(),
      policy: {
        freeAttemptsBeforeCooldown: Number(roundCfg.free_attempts_before_cooldown ?? 3),
        escalationCooldowns: roundCfg.escalation_cooldowns_seconds ?? [15, 30, 60],
        checkpointLockoutsEnabled: Boolean(roundCfg.checkpoint_lockouts_enabled ?? false),
        bypassAttemptThreshold,
        bypassTimeThresholdSec,
      },
    };
  }

  const progressByGate = new Map(progressRes.rows.map((p) => [Number(p.gate_number), p]));
  const safeGates = gatesRes.rows.map((g) => {
    const gNum = Number(g.gate_number);
    const p = progressByGate.get(gNum);
    const isUnlocked = p && ['UNLOCKED', 'SOLVED'].includes(p.status);
    const bypassStillPending = Boolean(p?.bypass_used) && !fallbackSet.has(`FRAG-0${gNum}`);
    const isSolvedClean = p?.status === 'SOLVED' && !bypassStillPending;
    return {
      ...g,
      story_intro: isUnlocked ? g.story_intro ?? null : null,
      story_unlock_note: isSolvedClean ? g.story_unlock_note ?? null : null,
    };
  });

  return {
    gates: safeGates,
    progress: progressRes.rows,
    questions: visibleQuestions,
    revealedHints,
    keypadFrequencies: R5_KEYPAD_AUDIO_SPEC,
    keypadWaveform: 'sine' as const,
    keypadAudioVersion: 'pure-sine-v2',
    ...overhaulData,
    tactical: {
      energy: tactical?.energy ?? 100,
      shieldUntil: tactical?.shield_until ?? null,
      gambitUntil: tactical?.gambit_until ?? null,
      sabotagedByCode: tactical?.sabotaged_by_code ?? null,
      sabotageNote: tactical?.sabotage_note ?? null,
      lastSabotageAt: tactical?.last_sabotage_at ?? null,
      isLeader,
      isTrailing,
      leaderTeamCode: leader?.team_code ?? null,
      leaderGate: leader?.max_gate ?? 1,
      activeDecreeCode: activeDecree?.effect_code ?? null,
      costs: {
        AEGIS_SHIELD: 35,
        QUANTUM_ORACLE: oracleCost,
        CHRONO_TAX: chronoTaxCost,
        DOOMS_GAMBIT: 30,
      },
    },
  };
}

export async function activateRound5TacticalProtocol(params: {
  teamId: string;
  userId: string;
  protocol: TacticalProtocol;
  questionId?: string;
  idempotencyKey?: string;
}) {
  await ensureRound5TacticalSchema();
  const overhaul = await hasR5OverhaulSchema(pool);

  const out = await withTransaction(async (client: PoolClient) => {
    await assertRoundActiveAndUnpaused(client, 5);
    if (overhaul && params.idempotencyKey) {
      const replay = await getRound5IdempotentReplay(client, params.teamId, `tac:${params.protocol}:${params.idempotencyKey}`);
      if (replay) return replay.response_json;
    }

    const activeProg = await client.query(
      `SELECT gate_number FROM r5_team_progress WHERE team_id = $1 AND status = 'UNLOCKED' ORDER BY gate_number DESC LIMIT 1`,
      [params.teamId]
    );
    if (activeProg.rows.length === 0) {
      throw Object.assign(new Error('No unlocked active gate available for tactical protocols.'), { statusCode: 403, code: 'NO_ACTIVE_GATE' });
    }
    const currentGate = activeProg.rows[0].gate_number;

    await ensureTeamTacticalRow(client, params.teamId);
    const activeDecree = await getActiveDecree(client);
    const standing = await getVaultStanding(client);
    const leader = standing.leader;

    // Lock target before or in consistent ID order if CHRONO_TAX to eliminate deadlock risk
    const targetLeaderId = params.protocol === 'CHRONO_TAX' && leader && leader.team_id !== params.teamId ? leader.team_id : null;
    if (params.protocol === 'CHRONO_TAX' && !targetLeaderId) {
      throw Object.assign(new Error('You are already the Vault Leader (or no rival leader exists to target).'), {
        statusCode: 409,
        code: 'NO_RIVAL_LEADER',
      });
    }

    if (targetLeaderId) {
      await ensureTeamTacticalRow(client, targetLeaderId);
      await client.query(`SELECT gate_number FROM r5_team_progress WHERE team_id = $1 AND status = 'UNLOCKED' ORDER BY gate_number ASC FOR UPDATE`, [targetLeaderId]);
      await client.query(`SELECT pg_advisory_xact_lock(555002)`);
      const ids = [params.teamId, targetLeaderId].sort();
      await client.query(`SELECT team_id FROM r5_tactical_state WHERE team_id = ANY($1::uuid[]) ORDER BY team_id ASC FOR UPDATE`, [ids]);
    } else {
      await client.query(`SELECT team_id FROM r5_tactical_state WHERE team_id = $1 FOR UPDATE`, [params.teamId]);
    }

    const tacRes = await client.query(`SELECT * FROM r5_tactical_state WHERE team_id = $1`, [params.teamId]);
    const myTac = tacRes.rows[0];
    const myRow = standing.standings.find((s) => s.team_id === params.teamId);
    const isLeader = Boolean(leader && leader.team_id === params.teamId);
    const isTrailing = Boolean(leader && leader.team_id !== params.teamId && ((myRow?.solved_count ?? 0) < leader.solved_count || (myRow?.max_gate ?? 1) < leader.max_gate));

    let cost = 0;
    let message = '';

    if (params.protocol === 'AEGIS_SHIELD') {
      cost = 35;
      if (myTac.energy < cost) {
        throw Object.assign(new Error(`Need ${cost} Tactical EN for Aegis Firewall.`), { statusCode: 409, code: 'INSUFFICIENT_ENERGY' });
      }
      await client.query(
        `UPDATE r5_tactical_state
            SET energy = energy - $2, shield_until = NOW() + interval '20 seconds', updated_at = NOW()
          WHERE team_id = $1`,
        [params.teamId, cost]
      );
      message = 'Aegis Firewall engaged for 20s: immune to cooldowns, Eclipse penalty, and Chrono Tax!';
    } else if (params.protocol === 'QUANTUM_ORACLE') {
      if (!params.questionId) {
        throw Object.assign(new Error('Select a question to inspect with Quantum Oracle.'), { statusCode: 400, code: 'QUESTION_REQUIRED' });
      }
      const qRes = await client.query(
        `SELECT * FROM r5_questions WHERE id = $1 AND gate_number = $2 AND is_active = TRUE`,
        [params.questionId, currentGate]
      );
      if (qRes.rows.length === 0) {
        throw Object.assign(new Error('Question is not on your current active gate.'), { statusCode: 404, code: 'NOT_FOUND' });
      }
      const revealed: string[] = Array.isArray(myTac.revealed_question_ids) ? [...myTac.revealed_question_ids] : [];
      if (revealed.includes(params.questionId)) {
        throw Object.assign(new Error('Quantum Oracle already unlocked this question hint.'), { statusCode: 409, code: 'ALREADY_REVEALED' });
      }
      const baseCost = isTrailing ? 25 : 45;
      cost = activeDecree?.effect_code === 'SWAPPED_CLUES' ? Math.floor(baseCost / 2) : baseCost;
      if (myTac.energy < cost) {
        throw Object.assign(new Error(`Need ${cost} Tactical EN for Quantum Oracle.`), { statusCode: 409, code: 'INSUFFICIENT_ENERGY' });
      }
      revealed.push(params.questionId);
      await client.query(
        `UPDATE r5_tactical_state
            SET energy = energy - $2, revealed_question_ids = $3, updated_at = NOW()
          WHERE team_id = $1`,
        [params.teamId, cost, JSON.stringify(revealed)]
      );
      message = `Quantum Oracle decrypted hint (-${cost} EN${isTrailing ? ', Underdog Discount applied' : ''}).`;
    } else if (params.protocol === 'CHRONO_TAX') {
      const freeBounty = Boolean(
        activeDecree?.effect_code === 'CUSTOM_BANNER' &&
        !isLeader &&
        myTac.last_bounty_decree_id !== activeDecree.id
      );
      cost = freeBounty ? 0 : 50;
      if (myTac.energy < cost) {
        throw Object.assign(new Error(`Need ${cost} Tactical EN for Chrono Tax.`), { statusCode: 409, code: 'INSUFFICIENT_ENERGY' });
      }
      const attackerTeamRes = await client.query(`SELECT team_code FROM teams WHERE id = $1`, [params.teamId]);
      const attackerCode = attackerTeamRes.rows[0]?.team_code ?? 'RIVAL';

      const targetTac = (await client.query(`SELECT * FROM r5_tactical_state WHERE team_id = $1`, [targetLeaderId])).rows[0];
      const targetShielded = targetTac.shield_until && Date.now() < new Date(targetTac.shield_until).getTime();

      if (targetShielded) {
        await client.query(
          `UPDATE r5_tactical_state
              SET shield_until = NULL,
                  last_sabotage_at = NOW(),
                  sabotaged_by_code = $2,
                  sabotage_note = 'Chrono Tax shattered active Aegis Shield!',
                  updated_at = NOW()
            WHERE team_id = $1`,
          [targetLeaderId, attackerCode]
        );
        message = `Chrono Tax hit ${leader.team_code}'s Aegis Shield and SHATTERED it!`;
      } else {
        await client.query(
          `UPDATE r5_team_progress
              SET cooldown_until = GREATEST(COALESCE(cooldown_until, NOW()), NOW()) + interval '8 seconds'
            WHERE team_id = $1 AND status = 'UNLOCKED'`,
          [targetLeaderId]
        );
        await client.query(
          `UPDATE r5_tactical_state
              SET last_sabotage_at = NOW(),
                  sabotaged_by_code = $2,
                  sabotage_note = 'Firewall Latency (+8s cooldown) injected by trailing squad!',
                  updated_at = NOW()
            WHERE team_id = $1`,
          [targetLeaderId, attackerCode]
        );
        message = `Chrono Tax throttled leader ${leader.team_code} (+8s cooldown) and siphoned +10 EN!`;
      }

      const siphonBonus = targetShielded ? 0 : 10;
      await client.query(
        `UPDATE r5_tactical_state
            SET energy = LEAST(200, energy - $2 + $3),
                last_bounty_decree_id = COALESCE($4, last_bounty_decree_id),
                updated_at = NOW()
          WHERE team_id = $1`,
        [params.teamId, cost, siphonBonus, freeBounty && activeDecree ? activeDecree.id : null]
      );
    } else if (params.protocol === 'DOOMS_GAMBIT') {
      if (currentGate >= 5) {
        throw Object.assign(new Error("Doom's Gambit can only be wagered on Gates 1–4."), { statusCode: 409, code: 'GAMBIT_GATES_1_TO_4' });
      }
      cost = 30;
      if (myTac.energy < cost) {
        throw Object.assign(new Error(`Need ${cost} Tactical EN for Doom's Gambit.`), { statusCode: 409, code: 'INSUFFICIENT_ENERGY' });
      }
      if (myTac.gambit_until && Date.now() < new Date(myTac.gambit_until).getTime()) {
        throw Object.assign(new Error("Doom's Gambit is already active on this gate!"), { statusCode: 409, code: 'GAMBIT_ACTIVE' });
      }
      await client.query(
        `UPDATE r5_tactical_state
            SET energy = energy - $2, gambit_until = NOW() + interval '25 seconds', updated_at = NOW()
          WHERE team_id = $1`,
        [params.teamId, cost]
      );
      message = "Doom's Gambit locked for 25s! Next right answer clears the gate + awards +20 Surge Pts & +50 EN; wrong answer adds +8s cooldown!";
    }

    await writeAuditLog({
      actorUserId: params.userId,
      actorRole: 'TEAM',
      actionType: `R5_TACTICAL_${params.protocol}`,
      targetEntity: 'TEAM',
      targetId: params.teamId,
      details: { cost, currentGate, targetLeaderId },
    }, client);

    const result = { ok: true, protocol: params.protocol, cost, message };
    if (overhaul && params.idempotencyKey) {
      await saveRound5IdempotentReplay(client, params.teamId, `tac:${params.protocol}:${params.idempotencyKey}`, 200, result);
    }
    return result;
  });

  invalidateSnapshotCache();
  const snapshot = await getPublicEventSnapshot();
  sseHub.broadcastPublicState({ type: 'R5_TACTICAL_EVENT', protocol: params.protocol, message: out.message, snapshot });
  return out;
}

export async function evaluateRound5Submission(params: {
  teamId: string;
  userId: string;
  gateNumber: number;
  questionId: string;
  answerPayload: unknown;
  idempotencyKey?: string;
}) {
  await ensureRound5TacticalSchema();
  const overhaul = await hasR5OverhaulSchema(pool);
  const gateCatalog = await getCachedRound5Catalog();
  const gateMeta = gateCatalog.gates.find((g: any) => Number(g.gate_number) === params.gateNumber);
  const needsGlobalCheckpointLock = Boolean(gateMeta?.survivors_after_gate || params.gateNumber === 5);

  const outcome = await withTransaction(async (client) => {
    if (needsGlobalCheckpointLock) {
      await client.query(`SELECT pg_advisory_xact_lock(555001)`);
    }
    const round = await assertRoundActiveAndUnpaused(client, 5);
    if (round.closes_at && Date.now() > new Date(round.closes_at).getTime()) {
      throw Object.assign(new Error('Round 5 has closed at T=0; no further submissions are accepted.'), {
        statusCode: 403,
        code: 'ROUND_CLOSED_DEADLINE',
      });
    }

    if (overhaul && params.idempotencyKey) {
      const replay = await getRound5IdempotentReplay(
        client,
        params.teamId,
        `sub:${params.gateNumber}:${params.questionId}:${params.idempotencyKey}`
      );
      if (replay) return { ...replay.response_json, _replayed: true };
    }

    const roundCfg = round.config_json ?? {};
    const cooldownSec = Number(roundCfg.wrong_answer_cooldown_seconds ?? 3);

    const progRes = await client.query(
      `SELECT * FROM r5_team_progress WHERE team_id = $1 AND gate_number = $2 FOR UPDATE`,
      [params.teamId, params.gateNumber]
    );
    if (progRes.rows.length === 0) {
      throw Object.assign(new Error('Your squad is not registered for Round 5.'), { statusCode: 403, code: 'NOT_FINALIST' });
    }
    const prog = progRes.rows[0];
    if (prog.status === 'ELIMINATED_LOCKOUT') {
      throw Object.assign(new Error('Your squad has been locked out at a checkpoint.'), { statusCode: 403, code: 'LOCKED_OUT_CHECKPOINT' });
    }
    if (prog.status !== 'UNLOCKED') {
      throw Object.assign(new Error(`Gate ${params.gateNumber} is ${prog.status}.`), { statusCode: 409, code: 'GATE_NOT_UNLOCKED' });
    }
    if (prog.cooldown_until && Date.now() < new Date(prog.cooldown_until).getTime()) {
      const waitMs = new Date(prog.cooldown_until).getTime() - Date.now();
      throw Object.assign(new Error(`Cooldown active. Wait ${Math.ceil(waitMs / 1000)}s.`), {
        statusCode: 429,
        code: 'COOLDOWN_ACTIVE',
        details: { retryAfterMs: waitMs },
      });
    }

    await ensureTeamTacticalRow(client, params.teamId);
    const tacRow = (await client.query(`SELECT * FROM r5_tactical_state WHERE team_id = $1 FOR UPDATE`, [params.teamId])).rows[0];
    const activeDecree = await getActiveDecree(client);
    const isShieldActive = Boolean(tacRow.shield_until && Date.now() < new Date(tacRow.shield_until).getTime());
    const isGambitActive = Boolean(tacRow.gambit_until && Date.now() < new Date(tacRow.gambit_until).getTime() && params.gateNumber < 5);

    const qRes = await client.query(`SELECT * FROM r5_questions WHERE id = $1 AND gate_number = $2 AND is_active = TRUE`, [
      params.questionId,
      params.gateNumber,
    ]);
    if (qRes.rows.length === 0) {
      throw Object.assign(new Error('Question not found for this gate.'), { statusCode: 404, code: 'NOT_FOUND' });
    }
    const question = qRes.rows[0];
    const questionRole = (question.question_role ?? 'CORE') as 'CORE' | 'OPTIONAL';

    if (overhaul && params.gateNumber === 5 && questionRole === 'CORE') {
      const bypassedRows = await client.query<{ gate_number: number }>(
        `SELECT gate_number FROM r5_team_progress WHERE team_id = $1 AND gate_number BETWEEN 1 AND 4 AND COALESCE(bypass_used, FALSE) = TRUE`,
        [params.teamId]
      );
      const fallbackDone = new Set<string>(Array.isArray(tacRow.fallback_decrypted_json) ? tacRow.fallback_decrypted_json : []);
      const pendingFrags = bypassedRows.rows.map((r) => `FRAG-0${r.gate_number}`).filter((f) => !fallbackDone.has(f));
      if (pendingFrags.length > 0) {
        throw Object.assign(
          new Error(`Complete Fallback Reconstruction for bypassed chapters (${pendingFrags.join(', ')}) before submitting the final Vault answer.`),
          { statusCode: 409, code: 'FALLBACK_RECONSTRUCTION_REQUIRED', details: { pendingFragments: pendingFrags } }
        );
      }
    }

    let isCorrect = false;
    let pairwiseAccuracy: ReturnType<typeof computePairwiseTimelineAccuracyR5> | null = null;
    if (params.gateNumber === 4 && questionRole === 'CORE') {
      const expected: string[] = Array.isArray(question.correct_answer_json) ? question.correct_answer_json : [];
      const submitted: string[] = Array.isArray(params.answerPayload) ? params.answerPayload.map(String) : [];
      const maxPts = Number(question.max_points ?? 20);
      pairwiseAccuracy = computePairwiseTimelineAccuracyR5(submitted, expected, maxPts);
      isCorrect = pairwiseAccuracy.valid && pairwiseAccuracy.exactMatch;
    } else if (params.gateNumber === 5 && questionRole === 'CORE') {
      const submittedExact = String(params.answerPayload ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toUpperCase();
      const expectedExact = String(question.correct_answer_json ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toUpperCase();
      isCorrect = submittedExact.length > 0 && submittedExact === expectedExact;
    } else {
      const submittedNorm = normalizeAnswer(String(params.answerPayload ?? ''));
      const expectedRaw = String(question.correct_answer_json ?? '');
      const aliases: string[] = Array.isArray(question.accepted_aliases_json) ? question.accepted_aliases_json : [];
      const validSet = new Set([expectedRaw, ...aliases].map(normalizeAnswer).filter(Boolean));
      isCorrect = validSet.has(submittedNorm);
    }

    if (!isCorrect) {
      const nextWrongCount = Number(prog.wrong_attempts ?? 0) + 1;
      let baseWrongCooldown = cooldownSec;
      const freeLimit = roundCfg.free_attempts_before_cooldown != null ? Number(roundCfg.free_attempts_before_cooldown) : null;
      const escCurve: number[] = Array.isArray(roundCfg.escalation_cooldowns_seconds)
        ? roundCfg.escalation_cooldowns_seconds.map(Number)
        : [];
      if (freeLimit !== null && escCurve.length > 0) {
        if (nextWrongCount <= freeLimit) {
          baseWrongCooldown = 0;
        } else {
          const idx = Math.min(escCurve.length - 1, nextWrongCount - freeLimit - 1);
          baseWrongCooldown = escCurve[idx] ?? 60;
        }
      }

      let effectiveCooldown = activeDecree?.effect_code === 'LIGHTS_OUT' && !isShieldActive ? baseWrongCooldown * 2 : baseWrongCooldown;
      let gambitPenaltyPts = 0;
      if (isGambitActive) {
        effectiveCooldown += 8;
        gambitPenaltyPts = -10;
      }
      if (isShieldActive && !isGambitActive) {
        effectiveCooldown = 0;
      }

      await client.query(
        overhaul
          ? `UPDATE r5_team_progress
                SET wrong_attempts = wrong_attempts + 1,
                    best_partial_score = GREATEST(COALESCE(best_partial_score, 0), $4::numeric),
                    cooldown_until = CASE WHEN $3 > 0 THEN NOW() + ($3 || ' seconds')::interval ELSE NULL END,
                    state_version = state_version + 1
              WHERE team_id = $1 AND gate_number = $2`
          : `UPDATE r5_team_progress
                SET wrong_attempts = wrong_attempts + 1,
                    cooldown_until = CASE WHEN $3 > 0 THEN NOW() + ($3 || ' seconds')::interval ELSE NULL END
              WHERE team_id = $1 AND gate_number = $2`,
        overhaul
          ? [params.teamId, params.gateNumber, String(effectiveCooldown), Number(pairwiseAccuracy?.partialScore ?? 0)]
          : [params.teamId, params.gateNumber, String(effectiveCooldown)]
      );
      await client.query(
        `UPDATE r5_tactical_state
            SET energy = LEAST(200, energy + 5),
                gambit_until = CASE WHEN $2 THEN NULL ELSE gambit_until END,
                updated_at = NOW()
          WHERE team_id = $1`,
        [params.teamId, isGambitActive]
      );
      return {
        correct: false,
        gateSolved: false,
        lockedOutTeams: [],
        isChampion: false,
        clues: prog.collected_clues_json,
        gambitPenaltyPts,
        eclipseBonusPts: 0,
        gambitSurgePts: 0,
        optionalBonusPts: 0,
        fragmentSynergyPts: 0,
        pairwiseAccuracy,
        shieldBlockedCooldown: isShieldActive && !isGambitActive,
        cooldownSecondsApplied: effectiveCooldown,
        wrongAttempts: nextWrongCount,
      };
    }

    // Correct Answer! Separate OPTIONAL bonus discovery from CORE completion progression.
    const allGateQRes = await client.query(
      overhaul
        ? `SELECT id, COALESCE(question_role, 'CORE') AS question_role, vault_clue_reward, COALESCE(max_points, 20) AS max_points
             FROM r5_questions WHERE gate_number = $1 AND is_active = TRUE ORDER BY display_order ASC`
        : `SELECT id, 'CORE' AS question_role, vault_clue_reward, 20 AS max_points
             FROM r5_questions WHERE gate_number = $1 AND is_active = TRUE ORDER BY display_order ASC`,
      [params.gateNumber]
    );
    const solvedQIds: string[] = Array.isArray(prog.solved_question_ids_json) ? [...prog.solved_question_ids_json] : [];
    const clues: string[] = Array.isArray(prog.collected_clues_json) ? [...prog.collected_clues_json] : [];

    const alreadySolvedThisQ = solvedQIds.includes(question.id);
    if (isGambitActive) {
      for (const gq of allGateQRes.rows) {
        if ((gq.question_role ?? 'CORE') === 'CORE') {
          if (!solvedQIds.includes(gq.id)) solvedQIds.push(gq.id);
          if (gq.vault_clue_reward && !clues.includes(gq.vault_clue_reward)) clues.push(gq.vault_clue_reward);
        }
      }
    } else {
      if (!alreadySolvedThisQ) solvedQIds.push(question.id);
      if (question.vault_clue_reward && !clues.includes(question.vault_clue_reward)) {
        clues.push(question.vault_clue_reward);
      }
    }

    const optionalBonusPts = questionRole === 'OPTIONAL' && !alreadySolvedThisQ ? Number(roundCfg.optional_discovery_bonus_pts ?? 5) : 0;

    const coreQuestionIds = allGateQRes.rows.filter((gq) => (gq.question_role ?? 'CORE') === 'CORE').map((gq) => gq.id);
    const gateFullySolved = questionRole === 'CORE' && coreQuestionIds.every((id) => solvedQIds.includes(id));

    if (!gateFullySolved) {
      await client.query(
        overhaul
          ? `UPDATE r5_team_progress
                SET solved_question_ids_json = $3, collected_clues_json = $4, state_version = state_version + 1
              WHERE team_id = $1 AND gate_number = $2`
          : `UPDATE r5_team_progress
                SET solved_question_ids_json = $3, collected_clues_json = $4
              WHERE team_id = $1 AND gate_number = $2`,
        [params.teamId, params.gateNumber, JSON.stringify(solvedQIds), JSON.stringify(clues)]
      );
      const partialOut = {
        correct: true,
        gateSolved: false,
        lockedOutTeams: [],
        isChampion: false,
        clues,
        gambitPenaltyPts: 0,
        eclipseBonusPts: 0,
        gambitSurgePts: 0,
        optionalBonusPts,
        fragmentSynergyPts: 0,
        pairwiseAccuracy,
        shieldBlockedCooldown: false,
      };
      if (overhaul && params.idempotencyKey) {
        await saveRound5IdempotentReplay(client, params.teamId, `sub:${params.gateNumber}:${params.questionId}:${params.idempotencyKey}`, 200, partialOut);
      }
      return partialOut;
    }

    // Entire Chapter CORE Solved!
    await client.query(
      overhaul
        ? `UPDATE r5_team_progress
              SET status = 'SOLVED', solved_at = NOW(), solved_question_ids_json = $3,
                  collected_clues_json = $4, best_partial_score = GREATEST(COALESCE(best_partial_score, 0), 20),
                  state_version = state_version + 1
            WHERE team_id = $1 AND gate_number = $2`
        : `UPDATE r5_team_progress
              SET status = 'SOLVED', solved_at = NOW(), solved_question_ids_json = $3, collected_clues_json = $4
            WHERE team_id = $1 AND gate_number = $2`,
      [params.teamId, params.gateNumber, JSON.stringify(solvedQIds), JSON.stringify(clues)]
    );

    const gambitSurgePts = isGambitActive ? 20 : 0;
    const eclipseBonusPts = activeDecree?.effect_code === 'LIGHTS_OUT' ? 15 : 0;
    const energyGain = 15 + (isGambitActive ? 50 : 0) + (activeDecree?.effect_code === 'LIGHTS_OUT' ? 35 : 0);

    // Collect Primary Clue Fragment FRAG-01..04 on Chapters 1..4 & calculate organic fragment synergy on Chapter 5
    const nextCollectedFrags: string[] = overhaul && Array.isArray(tacRow.collected_fragments_json) ? [...tacRow.collected_fragments_json] : [];
    if (overhaul && params.gateNumber <= 4) {
      const fragTag = `FRAG-0${params.gateNumber}`;
      if (!nextCollectedFrags.includes(fragTag)) nextCollectedFrags.push(fragTag);
    }
    const unlockedGate2Clue =
      params.gateNumber === 2 && typeof question.unlocked_clue_text === 'string' && question.unlocked_clue_text.trim().length > 0
        ? question.unlocked_clue_text.trim()
        : null;
    const fragmentSynergyPts =
      overhaul && params.gateNumber === 5 ? nextCollectedFrags.length * Number(roundCfg.fragment_synergy_pts ?? 5) : 0;

    if (overhaul) {
      await client.query(
        `UPDATE r5_tactical_state
            SET energy = LEAST(200, energy + $2),
                gambit_until = CASE WHEN $3 THEN NULL ELSE gambit_until END,
                collected_fragments_json = $4,
                final_closure_status = CASE WHEN $5 = 5 THEN 'VAULT_COMPLETED' ELSE final_closure_status END,
                final_submitted_at = CASE WHEN $5 = 5 THEN NOW() ELSE final_submitted_at END,
                final_snapshot_json = CASE WHEN $5 = 5 THEN $6::jsonb ELSE final_snapshot_json END,
                updated_at = NOW()
          WHERE team_id = $1`,
        [
          params.teamId,
          energyGain,
          isGambitActive,
          JSON.stringify(nextCollectedFrags),
          params.gateNumber,
          params.gateNumber === 5
            ? JSON.stringify({
                breachedAt: new Date().toISOString(),
                collectedFragments: nextCollectedFrags,
                solvedVectorSubmitted: true,
              })
            : null,
        ]
      );
    } else {
      await client.query(
        `UPDATE r5_tactical_state
            SET energy = LEAST(200, energy + $2),
                gambit_until = CASE WHEN $3 THEN NULL ELSE gambit_until END,
                updated_at = NOW()
          WHERE team_id = $1`,
        [params.teamId, energyGain, isGambitActive]
      );
    }

    const lockedOutTeams: string[] = [];
    const gateRow = (await client.query(`SELECT * FROM r5_gates WHERE gate_number = $1 FOR UPDATE`, [params.gateNumber])).rows[0];
    const checkpointsEnabled = roundCfg.checkpoint_lockouts_enabled !== undefined ? Boolean(roundCfg.checkpoint_lockouts_enabled) : true;

    // Check Gate 2 & Gate 4 checkpoint lockouts if enabled
    if (checkpointsEnabled && gateRow.survivors_after_gate && params.gateNumber < 5) {
      const solvedGateRes = await client.query(
        `SELECT COUNT(*)::int AS cnt FROM r5_team_progress WHERE gate_number = $1 AND status = 'SOLVED'`,
        [params.gateNumber]
      );
      if (solvedGateRes.rows[0].cnt >= gateRow.survivors_after_gate) {
        const stragglers = await client.query(
          `UPDATE r5_team_progress
              SET status = 'ELIMINATED_LOCKOUT'
            WHERE gate_number >= $1
              AND status IN ('LOCKED','UNLOCKED')
              AND team_id IN (
                SELECT team_id FROM r5_team_progress WHERE gate_number = $1 AND status IN ('LOCKED','UNLOCKED')
              )
            RETURNING team_id`,
          [params.gateNumber]
        );
        if (stragglers.rows.length > 0) {
          const stragglerIds: string[] = Array.from(new Set(stragglers.rows.map((s: any) => String(s.team_id))));
          lockedOutTeams.push(...stragglerIds);
          await client.query(
            `UPDATE teams SET status = 'ELIMINATED_MULTIVERSE', eliminated_in_round = 5, updated_at = NOW() WHERE id = ANY($1::uuid[]) AND status = 'FINALIST'`,
            [stragglerIds]
          );
        }
      }
    }

    // Unlock next gate
    if (params.gateNumber < 5) {
      await client.query(
        `UPDATE r5_team_progress
            SET status = 'UNLOCKED', unlocked_at = NOW(), collected_clues_json = $3
          WHERE team_id = $1 AND gate_number = $2 AND status = 'LOCKED'`,
        [params.teamId, params.gateNumber + 1, JSON.stringify(clues)]
      );
    }

    // Atomic Gate 5 Champion & Final Imposter Reveal Check
    let isChampion = false;
    let imposterReveal: Record<string, any> | null = null;
    if (params.gateNumber === 5 && questionRole === 'CORE') {
      const stateLock = await client.query(`SELECT global_status, projector_payload_json FROM event_state WHERE id = 1 FOR UPDATE`);
      if (stateLock.rows[0].global_status !== 'COMPLETED') {
        isChampion = true;
        const champTeamRow = (await client.query(`SELECT team_code, team_name FROM teams WHERE id = $1`, [params.teamId])).rows[0];
        const bibleRes = overhaul
          ? await client.query(`SELECT characters_json, stage1_ending_reveal FROM r5_narrative_versions ORDER BY version_number DESC LIMIT 1`)
          : { rows: [] as any[] };
        const bibleRow = bibleRes.rows[0];
        const rawAnswerVal = Array.isArray(question.correct_answer_json)
          ? String(question.correct_answer_json[0] ?? '')
          : String(question.correct_answer_json ?? '');
        const matchedChar = Array.isArray(bibleRow?.characters_json)
          ? bibleRow.characters_json.find(
              (c: any) =>
                String(c?.id ?? '').toLowerCase() === rawAnswerVal.toLowerCase() ||
                String(c?.name ?? '').toLowerCase() === rawAnswerVal.toLowerCase()
            )
          : null;
        const imposterName = String(matchedChar?.name ?? (rawAnswerVal || 'The Vault Mastermind'));
        const unlockedAtMs = Date.now();
        imposterReveal = {
          revealId: crypto.randomUUID(),
          unlockedAtMs,
          answerIdentifier: rawAnswerVal.toUpperCase() === 'CANON EVENT' ? 'canon_event' : matchedChar?.id ?? rawAnswerVal,
          championTeamCode: champTeamRow?.team_code ?? 'CHAMPION',
          championTeamName: champTeamRow?.team_name ?? 'Vault Survivor',
          imposterId: matchedChar?.id ?? rawAnswerVal,
          imposterName: rawAnswerVal.toUpperCase() === 'CANON EVENT' ? 'CANON EVENT' : imposterName,
          doctorVName: 'DOCTOR V (V-01 / D.V.)',
          recordingMediaKey: 'vault-docv-01',
          revealHeadline: 'DOOMSDAY AVERTED — THE EVENT WAS UNDERSTOOD',
          revealSummary: String(
            bibleRow?.stage1_ending_reveal ??
              `${imposterName} verified. All timelines stabilized across Instance Alpha and Instance Beta.`
          ),
        };

        await client.query(`UPDATE teams SET status = 'CHAMPION', updated_at = NOW() WHERE id = $1`, [params.teamId]);
        await client.query(
          `UPDATE event_state
              SET global_status = 'COMPLETED',
                  projector_scene = 'CHAMPION_REVEAL',
                  projector_payload_json = COALESCE(projector_payload_json, '{}'::jsonb) || jsonb_build_object('r5ImposterReveal', $1::jsonb),
                  version = version + 1,
                  updated_at = NOW()
            WHERE id = 1`,
          [JSON.stringify(imposterReveal)]
        );
        await client.query(`UPDATE rounds SET status = 'FINALIZED', results_published = TRUE, updated_at = NOW() WHERE id = 5`);
        await writeAuditLog({
          actorUserId: params.userId,
          actorRole: 'TEAM',
          actionType: 'DOOMSDAY_VAULT_CHAMPION_CROWNED',
          targetEntity: 'TEAM',
          targetId: params.teamId,
          details: { imposterName, revealId: imposterReveal.revealId },
        }, client);
      } else {
        imposterReveal = stateLock.rows[0]?.projector_payload_json?.r5ImposterReveal ?? null;
      }
    }

    const solvedOut = {
      correct: true,
      gateSolved: true,
      lockedOutTeams,
      isChampion,
      imposterReveal,
      clues,
      gambitPenaltyPts: 0,
      eclipseBonusPts,
      gambitSurgePts,
      optionalBonusPts,
      fragmentSynergyPts,
      collectedFragments: nextCollectedFrags,
      unlockedClueText: unlockedGate2Clue,
      stage1EndingUnlocked: params.gateNumber === 5,
      pairwiseAccuracy,
      shieldBlockedCooldown: false,
    };
    if (overhaul && params.idempotencyKey) {
      await saveRound5IdempotentReplay(client, params.teamId, `sub:${params.gateNumber}:${params.questionId}:${params.idempotencyKey}`, 200, solvedOut);
    }
    return solvedOut;
  });

  if ((outcome as any)._replayed) {
    const { _replayed: _ignored, ...cleanReplay } = outcome as any;
    return cleanReplay;
  }

  if (outcome.gambitPenaltyPts < 0) {
    await appendScoreEntry({
      teamId: params.teamId,
      roundId: 5,
      category: `R5_GAMBIT_BACKFIRE_G${params.gateNumber}`,
      pointsDelta: outcome.gambitPenaltyPts,
      scoreSource: 'AUTO_CALC',
      actorUserId: params.userId,
    });
  }

  if (outcome.optionalBonusPts > 0) {
    await appendScoreEntry({
      teamId: params.teamId,
      roundId: 5,
      category: `R5_OPTIONAL_DISCOVERY_G${params.gateNumber}`,
      pointsDelta: outcome.optionalBonusPts,
      scoreSource: 'AUTO_CALC',
      actorUserId: params.userId,
    });
  }

  if (outcome.gateSolved) {
    await grantCatchupEnergy(params.teamId, params.gateNumber);
    await appendScoreEntry({
      teamId: params.teamId,
      roundId: 5,
      category: `R5_GATE_${params.gateNumber}_SOLVED`,
      pointsDelta: 20 + outcome.eclipseBonusPts + outcome.gambitSurgePts + (outcome.fragmentSynergyPts ?? 0),
      scoreSource: 'AUTO_CALC',
      actorUserId: params.userId,
    });
    if (outcome.isChampion || outcome.lockedOutTeams.length > 0) {
      invalidateSnapshotCache();
      const snapshot = await getPublicEventSnapshot();
      sseHub.broadcastPublicState({ type: 'R5_PROGRESS_UPDATE', gateNumber: params.gateNumber, snapshot });
    } else {
      scheduleR5ProgressBroadcast(params.gateNumber);
    }
  }

  return outcome;
}

let r5BroadcastTimer: NodeJS.Timeout | null = null;
let r5PendingGateNumber = 1;

function scheduleR5ProgressBroadcast(gateNumber: number) {
  r5PendingGateNumber = gateNumber;
  if (r5BroadcastTimer) return;
  r5BroadcastTimer = setTimeout(async () => {
    r5BroadcastTimer = null;
    try {
      invalidateSnapshotCache();
      const snapshot = await getPublicEventSnapshot();
      sseHub.broadcastPublicState({ type: 'R5_PROGRESS_UPDATE', gateNumber: r5PendingGateNumber, snapshot });
    } catch {
      // ignore transient timer errors
    }
  }, 40);
  r5BroadcastTimer.unref();
}

async function grantCatchupEnergy(solverTeamId: string, gateNumber: number) {
  await withTransaction(async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(555002)`);
    await client.query(
      `INSERT INTO r5_tactical_state (team_id)
       SELECT DISTINCT p.team_id FROM r5_team_progress p
        WHERE NOT EXISTS (SELECT 1 FROM r5_tactical_state ts WHERE ts.team_id = p.team_id)
       ON CONFLICT (team_id) DO NOTHING`
    );
    await client.query(
      `UPDATE r5_tactical_state
          SET energy = LEAST(200, energy + 15), updated_at = NOW()
        WHERE energy < 200
          AND team_id <> $1
          AND team_id IN (
            SELECT team_id FROM r5_team_progress WHERE gate_number = $2 AND status IN ('LOCKED', 'UNLOCKED')
          )`,
      [solverTeamId, gateNumber]
    );
  });
}

export async function activateDoomDecree(decreeId: string, actorUserId: string) {
  await ensureRound5TacticalSchema();
  const res = await withTransaction(async (client) => {
    await client.query(`UPDATE r5_doom_decrees SET is_currently_active = FALSE`);
    const upd = await client.query(
      `UPDATE r5_doom_decrees
          SET is_currently_active = TRUE,
              activated_at = NOW(),
              expires_at = NOW() + (duration_seconds || ' seconds')::interval
        WHERE id = $1
        RETURNING *`,
      [decreeId]
    );
    if (upd.rows.length === 0) throw Object.assign(new Error('Doom Decree not found.'), { statusCode: 404, code: 'NOT_FOUND' });
    await writeAuditLog({
      actorUserId,
      actorRole: 'ADMIN',
      actionType: 'R5_DOOM_DECREE_ACTIVATED',
      targetEntity: 'R5_DOOM_DECREE',
      targetId: decreeId,
      details: { effectCode: upd.rows[0].effect_code },
    }, client);
    return upd.rows[0];
  });

  invalidateSnapshotCache();
  sseHub.broadcastPublicState({ type: 'DOOM_DECREE_ACTIVATED', activeDoomDecree: res });
  return res;
}
