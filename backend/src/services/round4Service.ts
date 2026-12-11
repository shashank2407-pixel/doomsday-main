import { z } from 'zod';
import { pool, withTransaction } from '../db/pool';
import { generateVillainForgeJson } from './ai/aiRouter';
import { appendScoreEntry } from './shared/scoringService';
import { sseHub } from './shared/sseHubService';
import { writeAuditLog } from './shared/auditService';
import { assertRoundActiveAndUnpaused } from './shared/stateMachineService';

export const villainForgeSchema = z.object({
  villain_name: z.string().min(2).max(90),
  origin_story: z.string().min(20).max(500),
  portrait_prompt: z.string().min(10).max(300),
  power_description: z.string().min(10).max(250),
  college_problem_summary: z.string().min(10).max(200),
  rubric_scores: z.object({
    relatability: z.number().min(0).max(25),
    student_impact: z.number().min(0).max(25),
    urgency: z.number().min(0).max(25),
    villain_potential: z.number().min(0).max(25),
  }),
});

export async function submitRound4Pitch(params: {
  teamId: string;
  problemTitle: string;
  problemDescription: string;
}) {
  return withTransaction(async (client) => {
    await assertRoundActiveAndUnpaused(client, 4);
    const existingPitch = await client.query<{ pitch_status: string }>(
      `SELECT pitch_status FROM r4_pitches WHERE team_id = $1 FOR UPDATE`,
      [params.teamId]
    );
    if (existingPitch.rows.length > 0 && existingPitch.rows[0].pitch_status !== 'QUEUED') {
      throw Object.assign(new Error('Pitch is locked once voting or forging has started.'), {
        statusCode: 409,
        code: 'PITCH_LOCKED_AFTER_VOTING',
      });
    }
    const orderRes = await client.query(`SELECT COALESCE(MAX(pitch_order), 0) + 1 AS next_order FROM r4_pitches`);
    const nextOrder = orderRes.rows[0].next_order;
    const res = await client.query(
      `INSERT INTO r4_pitches (team_id, pitch_order, problem_title, problem_description)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (team_id)
       DO UPDATE SET problem_title = EXCLUDED.problem_title, problem_description = EXCLUDED.problem_description, updated_at = NOW()
       RETURNING *`,
      [params.teamId, nextOrder, params.problemTitle.trim(), params.problemDescription.trim()]
    );
    return res.rows[0];
  });
}

export async function openPitchVoting(pitchId: string, votingSeconds: number, actorUserId: string) {
  const res = await pool.query(
    `UPDATE r4_pitches
        SET pitch_status = 'VOTING_OPEN',
            voting_closes_at = NOW() + ($2 || ' seconds')::interval,
            updated_at = NOW()
      WHERE id = $1
      RETURNING *`,
    [pitchId, String(votingSeconds)]
  );
  if (res.rows.length === 0) throw Object.assign(new Error('Pitch not found.'), { statusCode: 404, code: 'NOT_FOUND' });

  await writeAuditLog({
    actorUserId,
    actorRole: 'ADMIN',
    actionType: 'R4_VOTING_OPENED',
    targetEntity: 'R4_PITCH',
    targetId: pitchId,
  });

  sseHub.broadcastPublicState({ type: 'R4_VOTING_OPENED', pitch: res.rows[0] });
  return res.rows[0];
}

