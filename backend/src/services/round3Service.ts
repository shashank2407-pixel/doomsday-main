import crypto from 'crypto';
import { pool, withTransaction } from '../db/pool';
import { writeAuditLog } from './shared/auditService';
import { appendScoreEntry } from './shared/scoringService';
import { assertRoundActiveAndUnpaused, onSnapshotInvalidate } from './shared/stateMachineService';

let r3CatalogCache: { dossiers: any[]; images: any[]; expiresAtMs: number } | null = null;
let r3CatalogInFlight: Promise<{ dossiers: any[]; images: any[] }> | null = null;
let r3CatalogGen = 0;

onSnapshotInvalidate(() => {
  r3CatalogGen += 1;
  r3CatalogCache = null;
  r3CatalogInFlight = null;
});

async function getCachedRound3Catalog() {
  if (r3CatalogCache && Date.now() < r3CatalogCache.expiresAtMs) {
    return r3CatalogCache;
  }
  if (r3CatalogInFlight) return r3CatalogInFlight;

  const gen = r3CatalogGen;
  const loader = Promise.all([
    pool.query(
      `SELECT id, code, title, difficulty_label, display_order, is_final_mission
         FROM r3_dossiers WHERE is_active = TRUE ORDER BY display_order ASC`
    ),
    pool.query(
      `SELECT i.id, i.dossier_id, i.display_code, i.competition_asset_id, i.display_order, i.requires_explanation
         FROM r3_images i
         JOIN r3_dossiers d ON d.id = i.dossier_id
        WHERE i.is_active = TRUE AND d.is_active = TRUE
        ORDER BY d.display_order ASC, i.display_order ASC`
    ),
  ])
    .then(([dossiers, images]) => {
      const entry = { dossiers: dossiers.rows, images: images.rows, expiresAtMs: Date.now() + 5000 };
      if (r3CatalogGen === gen) r3CatalogCache = entry;
      return entry;
    })
    .finally(() => {
      if (r3CatalogInFlight === loader) r3CatalogInFlight = null;
    });

  r3CatalogInFlight = loader;
  return loader;
}

/**
 * Participant view strictly OMITS r3_answer_keys (zero classification/keyword leaks).
 */
export async function getRound3ParticipantDossiers(teamId: string) {
  const [catalog, subRes] = await Promise.all([
    getCachedRound3Catalog(),
    pool.query(`SELECT id, status, locked_at, payload_sha256 FROM r3_submissions WHERE team_id = $1`, [teamId]),
  ]);
  const submission = subRes.rows[0] ?? null;

  const answersRes = submission
    ? await pool.query(
        `SELECT image_id, selected_classification, selected_category, anomaly_description, contradiction_explanation
           FROM r3_answers WHERE submission_id = $1`,
        [submission.id]
      )
    : { rows: [] };

  return {
    submission,
    dossiers: catalog.dossiers,
    images: catalog.images,
    answers: answersRes.rows,
  };
}

export async function saveRound3DraftAnswer(params: {
  teamId: string;
  imageId: string;
  selectedClassification: 'AUTHENTIC' | 'COMPROMISED';
  selectedCategory?: string;
  anomalyDescription?: string;
  contradictionExplanation?: string;
}) {
  return withTransaction(async (client) => {
    const round = await assertRoundActiveAndUnpaused(client, 3);
    if (round.closes_at && new Date(round.server_now).getTime() > new Date(round.closes_at).getTime() + (round.grace_buffer_seconds ?? 3) * 1000) {
      throw Object.assign(new Error('Round 3 submission window closed.'), { statusCode: 403, code: 'DEADLINE_PASSED' });
    }

    let subRes = await client.query(`SELECT id, status FROM r3_submissions WHERE team_id = $1 FOR UPDATE`, [params.teamId]);
    if (subRes.rows.length === 0) {
      subRes = await client.query(
        `INSERT INTO r3_submissions (team_id, status) VALUES ($1, 'DRAFT') RETURNING id, status`,
        [params.teamId]
      );
    }
    const sub = subRes.rows[0];
    if (sub.status === 'LOCKED') {
      throw Object.assign(new Error('Your forensic dossier is permanently locked.'), { statusCode: 409, code: 'ALREADY_LOCKED' });
    }

    const ansRes = await client.query(
      `INSERT INTO r3_answers
        (submission_id, image_id, selected_classification, selected_category, anomaly_description, contradiction_explanation, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,NOW())
       ON CONFLICT (submission_id, image_id)
       DO UPDATE SET
         selected_classification = EXCLUDED.selected_classification,
         selected_category = EXCLUDED.selected_category,
         anomaly_description = EXCLUDED.anomaly_description,
         contradiction_explanation = EXCLUDED.contradiction_explanation,
         updated_at = NOW()
       RETURNING *`,
      [
        sub.id,
        params.imageId,
        params.selectedClassification,
        params.selectedCategory ?? null,
        params.anomalyDescription ?? null,
        params.contradictionExplanation ?? null,
      ]
    );
    return ansRes.rows[0];
  });
}

