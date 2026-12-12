import { withTransaction } from '../../db/pool';
import { writeAuditLog } from './auditService';
import { sseHub } from './sseHubService';
import { compareStandingsRows } from './scoringService';
import { getPublicEventSnapshot, invalidateSnapshotCache } from './stateMachineService';
import { clearSessionCache } from '../../middleware/authMiddleware';

export async function finalizeRoundKnockout(params: {
  roundId: number;
  actorUserId: string;
  actorRole: 'ADMIN' | 'SUPER_ADMIN';
}) {
  if (params.roundId === 1) {
    const { aggregateRound1Scores } = await import('../round1Service');
    await aggregateRound1Scores(params.actorUserId);
  } else if (params.roundId === 3) {
    const { recomputeRound3Totals } = await import('../round3Service');
    await recomputeRound3Totals(params.actorUserId);
  }

  const result = await withTransaction(async (client) => {
    const roundRes = await client.query('SELECT * FROM rounds WHERE id = $1 FOR UPDATE', [params.roundId]);
    const round = roundRes.rows[0];
    if (!round) {
      throw Object.assign(new Error('Round not found.'), { statusCode: 404, code: 'NOT_FOUND' });
    }
    if (round.status === 'FINALIZED') {
      throw Object.assign(new Error(`Round ${params.roundId} is already finalized.`), { statusCode: 409, code: 'ALREADY_FINALIZED' });
    }

    // Reconcile any un-synced score_entries sums into round_participation before ranking
    await client.query(
      `INSERT INTO round_participation (round_id, team_id, computed_total_score)
       SELECT $1, se.team_id, COALESCE(SUM(se.points_delta), 0)::numeric(8,2)
         FROM score_entries se
         JOIN teams t ON t.id = se.team_id
        WHERE se.round_id = $1
          AND t.status IN ('ACTIVE', 'FINALIST')
          AND se.id NOT IN (SELECT supersedes_entry_id FROM score_entries WHERE supersedes_entry_id IS NOT NULL)
        GROUP BY se.team_id
       ON CONFLICT (round_id, team_id)
       DO UPDATE SET computed_total_score = EXCLUDED.computed_total_score`,
      [params.roundId]
    );

    const standingsRes = await client.query(
      `SELECT t.id AS team_id,
              COALESCE(rp.computed_total_score, 0)::float8 AS computed_total_score,
              COALESCE(rp.tie_break_metric_1, 0)::float8 AS tie_break_metric_1,
              COALESCE(rp.tie_break_metric_2, 0)::float8 AS tie_break_metric_2,
              t.team_code,
              t.team_name,
              t.status AS team_status
         FROM teams t
         LEFT JOIN round_participation rp ON rp.team_id = t.id AND rp.round_id = $1
        WHERE t.status IN ('ACTIVE', 'FINALIST')
        ORDER BY COALESCE(rp.computed_total_score, 0) DESC,
                 COALESCE(rp.tie_break_metric_1, 0) DESC,
                 COALESCE(rp.tie_break_metric_2, 0) DESC,
                 t.team_code ASC`,
      [params.roundId]
    );

    const standings = [...standingsRes.rows].sort(compareStandingsRows);
    const survivorCount = Math.min(Number(round.advancement_count ?? 0), standings.length);
    const advancing: Array<{ teamId: string; teamCode: string; teamName: string; rank: number; score: number }> = [];
    const eliminated: Array<{ teamId: string; teamCode: string; teamName: string; rank: number; score: number }> = [];

    for (let idx = 0; idx < standings.length; idx++) {
      const row = standings[idx];
      const rank = idx + 1;
      const isAdvancing = idx < survivorCount;
      const numericScore = Number(row.computed_total_score ?? 0);

      await client.query(
        `INSERT INTO round_participation
          (round_id, team_id, computed_total_score, tie_break_metric_1, tie_break_metric_2, final_rank, eligibility_status)
         VALUES ($3, $4, $5, $6, $7, $1, $2)
         ON CONFLICT (round_id, team_id)
         DO UPDATE SET final_rank = EXCLUDED.final_rank,
                       eligibility_status = EXCLUDED.eligibility_status,
                       computed_total_score = COALESCE(round_participation.computed_total_score, EXCLUDED.computed_total_score)`,
        [
          rank,
          isAdvancing ? 'ADVANCING' : 'ELIMINATED',
          params.roundId,
          row.team_id,
          numericScore,
          Number(row.tie_break_metric_1 ?? 0),
          Number(row.tie_break_metric_2 ?? 0),
        ]
      );

      if (!isAdvancing) {
        await client.query(
          `UPDATE teams
              SET status = 'ELIMINATED_MULTIVERSE',
                  eliminated_in_round = $1,
                  updated_at = NOW()
            WHERE id = $2`,
          [params.roundId, row.team_id]
        );
        eliminated.push({
          teamId: row.team_id,
          teamCode: row.team_code,
          teamName: row.team_name,
          rank,
          score: numericScore,
        });
      } else {
        if (params.roundId === 4) {
          await client.query(`UPDATE teams SET status = 'FINALIST', updated_at = NOW() WHERE id = $1`, [row.team_id]);
        }
        advancing.push({
          teamId: row.team_id,
          teamCode: row.team_code,
          teamName: row.team_name,
          rank,
          score: numericScore,
        });
      }
    }

    await client.query(
      `UPDATE rounds SET status = 'FINALIZED', results_published = TRUE, version = version + 1, updated_at = NOW() WHERE id = $1`,
      [params.roundId]
    );

    await client.query(
      `UPDATE event_state
          SET global_status = $1,
              projector_scene = 'ELIMINATION_CEREMONY',
              projector_payload_json = $2,
              version = version + 1,
              updated_at = NOW()
        WHERE id = 1`,
      [
        params.roundId === 5 ? 'COMPLETED' : 'ELIMINATION',
        JSON.stringify({ roundId: params.roundId, advancing, eliminated }),
      ]
    );

    await writeAuditLog({
      actorUserId: params.actorUserId,
      actorRole: params.actorRole,
      actionType: 'ROUND_KNOCKOUT_FINALIZED',
      targetEntity: 'ROUND',
      targetId: String(params.roundId),
      details: {
        survivorCount,
        advancingCodes: advancing.map((a) => a.teamCode),
        eliminatedCodes: eliminated.map((e) => e.teamCode),
      },
    }, client);

    return { roundId: params.roundId, advancing, eliminated };
  });

  invalidateSnapshotCache();
  clearSessionCache();
  const snapshot = await getPublicEventSnapshot();
  sseHub.broadcastPublicState(snapshot);
  return result;
}

