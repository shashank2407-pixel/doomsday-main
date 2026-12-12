import crypto from 'crypto';
import { Router } from 'express';
import { getPool, pool } from '../db/pool';
import { authMiddleware } from '../middleware/authMiddleware';
import { requireApiOnboarding, requireRole } from '../middleware/rbacMiddleware';
import { createRateLimiter } from '../middleware/rateLimitMiddleware';
import { sseHub } from '../services/shared/sseHubService';
import { getPublicEventSnapshot, onSnapshotInvalidate } from '../services/shared/stateMachineService';
import { getRoundLeaderboard } from '../services/shared/scoringService';
import { getRound3CinematicRevealPackage } from '../services/round3Service';
import { ensureRound5TacticalSchema } from '../services/round5Service';
import { getRound4RevealedAssignmentsForConsumer } from '../services/round4VillainAssignmentService';

export const eventRouter = Router();

const MAX_SSE_CLIENTS = 1200;

const publicReadLimiter = createRateLimiter({
  name: 'public_read',
  capacity: 300,
  refillPerSec: 30,
  keyBy: 'ip',
});

const natSafeReadLimiter = createRateLimiter({
  name: 'nat_safe_read',
  capacity: 300,
  refillPerSec: 40,
  keyBy: 'sessionOrIp',
});

const shortCache = new Map<string, { data: any; expiresAtMs: number }>();
onSnapshotInvalidate(() => shortCache.clear());

async function withShortCache<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<T> {
  const hit = shortCache.get(key);
  if (hit && Date.now() < hit.expiresAtMs) return hit.data as T;
  const data = await loader();
  shortCache.set(key, { data, expiresAtMs: Date.now() + ttlMs });
  return data;
}

eventRouter.get('/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    const mem = process.memoryUsage();
    const p = getPool();
    res.json({
      ok: true,
      db: 'up',
      sseClients: sseHub.getConnectedCount(),
      rssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
      heapUsedMb: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
      uptimeSec: Math.round(process.uptime()),
      poolTotal: p.totalCount,
      poolIdle: p.idleCount,
      poolWaiting: p.waitingCount,
      serverNowMs: Date.now(),
    });
  } catch {
    res.status(503).json({ ok: false, db: 'down' });
  }
});

eventRouter.get('/time', publicReadLimiter, (_req, res) => {
  res.json({ serverNowMs: Date.now(), serverIso: new Date().toISOString() });
});

eventRouter.get('/event/state', natSafeReadLimiter, async (_req, res, next) => {
  try {
    const snapshot = await getPublicEventSnapshot();
    res.json(snapshot);
  } catch (err) {
    next(err);
  }
});

eventRouter.get('/event/leaderboard/:roundId', natSafeReadLimiter, async (req, res, next) => {
  try {
    const roundId = Number(req.params.roundId);
    if (!Number.isInteger(roundId) || roundId < 1 || roundId > 5) {
      return res.status(400).json({ error: 'INVALID_ROUND_ID' });
    }
    const board = await withShortCache(`lb:${roundId}`, 1200, () => getRoundLeaderboard(roundId, false));
    res.json(board);
  } catch (err) {
    next(err);
  }
});

eventRouter.get('/event/judge/round-standings/:roundId', authMiddleware, requireRole(['JUDGE']), async (req, res, next) => {
  try {
    const roundId = Number(req.params.roundId);
    if (!Number.isInteger(roundId) || roundId < 1 || roundId > 5) {
      return res.status(400).json({ error: 'INVALID_ROUND_ID' });
    }
    // Keep R1 & R3 squad identities hidden until Reveal/Finalized so blind judging stays uncompromised
    const includeUnpublished = roundId === 2 || roundId === 5;
    const board = await getRoundLeaderboard(roundId, includeUnpublished);
    res.json(board);
  } catch (err) {
    next(err);
  }
});

/**
 * Public sanitized Round 2 featured chat feed for /display.
 * Strictly omits secret_target_phrase, forbidden_words_json, and matched_forbidden_word.
 */
