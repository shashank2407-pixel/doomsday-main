import { pool, withTransaction } from '../../db/pool';
import { writeAuditLog } from './auditService';
import { sseHub } from './sseHubService';
import { onSnapshotInvalidate } from './stateMachineService';

export async function appendScoreEntry(params: {
  teamId: string;
  roundId: number;
  category: string;
  pointsDelta: number;
  scoreSource: 'AUTO_CALC' | 'AI_ASSISTED' | 'HUMAN_JUDGE' | 'SUPER_ADMIN_OVERRIDE';
  actorUserId: string | null;
  reason?: string;
  supersedesEntryId?: string;
}) {
  if (params.scoreSource === 'SUPER_ADMIN_OVERRIDE' && (!params.reason || params.reason.trim().length < 5)) {
    throw Object.assign(new Error('Mandatory reason (min 5 chars) required for SUPER_ADMIN_OVERRIDE.'), {
      statusCode: 400,
      code: 'REASON_REQUIRED',
    });
  }

  return withTransaction(async (client) => {
    const res = await client.query(
      `INSERT INTO score_entries
        (team_id, round_id, category, points_delta, score_source, actor_user_id, reason, supersedes_entry_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING *`,
      [
        params.teamId,
        params.roundId,
        params.category,
        params.pointsDelta,
        params.scoreSource,
        params.actorUserId,
        params.reason ?? null,
        params.supersedesEntryId ?? null,
      ]
    );

    // Recompute round_participation total for this team & round
    const sumRes = await client.query(
      `SELECT COALESCE(SUM(points_delta), 0)::numeric(8,2) AS total
         FROM score_entries
        WHERE round_id = $1 AND team_id = $2
          AND id NOT IN (SELECT supersedes_entry_id FROM score_entries WHERE supersedes_entry_id IS NOT NULL)`,
      [params.roundId, params.teamId]
    );

    await client.query(
      `INSERT INTO round_participation (round_id, team_id, computed_total_score)
       VALUES ($1, $2, $3)
       ON CONFLICT (round_id, team_id)
       DO UPDATE SET computed_total_score = EXCLUDED.computed_total_score`,
      [params.roundId, params.teamId, sumRes.rows[0].total]
    );

    await writeAuditLog({
      actorUserId: params.actorUserId,
      actorRole: params.scoreSource === 'SUPER_ADMIN_OVERRIDE' ? 'SUPER_ADMIN' : 'SYSTEM',
      actionType: 'SCORE_ENTRY_APPENDED',
      targetEntity: 'TEAM',
      targetId: params.teamId,
      reason: params.reason,
      details: {
        roundId: params.roundId,
        category: params.category,
        pointsDelta: params.pointsDelta,
        scoreSource: params.scoreSource,
        newTotal: sumRes.rows[0].total,
      },
    }, client);

    return { entry: res.rows[0], newRoundTotal: Number(sumRes.rows[0].total) };
  });
}

const leaderboardCache = new Map<string, { data: { published: boolean; standings: any[] }; expiresAtMs: number }>();
const leaderboardInFlight = new Map<string, Promise<{ published: boolean; standings: any[] }>>();
let leaderboardCacheGen = 0;

onSnapshotInvalidate(() => {
  leaderboardCacheGen += 1;
  leaderboardCache.clear();
  leaderboardInFlight.clear();
});

export async function getRoundLeaderboard(roundId: number, includeUnpublished = false) {
  const key = `${roundId}:${includeUnpublished ? 1 : 0}`;
  const now = Date.now();
  const hit = leaderboardCache.get(key);
  if (hit && now < hit.expiresAtMs) return hit.data;

  const pending = leaderboardInFlight.get(key);
  if (pending) return pending;

  const gen = leaderboardCacheGen;
  const loader = (async () => {
    const roundRes = await pool.query('SELECT results_published FROM rounds WHERE id = $1', [roundId]);
    if (!includeUnpublished && !roundRes.rows[0]?.results_published) {
      return { published: false, standings: [] };
    }

    const { rows } = await pool.query(
      `SELECT t.id AS team_id, t.team_code, t.team_name, t.status AS team_status,
              rp.eligibility_status, rp.computed_total_score, rp.tie_break_metric_1,
              rp.tie_break_metric_2, rp.final_rank
         FROM teams t
         JOIN round_participation rp ON rp.team_id = t.id AND rp.round_id = $1
        WHERE t.status <> 'DISQUALIFIED'
        ORDER BY rp.computed_total_score DESC,
                 rp.tie_break_metric_1 DESC,
                 rp.tie_break_metric_2 DESC,
                 t.team_code ASC`,
      [roundId]
    );

    const out = { published: Boolean(roundRes.rows[0]?.results_published), standings: rows };
    if (leaderboardCacheGen === gen) {
      leaderboardCache.set(key, { data: out, expiresAtMs: Date.now() + 1500 });
    }
    return out;
  })().finally(() => {
    if (leaderboardInFlight.get(key) === loader) leaderboardInFlight.delete(key);
  });

  leaderboardInFlight.set(key, loader);
  return loader;
}

export async function notifyLeaderboardUpdate(roundId: number) {
  const board = await getRoundLeaderboard(roundId, false);
  if (board.published) {
    sseHub.broadcastPublicState({ type: 'LEADERBOARD_UPDATED', roundId, standings: board.standings });
  }
}
