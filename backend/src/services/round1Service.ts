import crypto from 'crypto';
import { DbQueryable, pool, withTransaction } from '../db/pool';
import { writeAuditLog } from './shared/auditService';
import { appendScoreEntry, notifyLeaderboardUpdate } from './shared/scoringService';
import { getActiveImageProvider } from './ai/aiRouter';
import { ingestRawBufferImage } from './shared/mediaService';
import { assertRoundActiveAndUnpaused, invalidateSnapshotCache } from './shared/stateMachineService';
import { sseHub } from './shared/sseHubService';

export async function submitRound1Prompt(params: {
  teamId: string;
  userId: string;
  promptText: string;
  idempotencyKey: string;
  clientIp?: string;
}) {
  const normalized = params.promptText.normalize('NFC').replace(/\0/g, '').trim();

  return withTransaction(async (client) => {
    const round = await assertRoundActiveAndUnpaused(client, 1);

    const deadlineMs = new Date(round.closes_at).getTime() + (round.grace_buffer_seconds ?? 3) * 1000;
    if (new Date(round.server_now).getTime() > deadlineMs) {
      await writeAuditLog({
        actorUserId: params.userId,
        actorRole: 'TEAM',
        actionType: 'R1_LATE_SUBMISSION_REJECTED',
        targetEntity: 'ROUND_1',
        targetId: params.teamId,
        ipAddress: params.clientIp,
      }, client);
      throw Object.assign(new Error('Submission deadline has passed.'), { statusCode: 403, code: 'DEADLINE_PASSED' });
    }

    const minChars = round.config_json?.min_prompt_chars ?? 10;
    const maxChars = round.config_json?.max_prompt_chars ?? 1000;
    if (normalized.length < minChars || normalized.length > maxChars) {
      throw Object.assign(new Error(`Prompt must be between ${minChars} and ${maxChars} characters.`), {
        statusCode: 422,
        code: 'INVALID_PROMPT_LENGTH',
      });
    }

    const promptSha256 = crypto.createHash('sha256').update(normalized).digest('hex');

    const insertRes = await client.query(
      `INSERT INTO r1_submissions
        (round_id, team_id, prompt_text, prompt_sha256, char_count, status, idempotency_key, client_ip)
       VALUES (1, $1, $2, $3, $4, 'LOCKED', $5, $6)
       ON CONFLICT (round_id, team_id) DO NOTHING
       RETURNING id, submitted_at, prompt_sha256`,
      [params.teamId, normalized, promptSha256, normalized.length, params.idempotencyKey, params.clientIp ?? null]
    );

    if (insertRes.rows.length > 0) {
      const created = insertRes.rows[0];
      await writeAuditLog({
        actorUserId: params.userId,
        actorRole: 'TEAM',
        actionType: 'R1_SUBMISSION_LOCKED',
        targetEntity: 'R1_SUBMISSION',
        targetId: created.id,
        ipAddress: params.clientIp,
        details: { charCount: normalized.length, sha256Prefix: promptSha256.slice(0, 12) },
      }, client);
      return { status: 201, submissionId: created.id, lockedAt: created.submitted_at, sha256: created.prompt_sha256, replayed: false };
    }

    const existingRes = await client.query(
      `SELECT id, submitted_at, prompt_sha256, idempotency_key FROM r1_submissions WHERE round_id = 1 AND team_id = $1`,
      [params.teamId]
    );
    const existing = existingRes.rows[0];
    if (existing.idempotency_key === params.idempotencyKey) {
      return { status: 200, submissionId: existing.id, lockedAt: existing.submitted_at, sha256: existing.prompt_sha256, replayed: true };
    }

    throw Object.assign(new Error('Your squad has already locked a Round 1 submission.'), { statusCode: 409, code: 'ALREADY_LOCKED' });
  });
}

export async function getTeamRound1Submission(teamId: string) {
  const { rows } = await pool.query(
    `SELECT s.id, s.prompt_text, s.prompt_sha256, s.char_count, s.status, s.submitted_at,
            j.status AS job_status, j.output_asset_id
       FROM r1_submissions s
       LEFT JOIN r1_ai_jobs j ON j.submission_id = s.id
      WHERE s.round_id = 1 AND s.team_id = $1
      ORDER BY j.created_at DESC NULLS LAST LIMIT 1`,
    [teamId]
  );
  return rows[0] ?? null;
}