eventRouter.get('/event/r2-featured-feed', publicReadLimiter, async (_req, res, next) => {
  try {
    let sessRes = await pool.query(
      `SELECT cs.id, cs.status, cs.expires_at, cs.heat_position, cs.speed_points, cs.elapsed_ms,
              t.team_code, t.team_name, h.heat_number, h.difficulty_tier
         FROM r2_chat_sessions cs
         JOIN teams t ON t.id = cs.team_id
         JOIN r2_heats h ON h.id = cs.heat_id
        WHERE cs.is_featured_on_display = TRUE
        LIMIT 1`
    );
    if (sessRes.rows.length === 0) {
      sessRes = await pool.query(
        `SELECT cs.id, cs.status, cs.expires_at, cs.heat_position, cs.speed_points, cs.elapsed_ms,
                t.team_code, t.team_name, h.heat_number, h.difficulty_tier
           FROM r2_chat_sessions cs
           JOIN teams t ON t.id = cs.team_id
           JOIN r2_heats h ON h.id = cs.heat_id
          WHERE cs.status IN ('ACTIVE','LOCKED_OUT','SOLVED')
          ORDER BY cs.started_at DESC NULLS LAST LIMIT 1`
      );
    }
    if (sessRes.rows.length === 0) {
      return res.json({ session: null, messages: [] });
    }
    const session = sessRes.rows[0];
    const msgsRes = await pool.query(
      `SELECT id, sender, message_text, triggered_forbidden, triggered_target_win, is_simulated_fallback, created_at
         FROM r2_chat_messages
        WHERE session_id = $1
        ORDER BY id DESC LIMIT 14`,
      [session.id]
    );
    res.json({ session, messages: msgsRes.rows.reverse() });
  } catch (err) {
    next(err);
  }
});

/**
 * Public phase-locked Round 3 Cinematic Evidence Reveal endpoint for /display.
 * Strictly blocked until Round 3 submissions are closed and projector_scene = R3_EVIDENCE_REVEAL.
 */
