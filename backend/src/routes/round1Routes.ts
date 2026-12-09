import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { authMiddleware } from '../middleware/authMiddleware';
import { requireActiveTeam, requireRole } from '../middleware/rbacMiddleware';
import { validateBody } from '../middleware/validateMiddleware';
import {
  getBlindRound1EntriesForJudge,
  getTeamRound1Submission,
  submitRound1JudgeScore,
  submitRound1Prompt,
} from '../services/round1Service';

export const round1Router = Router();

const submitSchema = z.object({
  promptText: z.string().min(1).max(2000),
}).strict();

round1Router.get('/submission', authMiddleware, requireActiveTeam(), async (req, res, next) => {
  try {
    const sub = await getTeamRound1Submission(req.auth!.teamId!);
    res.json({ submission: sub });
  } catch (err) {
    next(err);
  }
});

round1Router.post('/submission', authMiddleware, requireActiveTeam(), validateBody(submitSchema), async (req, res, next) => {
  try {
    const idempotencyKey = (req.headers['idempotency-key'] as string | undefined) || crypto.randomUUID();
    const result = await submitRound1Prompt({
      teamId: req.auth!.teamId!,
      userId: req.auth!.userId,
      promptText: req.body.promptText,
      idempotencyKey,
      clientIp: req.ip,
    });
    res.status(result.status).json(result);
  } catch (err) {
    next(err);
  }
});

// Blind Judge Portal routes
round1Router.get('/judge/entries', authMiddleware, requireRole(['JUDGE']), async (req, res, next) => {
  try {
    const data = await getBlindRound1EntriesForJudge(req.auth!.userId);
    res.json(data);
  } catch (err) {
    next(err);
  }
});

const judgeScoreSchema = z.object({
  submissionId: z.string().uuid(),
  scoreSubject: z.number().min(0).max(25),
  scoreComposition: z.number().min(0).max(20),
  scoreSpatial: z.number().min(0).max(20),
  scoreColorLighting: z.number().min(0).max(15),
  scoreBackground: z.number().min(0).max(10),
  scoreFineDetails: z.number().min(0).max(10),
  judgeNotes: z.string().max(600).optional(),
  lockScore: z.boolean().optional(),
}).strict();

round1Router.post('/judge/scores', authMiddleware, requireRole(['JUDGE']), validateBody(judgeScoreSchema), async (req, res, next) => {
  try {
    const saved = await submitRound1JudgeScore({
      ...req.body,
      judgeUserId: req.auth!.userId,
    });
    res.json({ score: saved });
  } catch (err) {
    next(err);
  }
});