export async function enqueueAndProcessRound1Batch(actorUserId: string) {
  const provider = getActiveImageProvider();
  const providerName = provider?.name ?? 'manual';
  const pinnedParams = { width: 768, height: 768, steps: 4 };

  const createdJobs = await withTransaction(async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(900101)`);
    const subs = await client.query(
      `SELECT s.id, s.prompt_text
         FROM r1_submissions s
        WHERE s.status = 'LOCKED'
          AND NOT EXISTS (
            SELECT 1 FROM r1_ai_jobs j WHERE j.submission_id = s.id AND j.status IN ('QUEUED','PROCESSING','SUCCEEDED')
          )`
    );

    const ids: string[] = [];
    for (const sub of subs.rows) {
      const jobRes = await client.query(
        `INSERT INTO r1_ai_jobs (submission_id, provider_name, model_name, params_json, status)
         VALUES ($1, $2, $3, $4, 'QUEUED') RETURNING id`,
        [sub.id, providerName, provider ? 'pinned-default' : 'manual-import', JSON.stringify(pinnedParams)]
      );
      ids.push(jobRes.rows[0].id);
    }
    return ids;
  });

  if (provider && createdJobs.length > 0) {
    void processQueuedR1Jobs(provider, actorUserId);
  }

  return { queuedCount: createdJobs.length, providerName };
}

async function processQueuedR1Jobs(provider: NonNullable<ReturnType<typeof getActiveImageProvider>>, actorUserId: string) {
  const jobs = await pool.query(
    `SELECT j.id, j.submission_id, s.prompt_text
       FROM r1_ai_jobs j
       JOIN r1_submissions s ON s.id = j.submission_id
      WHERE j.status = 'QUEUED'
      ORDER BY j.created_at ASC`
  );

  for (const job of jobs.rows) {
    await pool.query(`UPDATE r1_ai_jobs SET status = 'PROCESSING', started_at = NOW(), attempt_count = attempt_count + 1 WHERE id = $1`, [job.id]);
    try {
      const img = await provider.generate(job.prompt_text, { width: 768, height: 768, steps: 4, seed: 42 });
      const asset = await ingestRawBufferImage({ buffer: img.buffer, subfolder: 'r1-generated', uploadedBy: actorUserId });
      await pool.query(
        `UPDATE r1_ai_jobs
            SET status = 'SUCCEEDED', output_asset_id = $1, model_name = $2, completed_at = NOW()
          WHERE id = $3`,
        [asset.id, img.model, job.id]
      );
    } catch (err: any) {
      const isPolicy = Boolean(err?.policyError || err?.statusCode === 400);
      await pool.query(
        `UPDATE r1_ai_jobs
            SET status = $1, error_code = $2, error_message = $3, completed_at = NOW()
          WHERE id = $4`,
        [isPolicy ? 'FAILED_POLICY' : 'FAILED_SYSTEM', String(err?.statusCode ?? 'ERR'), err?.message ?? 'Generation failed', job.id]
      );
    }
    sseHub.emit('event:auth', 'state_update', { type: 'EVALUATION_DATA_UPDATED', roundId: 1 });
  }
}

export async function assignBlindAliasesForRound1WithClient(client: DbQueryable) {
  const subs = await client.query(
    `SELECT id FROM r1_submissions WHERE status = 'LOCKED' AND blind_alias IS NULL FOR UPDATE`
  );
  if (subs.rows.length === 0) return { assigned: 0 };

  const shuffled = [...subs.rows];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const existingCountRes = await client.query(`SELECT COUNT(*)::int AS cnt FROM r1_submissions WHERE blind_alias IS NOT NULL`);
  let index = Number(existingCountRes.rows[0].cnt) + 1;
  for (const row of shuffled) {
    const alias = `ENTRY-${String(index).padStart(2, '0')}`;
    await client.query(`UPDATE r1_submissions SET blind_alias = $1 WHERE id = $2`, [alias, row.id]);
    index++;
  }
  return { assigned: shuffled.length };
}

export async function assignBlindAliasesForRound1() {
  return withTransaction((client) => assignBlindAliasesForRound1WithClient(client));
}

export async function getBlindRound1EntriesForJudge(judgeUserId: string) {
  const roundRes = await pool.query(`SELECT status, reference_asset_id FROM rounds WHERE id = 1`);
  const roundRow = roundRes.rows[0];
  const refAssetId = roundRow?.reference_asset_id ?? null;

  // Auto-assign missing blind aliases if submissions are already in closed/evaluation/reveal phases
  if (['SUBMISSION_CLOSED', 'EVALUATION', 'REVEAL', 'FINALIZED'].includes(roundRow?.status)) {
    const unaliased = await pool.query(
      `SELECT 1 FROM r1_submissions WHERE status = 'LOCKED' AND blind_alias IS NULL LIMIT 1`
    );
    if (unaliased.rows.length > 0) {
      await assignBlindAliasesForRound1();
    }
  }

  // Auto-sync any pending blind judge scores into round_participation if already in Evaluation/Reveal
  if (['EVALUATION', 'REVEAL', 'FINALIZED'].includes(roundRow?.status)) {
    const unsynced = await pool.query(
      `SELECT s.id
         FROM r1_submissions s
         JOIN r1_judge_scores js ON js.submission_id = s.id
         LEFT JOIN round_participation rp ON rp.round_id = 1 AND rp.team_id = s.team_id
        WHERE s.status = 'LOCKED'
        GROUP BY s.id, rp.computed_total_score
       HAVING ROUND(AVG(js.total_score)::numeric, 2) <> ROUND(COALESCE(rp.computed_total_score, 0)::numeric, 2)
        LIMIT 1`
    );
    if (unsynced.rows.length > 0) {
      await aggregateRound1Scores(judgeUserId);
    }
  }

  const countRes = await pool.query(
    `SELECT COUNT(*)::int AS total_locked FROM r1_submissions WHERE status = 'LOCKED'`
  );

  const entries = await pool.query(
    `SELECT s.id AS submission_id, s.blind_alias, s.prompt_text,
            j.status AS job_status, j.output_asset_id,
            js.score_subject, js.score_composition, js.score_spatial,
            js.score_color_lighting, js.score_background, js.score_fine_details,
            js.total_score, js.judge_notes, js.is_locked
       FROM r1_submissions s
       LEFT JOIN LATERAL (
         SELECT status, output_asset_id
           FROM r1_ai_jobs
          WHERE submission_id = s.id
          ORDER BY CASE WHEN status = 'SUCCEEDED' THEN 0 ELSE 1 END, created_at DESC
          LIMIT 1
       ) j ON TRUE
       LEFT JOIN r1_judge_scores js ON js.submission_id = s.id AND js.judge_user_id = $1
      WHERE s.status = 'LOCKED' AND s.blind_alias IS NOT NULL
      ORDER BY s.blind_alias ASC`,
    [judgeUserId]
  );

  return {
    referenceAssetId: refAssetId,
    roundStatus: roundRow?.status ?? 'LOCKED',
    totalLockedCount: Number(countRes.rows[0]?.total_locked ?? 0),
    entries: entries.rows,
  };
}

export async function submitRound1JudgeScore(params: {
  submissionId: string;
  judgeUserId: string;
  slotNumber?: number;
  scoreSubject: number;
  scoreComposition: number;
  scoreSpatial: number;
  scoreColorLighting: number;
  scoreBackground: number;
  scoreFineDetails: number;
  judgeNotes?: string;
  lockScore?: boolean;
}) {
  const slotNum = Number.isInteger(params.slotNumber) && Number(params.slotNumber) >= 0 && Number(params.slotNumber) <= 6
    ? Number(params.slotNumber)
    : 0;

  const saved = await withTransaction(async (client) => {
    const existing = await client.query(
      `SELECT is_locked FROM r1_judge_scores WHERE submission_id = $1 AND judge_user_id = $2 AND slot_number = $3 FOR UPDATE`,
      [params.submissionId, params.judgeUserId, slotNum]
    );
    if (existing.rows[0]?.is_locked) {
      throw Object.assign(new Error('This blind score is already locked and cannot be overwritten.'), {
        statusCode: 409,
        code: 'SCORE_LOCKED',
      });
    }

    const res = await client.query(
      `INSERT INTO r1_judge_scores
        (submission_id, judge_user_id, slot_number, score_subject, score_composition, score_spatial,
         score_color_lighting, score_background, score_fine_details, judge_notes, is_locked, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW())
       ON CONFLICT (submission_id, judge_user_id, slot_number)
       DO UPDATE SET
         score_subject = EXCLUDED.score_subject,
         score_composition = EXCLUDED.score_composition,
         score_spatial = EXCLUDED.score_spatial,
         score_color_lighting = EXCLUDED.score_color_lighting,
         score_background = EXCLUDED.score_background,
         score_fine_details = EXCLUDED.score_fine_details,
         judge_notes = EXCLUDED.judge_notes,
         is_locked = EXCLUDED.is_locked,
         updated_at = NOW()
       RETURNING *`,
      [
        params.submissionId,
        params.judgeUserId,
        slotNum,
        params.scoreSubject,
        params.scoreComposition,
        params.scoreSpatial,
        params.scoreColorLighting,
        params.scoreBackground,
        params.scoreFineDetails,
        params.judgeNotes ?? null,
        Boolean(params.lockScore),
      ]
    );
    return res.rows[0];
  });

  // Immediately keep score_entries, round_participation & live leaderboard in sync in O(1)
  await syncSubmissionRound1Score(params.submissionId, params.judgeUserId).catch(() => {});
  invalidateSnapshotCache();
  await notifyLeaderboardUpdate(1).catch(() => {});
  sseHub.emit('event:auth', 'state_update', { type: 'EVALUATION_DATA_UPDATED', roundId: 1 });
  return saved;
}

const syncScoreLocks = new Map<string, Promise<void>>();

/**
 * Syncs score_entries and round_participation for a single Round 1 submission in O(1),
 * serializing same-submission concurrent judge updates without scanning all 300 teams.
 */
async function syncSubmissionRound1Score(submissionId: string, actorUserId: string): Promise<void> {
  const prev = syncScoreLocks.get(submissionId) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      const res = await pool.query(
        `WITH slot_avgs AS (
           SELECT submission_id,
                  slot_number,
                  AVG(total_score)::numeric AS slot_avg_total,
                  AVG(score_subject)::numeric AS slot_avg_subject,
                  AVG(score_composition)::numeric AS slot_avg_composition,
                  AVG(score_spatial)::numeric AS slot_avg_spatial
             FROM r1_judge_scores
            WHERE submission_id = $1
            GROUP BY submission_id, slot_number
         ),
         slot_summary AS (
           SELECT submission_id,
                  CASE
                    WHEN COUNT(*) FILTER (WHERE slot_number BETWEEN 1 AND 6) > 0
                      THEN ROUND((SUM(slot_avg_total) FILTER (WHERE slot_number BETWEEN 1 AND 6) / 6.0)::numeric, 2)
                    ELSE ROUND(COALESCE(AVG(slot_avg_total), 0)::numeric, 2)
                  END AS avg_total,
                  ROUND(COALESCE(AVG(slot_avg_subject), 0)::numeric, 2) AS avg_subject,
                  ROUND(COALESCE(AVG(slot_avg_composition), 0)::numeric, 2) AS avg_composition,
                  ROUND(COALESCE(AVG(slot_avg_spatial), 0)::numeric, 2) AS avg_spatial
             FROM slot_avgs
            GROUP BY submission_id
         )
         SELECT s.id AS submission_id, s.team_id,
                COALESCE(ss.avg_total, 0)::numeric(6,2) AS avg_total,
                COALESCE(ss.avg_subject, 0)::numeric(6,2) AS avg_subject,
                COALESCE(ss.avg_composition, 0)::numeric(6,2) AS avg_composition,
                COALESCE(ss.avg_spatial, 0)::numeric(6,2) AS avg_spatial
           FROM r1_submissions s
           LEFT JOIN slot_summary ss ON ss.submission_id = s.id
          WHERE s.id = $1 AND s.status = 'LOCKED'`,
        [submissionId]
      );
      if (res.rows.length === 0) return;
      const row = res.rows[0];
      const avgVal = Number(row.avg_total);
      const existing = await pool.query(
        `SELECT id, points_delta FROM score_entries WHERE round_id = 1 AND team_id = $1 AND category = 'R1_RUBRIC_AVG' ORDER BY created_at DESC LIMIT 1`,
        [row.team_id]
      );
      const alreadySynced = existing.rows.length > 0 && Number(existing.rows[0].points_delta) === avgVal;
      if (!alreadySynced) {
        await appendScoreEntry({
          teamId: row.team_id,
          roundId: 1,
          category: 'R1_RUBRIC_AVG',
          pointsDelta: avgVal,
          scoreSource: 'HUMAN_JUDGE',
          actorUserId,
          supersedesEntryId: existing.rows[0]?.id,
        });
      }
      await pool.query(
        `UPDATE round_participation SET tie_break_metric_1 = $1, tie_break_metric_2 = $2 WHERE round_id = 1 AND team_id = $3`,
        [Number(row.avg_subject), Number(row.avg_composition) * 100 + Number(row.avg_spatial), row.team_id]
      );
    })
    .finally(() => {
      if (syncScoreLocks.get(submissionId) === next) {
        syncScoreLocks.delete(submissionId);
      }
    });
  syncScoreLocks.set(submissionId, next);
  return next;
}

export async function aggregateRound1Scores(actorUserId: string) {
  const rows = await pool.query(
    `WITH slot_avgs AS (
       SELECT submission_id,
              slot_number,
              AVG(total_score)::numeric AS slot_avg_total,
              AVG(score_subject)::numeric AS slot_avg_subject,
              AVG(score_composition)::numeric AS slot_avg_composition,
              AVG(score_spatial)::numeric AS slot_avg_spatial,
              AVG(score_color_lighting)::numeric AS slot_avg_color
         FROM r1_judge_scores
        GROUP BY submission_id, slot_number
     ),
     slot_summary AS (
       SELECT submission_id,
              CASE
                WHEN COUNT(*) FILTER (WHERE slot_number BETWEEN 1 AND 6) > 0
                  THEN ROUND((SUM(slot_avg_total) FILTER (WHERE slot_number BETWEEN 1 AND 6) / 6.0)::numeric, 2)
                ELSE ROUND(COALESCE(AVG(slot_avg_total), 0)::numeric, 2)
              END AS avg_total,
              ROUND(COALESCE(AVG(slot_avg_subject), 0)::numeric, 2) AS avg_subject,
              ROUND(COALESCE(AVG(slot_avg_composition), 0)::numeric, 2) AS avg_composition,
              ROUND(COALESCE(AVG(slot_avg_spatial), 0)::numeric, 2) AS avg_spatial,
              ROUND(COALESCE(AVG(slot_avg_color), 0)::numeric, 2) AS avg_color
         FROM slot_avgs
        GROUP BY submission_id
     )
     SELECT s.id AS submission_id, s.team_id, s.blind_alias,
            COUNT(js.id)::int AS judge_count,
            COALESCE(ss.avg_total, 0)::numeric(6,2) AS avg_total,
            COALESCE(MAX(js.total_score) - MIN(js.total_score), 0)::numeric(6,2) AS spread,
            COALESCE(ss.avg_subject, 0)::numeric(6,2) AS avg_subject,
            COALESCE(ss.avg_composition, 0)::numeric(6,2) AS avg_composition,
            COALESCE(ss.avg_spatial, 0)::numeric(6,2) AS avg_spatial,
            COALESCE(ss.avg_color, 0)::numeric(6,2) AS avg_color
       FROM r1_submissions s
       LEFT JOIN r1_judge_scores js ON js.submission_id = s.id
       LEFT JOIN slot_summary ss ON ss.submission_id = s.id
      WHERE s.status = 'LOCKED'
      GROUP BY s.id, s.team_id, s.blind_alias, ss.avg_total, ss.avg_subject, ss.avg_composition, ss.avg_spatial, ss.avg_color`
  );

  const discrepancies: string[] = [];
  for (const row of rows.rows) {
    if (Number(row.spread) > 15) {
      discrepancies.push(row.blind_alias ?? row.submission_id);
    }
    const avgVal = Number(row.avg_total);
    const existing = await pool.query(
      `SELECT id, points_delta FROM score_entries WHERE round_id = 1 AND team_id = $1 AND category = 'R1_RUBRIC_AVG' ORDER BY created_at DESC LIMIT 1`,
      [row.team_id]
    );
    const alreadySynced = existing.rows.length > 0 && Number(existing.rows[0].points_delta) === avgVal;
    if (!alreadySynced) {
      await appendScoreEntry({
        teamId: row.team_id,
        roundId: 1,
        category: 'R1_RUBRIC_AVG',
        pointsDelta: avgVal,
        scoreSource: 'HUMAN_JUDGE',
        actorUserId,
        supersedesEntryId: existing.rows[0]?.id,
      });
    }
    await pool.query(
      `UPDATE round_participation SET tie_break_metric_1 = $1, tie_break_metric_2 = $2 WHERE round_id = 1 AND team_id = $3`,
      [Number(row.avg_subject), Number(row.avg_composition) * 100 + Number(row.avg_spatial), row.team_id]
    );
  }
  invalidateSnapshotCache();
  await notifyLeaderboardUpdate(1).catch(() => {});
  return { scoredTeams: rows.rows.length, discrepancyAlerts: discrepancies };
}