export async function lockRound3Submission(params: {
  teamId: string;
  userId: string;
  idempotencyKey: string;
}) {
  return withTransaction(async (client) => {
    const subRes = await client.query(`SELECT * FROM r3_submissions WHERE team_id = $1 FOR UPDATE`, [params.teamId]);
    if (subRes.rows.length === 0) {
      throw Object.assign(new Error('Save at least one assessment before locking.'), { statusCode: 422, code: 'EMPTY_SUBMISSION' });
    }
    const sub = subRes.rows[0];
    if (sub.status === 'LOCKED') {
      if (sub.idempotency_key === params.idempotencyKey) {
        return { submissionId: sub.id, lockedAt: sub.locked_at, sha256: sub.payload_sha256, replayed: true };
      }
      throw Object.assign(new Error('Submission already locked.'), { statusCode: 409, code: 'ALREADY_LOCKED' });
    }
    await assertRoundActiveAndUnpaused(client, 3);

    const answers = await client.query(`SELECT * FROM r3_answers WHERE submission_id = $1 ORDER BY image_id ASC`, [sub.id]);
    const sha256 = crypto.createHash('sha256').update(JSON.stringify(answers.rows)).digest('hex');

    const upd = await client.query(
      `UPDATE r3_submissions
          SET status = 'LOCKED', idempotency_key = $1, payload_sha256 = $2, locked_at = NOW()
        WHERE id = $3
        RETURNING locked_at`,
      [params.idempotencyKey, sha256, sub.id]
    );

    await writeAuditLog({
      actorUserId: params.userId,
      actorRole: 'TEAM',
      actionType: 'R3_SUBMISSION_LOCKED',
      targetEntity: 'R3_SUBMISSION',
      targetId: sub.id,
      details: { answerCount: answers.rows.length, sha256Prefix: sha256.slice(0, 12) },
    }, client);

    return { submissionId: sub.id, lockedAt: upd.rows[0].locked_at, sha256, replayed: false };
  });
}

/**
 * Deterministic synonym-cluster pre-scorer + classification scorer.
 * Borderline anomaly descriptions & all explanations are queued for Blind Judge Review.
 */