export async function castRound4Vote(params: {
  pitchId: string;
  userId: string;
  teamId: string | null;
  role: 'TEAM' | 'JUDGE' | 'ADMIN' | 'SUPER_ADMIN';
  severityRating: 'SMALL' | 'BIG' | 'DOOM_LEVEL';
}) {
  const numericValue = params.severityRating === 'SMALL' ? 1 : params.severityRating === 'BIG' ? 2 : 3;
  const voterPool = params.role === 'TEAM' ? 'HALL_MULTIVERSE' : 'HOST_PANEL';

  const stateRes = await pool.query(`SELECT global_status FROM event_state WHERE id = 1`);
  if (stateRes.rows[0]?.global_status === 'EMERGENCY_PAUSED') {
    throw Object.assign(new Error('Event is temporarily paused by Command.'), { statusCode: 403, code: 'EVENT_PAUSED' });
  }

  const pitchRes = await pool.query(
    `SELECT id, team_id, pitch_status, voting_closes_at, NOW() AS server_now FROM r4_pitches WHERE id = $1`,
    [params.pitchId]
  );
  if (pitchRes.rows.length === 0) throw Object.assign(new Error('Pitch not found.'), { statusCode: 404, code: 'NOT_FOUND' });
  const pitch = pitchRes.rows[0];

  if (pitch.pitch_status !== 'VOTING_OPEN') {
    throw Object.assign(new Error('Voting is not open for this pitch.'), { statusCode: 403, code: 'VOTING_CLOSED' });
  }
  if (pitch.voting_closes_at && new Date(pitch.server_now).getTime() > new Date(pitch.voting_closes_at).getTime()) {
    throw Object.assign(new Error('Voting window expired.'), { statusCode: 403, code: 'VOTING_CLOSED' });
  }
  if (params.teamId && pitch.team_id === params.teamId) {
    throw Object.assign(new Error('Squads cannot vote on their own pitch.'), { statusCode: 403, code: 'SELF_VOTE_FORBIDDEN' });
  }

  const ins = await pool.query(
    `INSERT INTO r4_votes (pitch_id, voter_user_id, voter_pool, severity_rating, numeric_value)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (pitch_id, voter_user_id) DO NOTHING
     RETURNING id`,
    [params.pitchId, params.userId, voterPool, params.severityRating, numericValue]
  );

  if (ins.rows.length === 0) {
    throw Object.assign(new Error('You have already voted on this pitch.'), { statusCode: 409, code: 'ALREADY_VOTED' });
  }
  return { voteId: ins.rows[0].id, voterPool, severityRating: params.severityRating };
}

export async function forgeVillainForPitch(pitchId: string, actorUserId: string) {
  const pitchRes = await pool.query(
    `SELECT p.*, t.team_name FROM r4_pitches p JOIN teams t ON t.id = p.team_id WHERE p.id = $1`,
    [pitchId]
  );
  if (pitchRes.rows.length === 0) throw Object.assign(new Error('Pitch not found.'), { statusCode: 404, code: 'NOT_FOUND' });
  const pitch = pitchRes.rows[0];

  // Tally Hall (50%) and Host Panel (30%) votes
  const voteStats = await pool.query(
    `SELECT voter_pool, AVG(numeric_value)::numeric(6,4) AS avg_val
       FROM r4_votes WHERE pitch_id = $1 GROUP BY voter_pool`,
    [pitchId]
  );
  const normalizeAvg = (avg: number | undefined) => (avg ? ((avg - 1) / 2) * 100 : 50);
  const hallRaw = voteStats.rows.find((r) => r.voter_pool === 'HALL_MULTIVERSE')?.avg_val;
  const hostRaw = voteStats.rows.find((r) => r.voter_pool === 'HOST_PANEL')?.avg_val;

  const hallNorm = Number(normalizeAvg(hallRaw ? Number(hallRaw) : undefined).toFixed(2));
  const hostNorm = Number(normalizeAvg(hostRaw ? Number(hostRaw) : undefined).toFixed(2));

  const tiersRes = await pool.query(`SELECT * FROM r4_villain_tiers ORDER BY tier_rank ASC`);
  const tiers = tiersRes.rows;
  const prelimAvg = hallNorm * 0.625 + hostNorm * 0.375;
  const prelimIdx = Math.min(tiers.length - 1, Math.floor((prelimAvg / 100) * tiers.length));
  const targetTier = tiers[prelimIdx] ?? { tier_rank: 1, tier_name: 'Chitauri', default_portrait_id: null };

  const aiResp = await generateVillainForgeJson({
    teamName: pitch.team_name,
    problemTitle: pitch.problem_title,
    problemDescription: pitch.problem_description,
    tierName: targetTier.tier_name,
  });

  const parsedJson = villainForgeSchema.parse(JSON.parse(aiResp.text));
  const aiNorm = Number(
    (
      parsedJson.rubric_scores.relatability +
      parsedJson.rubric_scores.student_impact +
      parsedJson.rubric_scores.urgency +
      parsedJson.rubric_scores.villain_potential
    ).toFixed(2)
  );

  const weightedSeverity = Number((0.5 * hallNorm + 0.3 * hostNorm + 0.2 * aiNorm).toFixed(2));
  const finalIdx = Math.min(tiers.length - 1, Math.floor((weightedSeverity / 100) * tiers.length));
  const assignedTier = tiers[finalIdx] ?? targetTier;

  const { updatedPitch, existingEntryId } = await withTransaction(async (client) => {
    const maxRank = tiers[tiers.length - 1]?.tier_rank ?? 8;
    const locked = (await client.query(`SELECT doom_plus_one_applied FROM r4_pitches WHERE id = $1 FOR UPDATE`, [pitchId])).rows[0];
    const finalPowerLevel = Math.min(maxRank, assignedTier.tier_rank + (locked?.doom_plus_one_applied ? 1 : 0));

    const upd = await client.query(
      `UPDATE r4_pitches
          SET pitch_status = 'FORGED',
              hall_score_norm = $2,
              host_score_norm = $3,
              ai_score_norm = $4,
              weighted_severity_score = $5,
              assigned_tier_rank = $6,
              final_power_level = $7,
              villain_name = $8,
              origin_story = $9,
              portrait_prompt = $10,
              power_description = $11,
              portrait_asset_id = COALESCE(portrait_asset_id, $12),
              ai_raw_json = $13,
              updated_at = NOW()
        WHERE id = $1
        RETURNING *`,
      [
        pitchId,
        hallNorm,
        hostNorm,
        aiNorm,
        weightedSeverity,
        assignedTier.tier_rank,
        finalPowerLevel,
        parsedJson.villain_name,
        parsedJson.origin_story,
        parsedJson.portrait_prompt,
        parsedJson.power_description,
        assignedTier.default_portrait_id ?? null,
        JSON.stringify(parsedJson),
      ]
    );
    const existing = await client.query<{ id: string }>(
      `SELECT id FROM score_entries WHERE round_id = 4 AND team_id = $1 AND category = 'R4_WEIGHTED_SEVERITY' ORDER BY created_at DESC LIMIT 1`,
      [pitch.team_id]
    );
    return { updatedPitch: upd.rows[0], existingEntryId: existing.rows[0]?.id };
  });

  await appendScoreEntry({
    teamId: pitch.team_id,
    roundId: 4,
    category: 'R4_WEIGHTED_SEVERITY',
    pointsDelta: weightedSeverity,
    scoreSource: 'AI_ASSISTED',
    actorUserId,
    supersedesEntryId: existingEntryId,
  });

  return updatedPitch;
}