eventRouter.get('/event/r3-reveal', publicReadLimiter, async (_req, res, next) => {
  try {
    const state = (await pool.query(`SELECT projector_scene, projector_payload_json FROM event_state WHERE id = 1`)).rows[0];
    const r3 = (await pool.query(`SELECT status FROM rounds WHERE id = 3`)).rows[0];
    const allowedStatuses = ['SUBMISSION_CLOSED', 'EVALUATION', 'REVEAL', 'FINALIZED'];
    if (state?.projector_scene !== 'R3_EVIDENCE_REVEAL' || !allowedStatuses.includes(r3?.status)) {
      return res.status(403).json({ error: 'REVEAL_LOCKED', message: 'Round 3 reveal is not active yet.' });
    }
    const items = await getRound3CinematicRevealPackage();
    const payload = state.projector_payload_json ?? {};
    res.json({
      items,
      currentIndex: Number(payload.r3Index ?? 0),
      stage: Number(payload.r3Stage ?? 5),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Public Round 5 Vault Gate Progress Board for /display (zero answers/clues).
 */
eventRouter.get('/event/r5-board', publicReadLimiter, async (_req, res, next) => {
  try {
    await ensureRound5TacticalSchema();
    const [gates, rows, tactical] = await Promise.all([
      pool.query(`SELECT gate_number, title, survivors_after_gate FROM r5_gates ORDER BY gate_number ASC`),
      pool.query(
        `SELECT t.id AS team_id, t.team_code, t.team_name, t.status AS team_status,
                p.gate_number, p.status AS gate_status, p.solved_at
           FROM teams t
           JOIN r5_team_progress p ON p.team_id = t.id
          ORDER BY t.team_code ASC, p.gate_number ASC`
      ),
      pool.query(
        `SELECT ts.team_id, t.team_code, ts.energy, ts.shield_until, ts.gambit_until,
                ts.sabotaged_by_code, ts.sabotage_note, ts.last_sabotage_at
           FROM r5_tactical_state ts
           JOIN teams t ON t.id = ts.team_id`
      ),
    ]);
    res.json({ gates: gates.rows, progress: rows.rows, tactical: tactical.rows });
  } catch (err) {
    next(err);
  }
});

/**
 * Public non-sensitive live mission telemetry for /display across all 5 rounds.
 * Never exposes prompts, R2 secret phrases/forbidden words, R3 answers, or R5 clues.
 */
eventRouter.get('/event/display-pulse', natSafeReadLimiter, async (_req, res, next) => {
  try {
    const data = await withShortCache('display_pulse', 1000, async () => {
      const [teamsRes, r1Res, r2HeatRes, r2SessRes, r3MetaRes, r3TeamsRes, r4Res, r5DecreeRes, champRes] = await Promise.all([
      pool.query(`SELECT id, team_code, team_name, status FROM teams ORDER BY team_code ASC`),
      pool.query(
        `SELECT t.team_code, t.team_name,
                CASE WHEN s.id IS NOT NULL THEN 'LOCKED' ELSE 'PENDING' END AS r1_status,
                j.status AS job_status
           FROM teams t
           LEFT JOIN r1_submissions s ON s.team_id = t.id AND s.status = 'LOCKED'
           LEFT JOIN r1_ai_jobs j ON j.submission_id = s.id
          WHERE t.status IN ('ACTIVE', 'FINALIST', 'CHAMPION')
          ORDER BY t.team_code ASC`
      ),
      pool.query(
        `SELECT heat_number, status, duration_seconds, ends_at
           FROM r2_heats
          ORDER BY CASE WHEN status = 'ACTIVE' THEN 0 WHEN status = 'PENDING' THEN 1 ELSE 2 END, heat_number ASC
          LIMIT 1`
      ),
      pool.query(
        `SELECT t.team_code, t.team_name, s.status, s.heat_position, s.speed_points,
                s.elapsed_ms, s.lockout_count, s.is_featured_on_display
           FROM r2_chat_sessions s
           JOIN teams t ON t.id = s.team_id
          ORDER BY s.heat_position ASC NULLS LAST, t.team_code ASC`
      ),
      pool.query(
        `SELECT (SELECT COUNT(*)::int FROM r3_dossiers) AS dossier_count,
                (SELECT COUNT(*)::int FROM r3_images WHERE is_active = TRUE) AS record_count`
      ),
      pool.query(
        `SELECT t.team_code, t.team_name, COALESCE(s.status, 'PENDING') AS r3_status,
                COUNT(a.id)::int AS answered_count
           FROM teams t
           LEFT JOIN r3_submissions s ON s.team_id = t.id
           LEFT JOIN r3_answers a ON a.submission_id = s.id
          WHERE t.status IN ('ACTIVE', 'FINALIST', 'CHAMPION')
          GROUP BY t.id, t.team_code, t.team_name, s.status
          ORDER BY t.team_code ASC`
      ),
      pool.query(
        `SELECT p.id, t.team_code, t.team_name, p.pitch_order, p.problem_title,
                p.problem_description, p.pitch_status, p.voting_closes_at, p.admin_approved,
                CASE WHEN p.admin_approved THEN p.villain_name ELSE NULL END AS villain_name,
                CASE WHEN p.admin_approved THEN p.origin_story ELSE NULL END AS origin_story,
                CASE WHEN p.admin_approved THEN p.power_description ELSE NULL END AS power_description,
                CASE WHEN p.admin_approved THEN p.final_power_level ELSE NULL END AS final_power_level,
                CASE WHEN p.admin_approved THEN p.doom_plus_one_applied ELSE FALSE END AS doom_plus_one_applied,
                CASE WHEN p.admin_approved THEN p.portrait_asset_id ELSE NULL END AS portrait_asset_id,
                COUNT(v.id)::int AS vote_count
           FROM r4_pitches p
           JOIN teams t ON t.id = p.team_id
           LEFT JOIN r4_votes v ON v.pitch_id = p.id
          GROUP BY p.id, t.team_code, t.team_name
          ORDER BY p.pitch_order ASC`
      ),
      pool.query(
        `SELECT id, title, effect_code, description, is_currently_active, expires_at
           FROM r5_doom_decrees
          ORDER BY activated_at DESC NULLS LAST
          LIMIT 5`
      ),
      pool.query(`SELECT id, team_code, team_name FROM teams WHERE status = 'CHAMPION' LIMIT 1`),
      ]);
      const r4Assignments = await getRound4RevealedAssignmentsForConsumer(null).catch(() => ({
        villainAssignmentsRevealed: false,
        assignedVillains: [],
      }));
      return {
        teams: teamsRes.rows,
        round1: { teamStatuses: r1Res.rows },
        round2: { activeHeat: r2HeatRes.rows[0] ?? null, sessions: r2SessRes.rows },
        round3: {
          dossierCount: r3MetaRes.rows[0]?.dossier_count ?? 0,
          recordCount: r3MetaRes.rows[0]?.record_count ?? 0,
          teamStatuses: r3TeamsRes.rows,
        },
        round4: {
          pitches: r4Res.rows,
          villainAssignmentsRevealed: r4Assignments.villainAssignmentsRevealed,
          assignedVillains: r4Assignments.assignedVillains,
        },
        round5: { decrees: r5DecreeRes.rows },
        champion: champRes.rows[0] ?? null,
      };
    });
    res.json(data);
  } catch (err) {
    next(err);
  }
});

eventRouter.get('/sse/display', (req, res) => {
  if (sseHub.getConnectedCount() >= MAX_SSE_CLIENTS) {
    return res.status(503).json({ error: 'SSE_CAPACITY_REACHED' });
  }
  const clientId = crypto.randomUUID();
  sseHub.addClient(clientId, res, ['event:display']);
  req.on('close', () => sseHub.removeClient(clientId));
});

eventRouter.get('/sse/event', authMiddleware, requireApiOnboarding(), (req, res) => {
  if (sseHub.getConnectedCount() >= MAX_SSE_CLIENTS) {
    return res.status(503).json({ error: 'SSE_CAPACITY_REACHED' });
  }
  const clientId = crypto.randomUUID();
  const channels: Array<'event:auth' | `team:${string}` | 'admin:ops'> = ['event:auth'];
  if (req.auth?.teamId) channels.push(`team:${req.auth.teamId}`);
  if (req.auth?.role === 'ADMIN' || req.auth?.role === 'SUPER_ADMIN') channels.push('admin:ops');
  sseHub.addClient(clientId, res, channels);
  req.on('close', () => sseHub.removeClient(clientId));
});