export async function scoreRound3Auto(actorUserId: string) {
  const answers = await pool.query(
    `SELECT a.*, s.team_id, k.correct_classification, k.accepted_keywords_json,
            k.max_classification_pts, k.max_anomaly_pts, k.max_explanation_pts, i.requires_explanation
       FROM r3_answers a
       JOIN r3_submissions s ON s.id = a.submission_id
       JOIN r3_images i ON i.id = a.image_id
       JOIN r3_answer_keys k ON k.image_id = a.image_id
      WHERE s.status = 'LOCKED'`
  );

  let autoMatched = 0;
  let needsHumanReview = 0;

  for (const row of answers.rows) {
    const classCorrect = row.selected_classification === row.correct_classification;
    const classPts = classCorrect ? Number(row.max_classification_pts) : 0;

    let anomalyPts = 0;
    let status: 'AUTO_MATCHED' | 'AUTO_MISS' | 'NEEDS_HUMAN_REVIEW' = 'AUTO_MATCHED';

    if (row.correct_classification === 'COMPROMISED' && Number(row.max_anomaly_pts) > 0) {
      if (!classCorrect || !row.anomaly_description || row.anomaly_description.trim().length < 3) {
        anomalyPts = 0;
        status = classCorrect && row.requires_explanation && Number(row.max_explanation_pts) > 0 ? 'NEEDS_HUMAN_REVIEW' : 'AUTO_MISS';
      } else {
        const desc = row.anomaly_description.toLowerCase();
        const clusters: string[][] = Array.isArray(row.accepted_keywords_json) ? row.accepted_keywords_json : [];
        if (clusters.length > 0 && clusters.every((grp) => grp.some((kw) => desc.includes(kw.toLowerCase())))) {
          anomalyPts = Number(row.max_anomaly_pts);
          // Always route to human review when Contradiction Explanation is also required
          status = row.requires_explanation && Number(row.max_explanation_pts) > 0 ? 'NEEDS_HUMAN_REVIEW' : 'AUTO_MATCHED';
          if (status === 'AUTO_MATCHED') autoMatched++;
          else needsHumanReview++;
        } else {
          status = 'NEEDS_HUMAN_REVIEW';
          needsHumanReview++;
        }
      }
    } else if (row.requires_explanation && Number(row.max_explanation_pts) > 0 && classCorrect) {
      status = 'NEEDS_HUMAN_REVIEW';
      needsHumanReview++;
    }

    await pool.query(
      `UPDATE r3_answers
          SET classification_pts = $1, anomaly_pts = $2, auto_match_status = $3, updated_at = NOW()
        WHERE id = $4`,
      [classPts, anomalyPts, status, row.id]
    );
  }

  await recomputeRound3Totals(actorUserId);
  return { processedAnswers: answers.rows.length, autoMatched, needsHumanReview };
}

export async function recomputeRound3Totals(actorUserId: string) {
  const teams = await pool.query(
    `SELECT s.team_id,
            COALESCE(SUM(a.classification_pts + a.anomaly_pts + a.explanation_pts), 0)::numeric(8,2) AS base_total
       FROM r3_submissions s
       LEFT JOIN r3_answers a ON a.submission_id = s.id
      WHERE s.status = 'LOCKED'
      GROUP BY s.team_id`
  );

  for (const row of teams.rows) {
    const existing = await pool.query(
      `SELECT id FROM score_entries WHERE round_id = 3 AND team_id = $1 AND category = 'R3_FORENSIC_TOTAL' ORDER BY created_at DESC LIMIT 1`,
      [row.team_id]
    );
    await appendScoreEntry({
      teamId: row.team_id,
      roundId: 3,
      category: 'R3_FORENSIC_TOTAL',
      pointsDelta: Number(row.base_total),
      scoreSource: 'AUTO_CALC',
      actorUserId,
      supersedesEntryId: existing.rows[0]?.id,
    });
  }
}

export async function getRound3CinematicRevealPackage() {
  const { rows } = await pool.query(
    `SELECT i.id, i.display_code, d.code AS dossier_code, d.title AS dossier_title,
            i.competition_asset_id, k.correct_classification, k.anomaly_category,
            k.canonical_description, k.original_ref_asset_id, k.highlight_overlay_id,
            COUNT(a.id)::int AS total_responses,
            COUNT(a.id) FILTER (WHERE a.selected_classification = 'COMPROMISED')::int AS flagged_compromised
       FROM r3_images i
       JOIN r3_dossiers d ON d.id = i.dossier_id
       JOIN r3_answer_keys k ON k.image_id = i.id
       LEFT JOIN r3_answers a ON a.image_id = i.id
      WHERE i.is_active = TRUE
      GROUP BY i.id, d.code, d.title, d.display_order, i.display_order, k.image_id
      ORDER BY d.display_order ASC, i.display_order ASC`
  );
  return rows.map((r) => ({
    ...r,
    percentFlaggedCompromised: r.total_responses > 0 ? Math.round((r.flagged_compromised / r.total_responses) * 100) : 0,
  }));
}