export async function applyDoomPlusOneTwist(pitchId: string, actorUserId: string) {
  return withTransaction(async (client) => {
    const maxTierRes = await client.query(`SELECT MAX(tier_rank)::int AS max_rank FROM r4_villain_tiers`);
    const maxRank = maxTierRes.rows[0]?.max_rank ?? 8;

    const pitchRes = await client.query(`SELECT * FROM r4_pitches WHERE id = $1 FOR UPDATE`, [pitchId]);
    if (pitchRes.rows.length === 0) throw Object.assign(new Error('Pitch not found.'), { statusCode: 404, code: 'NOT_FOUND' });
    const pitch = pitchRes.rows[0];
    if (pitch.doom_plus_one_applied) {
      throw Object.assign(new Error('Doom +1 already applied to this villain.'), { statusCode: 409, code: 'ALREADY_APPLIED' });
    }

    const boostedLevel = Math.min(maxRank, (pitch.assigned_tier_rank ?? 1) + 1);
    await client.query(
      `UPDATE r4_pitches SET doom_plus_one_applied = TRUE, final_power_level = $2, updated_at = NOW() WHERE id = $1`,
      [pitchId, boostedLevel]
    );
    await client.query(
      `UPDATE round_participation SET tie_break_metric_1 = $1 WHERE round_id = 4 AND team_id = $2`,
      [boostedLevel, pitch.team_id]
    );

    await writeAuditLog({
      actorUserId,
      actorRole: 'ADMIN',
      actionType: 'R4_DOOM_PLUS_ONE_TWIST',
      targetEntity: 'R4_PITCH',
      targetId: pitchId,
      details: { teamId: pitch.team_id, boostedLevel },
    }, client);

    return { pitchId, boostedLevel };
  });
}
