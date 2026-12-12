import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool';
import { authMiddleware } from '../middleware/authMiddleware';
import { requireActiveTeam, requireApiOnboarding, requireRole } from '../middleware/rbacMiddleware';
import { validateBody } from '../middleware/validateMiddleware';
import {
  getRound3JudgeDossierSummary,
  getRound3ParticipantDossiers,
  lockRound3Submission,
  recomputeRound3Totals,
  saveRound3DraftAnswer,
} from '../services/round3Service';
import {
  SharedSectionKey,
  askParticipantPrivateAssistant,
  getForensicVisualAsset,
  getRound3BureauJudgeDetail,
  getRound3BureauJudgeSubmissions,
  getRound3BureauWorkspace,
  saveRound3BureauJudgeScore,
  saveRound3WorkspaceSection,
  submitRound3BureauFinal,
} from '../services/round3BureauService';

export const round3Router = Router();

round3Router.get('/dossiers', authMiddleware, requireActiveTeam(), async (req, res, next) => {
  try {
    const data = await getRound3ParticipantDossiers(req.auth!.teamId!);
    res.json(data);
  } catch (err) {
    next(err);
  }
});

const draftSchema = z.object({
  selectedClassification: z.enum(['AUTHENTIC', 'COMPROMISED']),
  selectedCategory: z.string().max(48).optional(),
  anomalyDescription: z.string().max(300).optional(),
  contradictionExplanation: z.string().max(400).optional(),
}).strict();

round3Router.put('/drafts/:imageId', authMiddleware, requireActiveTeam(), validateBody(draftSchema), async (req, res, next) => {
  try {
    const saved = await saveRound3DraftAnswer({
      teamId: req.auth!.teamId!,
      imageId: req.params.imageId,
      ...req.body,
    });
    res.json({ answer: saved });
  } catch (err) {
    next(err);
  }
});

round3Router.post('/lock', authMiddleware, requireActiveTeam(), async (req, res, next) => {
  try {
    const idempotencyKey = (req.headers['idempotency-key'] as string | undefined) || crypto.randomUUID();
    const receipt = await lockRound3Submission({
      teamId: req.auth!.teamId!,
      userId: req.auth!.userId,
      idempotencyKey,
    });
    res.json(receipt);
  } catch (err) {
    next(err);
  }
});

round3Router.get('/judge/dossier-summary', authMiddleware, requireRole(['JUDGE']), async (_req, res, next) => {
  try {
    const data = await getRound3JudgeDossierSummary();
    res.json(data);
  } catch (err) {
    next(err);
  }
});