export async function restoreTeamComeback(params: {
  teamId: string;
  targetRoundId: number;
  actorUserId: string;
  reason: string;
}) {
  if (!params.reason || params.reason.trim().length < 5) {
    throw Object.assign(new Error('Mandatory reason (min 5 chars) required to restore team.'), { statusCode: 400, code: 'REASON_REQUIRED' });
  }
  const restored = await withTransaction(async (client) => {
    const nextTeamStatus = params.targetRoundId === 5 ? 'FINALIST' : 'ACTIVE';
    const res = await client.query(
      `UPDATE teams SET status = $1, eliminated_in_round = NULL, updated_at = NOW() WHERE id = $2 RETURNING team_code, team_name`,
      [nextTeamStatus, params.teamId]
    );
    if (res.rows.length === 0) {
      throw Object.assign(new Error('Team not found.'), { statusCode: 404, code: 'NOT_FOUND' });
    }
    await client.query(
      `INSERT INTO round_participation (round_id, team_id, eligibility_status)
       VALUES ($1, $2, 'RESTORED_COMEBACK')
       ON CONFLICT (round_id, team_id)
       DO UPDATE SET eligibility_status = 'RESTORED_COMEBACK'`,
      [params.targetRoundId, params.teamId]
    );
    await writeAuditLog({
      actorUserId: params.actorUserId,
      actorRole: 'SUPER_ADMIN',
      actionType: 'MULTIVERSE_COMEBACK_RESTORED',
      targetEntity: 'TEAM',
      targetId: params.teamId,
      reason: params.reason,
      details: { targetRoundId: params.targetRoundId, teamCode: res.rows[0].team_code },
    }, client);
    return res.rows[0];
  });
  invalidateSnapshotCache();
  clearSessionCache();
  const snapshot = await getPublicEventSnapshot();
  sseHub.broadcastPublicState(snapshot);
  return restored;
}