// Blind Judge Review Queue: exposes ALL locked anomaly/explanation records (never team names)
// so judges have full human marking authority regardless of wording differences.
round3Router.get('/judge/review-queue', authMiddleware, requireRole(['JUDGE']), async (_req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT a.id AS answer_id, i.display_code, i.competition_asset_id, i.requires_explanation,
              a.selected_classification, a.anomaly_description, a.contradiction_explanation,
              a.auto_match_status, a.classification_pts, a.anomaly_pts, a.explanation_pts, a.judge_comment,
              k.correct_classification, k.canonical_description, k.explanation_rubric,
              k.max_classification_pts, k.max_anomaly_pts, k.max_explanation_pts
         FROM r3_answers a
         JOIN r3_submissions s ON s.id = a.submission_id
         JOIN r3_images i ON i.id = a.image_id
         JOIN r3_answer_keys k ON k.image_id = a.image_id
        WHERE s.status = 'LOCKED'
          AND (
            k.max_anomaly_pts > 0
            OR k.max_explanation_pts > 0
            OR i.requires_explanation = TRUE
            OR a.selected_classification = 'COMPROMISED'
          )
        ORDER BY i.display_code ASC, a.id ASC`
    );
    res.json({ queue: rows });
  } catch (err) {
    next(err);
  }
});

const judgeReviewSchema = z.object({
  anomalyPts: z.number().min(0).max(100),
  explanationPts: z.number().min(0).max(100),
  judgeComment: z.string().max(400).optional(),
}).strict();

round3Router.post('/judge/review/:answerId', authMiddleware, requireRole(['JUDGE']), validateBody(judgeReviewSchema), async (req, res, next) => {
  try {
    const keyRes = await pool.query(
      `SELECT k.correct_classification, k.max_classification_pts, k.max_anomaly_pts, k.max_explanation_pts, a.selected_classification
         FROM r3_answers a
         JOIN r3_answer_keys k ON k.image_id = a.image_id
        WHERE a.id = $1`,
      [req.params.answerId]
    );
    if (keyRes.rows.length === 0) return res.status(404).json({ error: 'ANSWER_NOT_FOUND' });
    const k = keyRes.rows[0];
    if (req.body.anomalyPts > Number(k.max_anomaly_pts) || req.body.explanationPts > Number(k.max_explanation_pts)) {
      return res.status(422).json({
        error: 'SCORE_EXCEEDS_MAX',
        message: `Max allowed: Anomaly ${k.max_anomaly_pts}, Explanation ${k.max_explanation_pts}.`,
      });
    }
    const classPts = k.selected_classification === k.correct_classification ? Number(k.max_classification_pts) : 0;

    const upd = await pool.query(
      `UPDATE r3_answers
          SET classification_pts = $2,
              anomaly_pts = $3,
              explanation_pts = $4,
              judge_comment = $5,
              reviewed_by_judge_id = $6,
              auto_match_status = 'VERIFIED',
              updated_at = NOW()
        WHERE id = $1
        RETURNING *`,
      [
        req.params.answerId,
        classPts,
        req.body.anomalyPts,
        req.body.explanationPts,
        (req.body.judgeComment || 'Verified by Judge').trim(),
        req.auth!.userId,
      ]
    );
    await recomputeRound3Totals(req.auth!.userId);
    res.json({ answer: upd.rows[0] });
  } catch (err) {
    next(err);
  }
});

// ==========================================
// ROUND 3 OVERHAUL: THE AVENGERS INTELLIGENCE BUREAU
// ==========================================
round3Router.get('/bureau/workspace', authMiddleware, requireActiveTeam(), async (req, res, next) => {
  try {
    const out = await getRound3BureauWorkspace({
      teamId: req.auth!.teamId!,
      userId: req.auth!.userId,
    });
    res.json(out);
  } catch (err) {
    next(err);
  }
});

round3Router.get(
  '/bureau/assets/:evidenceCode',
  authMiddleware,
  requireApiOnboarding(),
  async (req, res, next) => {
    try {
      const code = String(req.params.evidenceCode || '').trim();
      const asset = await getForensicVisualAsset(code, { requesterRole: req.auth?.role });
      const etag = `"${asset.sha256}"`;
      res.setHeader('ETag', etag);
      res.setHeader('Content-Type', asset.mimeType);
      res.setHeader('Cache-Control', 'private, max-age=120');
      res.setHeader('X-Evidence-SHA256', asset.sha256);
      res.setHeader('X-Evidence-Dimensions', `${asset.width}x${asset.height}`);
      if (req.headers['if-none-match'] === etag) {
        return res.status(304).end();
      }
      res.send(asset.buffer);
    } catch (err) {
      next(err);
    }
  }
);

const bureauSaveSchema = z.object({
  expectedVersion: z.number().int().min(1),
  data: z.any(),
}).strict();

round3Router.put(
  '/bureau/workspace/:section',
  authMiddleware,
  requireActiveTeam(),
  validateBody(bureauSaveSchema),
  async (req, res, next) => {
    try {
      const section = String(req.params.section || '') as SharedSectionKey;
      const out = await saveRound3WorkspaceSection({
        teamId: req.auth!.teamId!,
        userId: req.auth!.userId,
        section,
        expectedVersion: req.body.expectedVersion,
        data: req.body.data,
        serverReceivedAt: new Date(),
      });
      res.json(out);
    } catch (err) {
      next(err);
    }
  }
);

const bureauSubmitSchema = z.object({
  confirmSubmission: z.boolean(),
}).strict();

round3Router.post(
  '/bureau/submit',
  authMiddleware,
  requireActiveTeam(),
  validateBody(bureauSubmitSchema),
  async (req, res, next) => {
    try {
      const idempotencyKey = (req.headers['idempotency-key'] as string | undefined) || undefined;
      const out = await submitRound3BureauFinal({
        teamId: req.auth!.teamId!,
        userId: req.auth!.userId,
        confirmSubmission: req.body.confirmSubmission,
        idempotencyKey,
        serverReceivedAt: new Date(),
      });
      res.status(out.replayed ? 200 : 201).json(out);
    } catch (err) {
      next(err);
    }
  }
);

const bureauAskSchema = z.object({
  caseNumber: z.number().int().min(1).max(5),
  question: z.string().min(2).max(1200),
}).strict();

round3Router.post(
  '/bureau/assistant/ask',
  authMiddleware,
  requireActiveTeam(),
  validateBody(bureauAskSchema),
  async (req, res, next) => {
    try {
      const out = await askParticipantPrivateAssistant({
        teamId: req.auth!.teamId!,
        userId: req.auth!.userId,
        caseNumber: req.body.caseNumber,
        question: req.body.question,
      });
      res.status(201).json(out);
    } catch (err) {
      next(err);
    }
  }
);

round3Router.get('/judge/bureau/submissions', authMiddleware, requireRole(['JUDGE']), async (_req, res, next) => {
  try {
    const out = await getRound3BureauJudgeSubmissions();
    res.json(out);
  } catch (err) {
    next(err);
  }
});

round3Router.get('/judge/bureau/submissions/:submissionId', authMiddleware, requireRole(['JUDGE']), async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.submissionId);
    if (!idCheck.success) return res.status(400).json({ error: 'INVALID_SUBMISSION_ID' });
    const out = await getRound3BureauJudgeDetail(idCheck.data);
    res.json(out);
  } catch (err) {
    next(err);
  }
});

const judgeBureauScoreSchema = z.object({
  expectedJudgeVersion: z.number().int().min(1),
  freeTextScores: z.record(z.string(), z.number().min(0).max(25)),
  judgeComments: z.string().max(2500).default(''),
  overrideReason: z.string().max(1000).optional(),
}).strict();

round3Router.post('/judge/bureau/submissions/:submissionId/score', authMiddleware, requireRole(['JUDGE']), validateBody(judgeBureauScoreSchema), async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.submissionId);
    if (!idCheck.success) return res.status(400).json({ error: 'INVALID_SUBMISSION_ID' });
    const saved = await saveRound3BureauJudgeScore({
      submissionId: idCheck.data,
      judgeUserId: req.auth!.userId,
      expectedJudgeVersion: req.body.expectedJudgeVersion,
      freeTextScores: req.body.freeTextScores,
      judgeComments: req.body.judgeComments,
      overrideReason: req.body.overrideReason,
    });
    res.json({ submission: saved });
  } catch (err) {
    next(err);
  }
});
