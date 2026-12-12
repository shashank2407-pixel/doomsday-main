import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { authMiddleware } from '../middleware/authMiddleware';
import { createRateLimiter } from '../middleware/rateLimitMiddleware';
import { requireActiveTeam, requireRole, requireRound1ImageCapability } from '../middleware/rbacMiddleware';
import { validateBody } from '../middleware/validateMiddleware';
import {
  getTeamRound1Submission,
  submitRound1JudgeScore,
  submitRound1Prompt,
} from '../services/round1Service';
import {
  analyzeRound1ExceptionalQueue,
  awardRound1BonusPoints,
  generateRound1ImageForTeam,
  getEnhancedRound1EntriesForJudge,
  getRound1Workspace,
  selectRound1GenerationForTeam,
  sendRound1AssistantChat,
  submitFinalRound1Selection,
  submitRound1SlotSelection,
} from '../services/round1OverhaulService';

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

// ==========================================
// ROUND 1 OVERHAUL: INTERACTIVE WORKSPACE, IMAGE GEN, AI COPILOT & FINAL SUBMIT
// ==========================================
const r1GenerateLimiter = createRateLimiter({
  name: 'r1_generate_image',
  capacity: 6,
  refillPerSec: 0.35,
  keyBy: 'authUser',
});

const r1ChatLimiter = createRateLimiter({
  name: 'r1_copilot_chat',
  capacity: 15,
  refillPerSec: 0.8,
  keyBy: 'authUser',
});

round1Router.get('/workspace', authMiddleware, requireRound1ImageCapability(), async (req, res, next) => {
  try {
    const page = Number(req.query.page || 1);
    const pageSize = Number(req.query.pageSize || 18);
    const slotNumber = req.query.slotNumber ? Number(req.query.slotNumber) : undefined;
    const workspace = await getRound1Workspace({
      teamId: req.auth!.teamId!,
      userId: req.auth!.userId,
      page,
      pageSize,
      slotNumber,
    });
    res.json(workspace);
  } catch (err) {
    next(err);
  }
});

const generateImageSchema = z.object({
  promptText: z.string().min(1).max(20000),
  slotNumber: z.number().int().min(1).max(6).optional(),
}).strict();

round1Router.post(
  '/generations',
  authMiddleware,
  requireRound1ImageCapability(),
  r1GenerateLimiter,
  validateBody(generateImageSchema),
  async (req, res, next) => {
    try {
      const idempotencyKey = req.header('Idempotency-Key') || req.header('x-idempotency-key') || '';
      const result = await generateRound1ImageForTeam({
        teamId: req.auth!.teamId!,
        userId: req.auth!.userId,
        promptText: req.body.promptText,
        slotNumber: req.body.slotNumber,
        idempotencyKey,
        clientIp: req.ip,
      });
      res.status(result.replayed ? 200 : 201).json(result);
    } catch (err) {
      next(err);
    }
  }
);

const slotSubmitSchema = z.object({
  generationId: z.string().uuid(),
}).strict();

round1Router.post(
  '/slots/:slotNumber/submit',
  authMiddleware,
  requireRound1ImageCapability(),
  validateBody(slotSubmitSchema),
  async (req, res, next) => {
    try {
      const slotNumber = Number(req.params.slotNumber);
      if (!Number.isInteger(slotNumber) || slotNumber < 1 || slotNumber > 6) {
        return res.status(400).json({ error: 'INVALID_SLOT_NUMBER' });
      }
      const slotSubmission = await submitRound1SlotSelection({
        teamId: req.auth!.teamId!,
        userId: req.auth!.userId,
        slotNumber,
        generationId: req.body.generationId,
        clientIp: req.ip,
      });
      res.status(201).json({ slotSubmission });
    } catch (err) {
      next(err);
    }
  }
);

round1Router.post(
  '/generations/:generationId/select',
  authMiddleware,
  requireRound1ImageCapability(),
  async (req, res, next) => {
    try {
      const generationId = String(req.params.generationId || '');
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(generationId)) {
        return res.status(400).json({ error: 'INVALID_GENERATION_ID' });
      }
      const out = await selectRound1GenerationForTeam({
        teamId: req.auth!.teamId!,
        userId: req.auth!.userId,
        generationId,
      });
      res.json(out);
    } catch (err) {
      next(err);
    }
  }
);

const finalSubmitSchema = z.object({
  generationId: z.string().uuid(),
  confirmSubmission: z.boolean(),
}).strict();

round1Router.post(
  '/final-submit',
  authMiddleware,
  requireRound1ImageCapability(),
  validateBody(finalSubmitSchema),
  async (req, res, next) => {
    try {
      const submission = await submitFinalRound1Selection({
        teamId: req.auth!.teamId!,
        userId: req.auth!.userId,
        generationId: req.body.generationId,
        confirmSubmission: req.body.confirmSubmission,
        clientIp: req.ip,
      });
      res.status(201).json({ submission });
    } catch (err) {
      next(err);
    }
  }
);

const chatSchema = z.object({
  message: z.string().min(1).max(2000),
  currentPrompt: z.string().max(20000).optional(),
  selectedGenerationId: z.string().uuid().nullable().optional(),
}).strict();

round1Router.post(
  '/chat',
  authMiddleware,
  requireRound1ImageCapability(),
  r1ChatLimiter,
  validateBody(chatSchema),
  async (req, res, next) => {
    try {
      const out = await sendRound1AssistantChat({
        teamId: req.auth!.teamId!,
        userId: req.auth!.userId,
        message: req.body.message,
        currentPrompt: req.body.currentPrompt,
        selectedGenerationId: req.body.selectedGenerationId,
      });
      res.status(201).json(out);
    } catch (err) {
      next(err);
    }
  }
);

// Blind Judge Portal routes
round1Router.get('/judge/entries', authMiddleware, requireRole(['JUDGE']), async (req, res, next) => {
  try {
    const data = await getEnhancedRound1EntriesForJudge(req.auth!.userId);
    res.json(data);
  } catch (err) {
    next(err);
  }
});

const judgeScoreSchema = z.object({
  submissionId: z.string().uuid(),
  slotNumber: z.number().int().min(0).max(6).optional(),
  scoreSubject: z.number().min(0).max(25),
  scoreComposition: z.number().min(0).max(20),
  scoreSpatial: z.number().min(0).max(20),
  scoreColorLighting: z.number().min(0).max(15),
  scoreBackground: z.number().min(0).max(10),
  scoreFineDetails: z.number().min(0).max(10),
  judgeNotes: z.string().max(1500).optional(),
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

const judgeBonusSchema = z.object({
  submissionId: z.string().uuid(),
  points: z.number().positive().max(50),
  reasonCode: z.enum([
    'EXCEPTIONAL_CREATIVITY',
    'FIRST_FINISHER_EXCELLENCE',
    'TIE_BREAKER_RESOLUTION',
    'CHALLENGE_MASTERY',
    'TECHNICAL_EXECUTION',
  ]),
  justification: z.string().min(10).max(1000),
  confirmAward: z.boolean(),
}).strict();

round1Router.post('/judge/bonus', authMiddleware, requireRole(['JUDGE']), validateBody(judgeBonusSchema), async (req, res, next) => {
  try {
    const out = await awardRound1BonusPoints({
      submissionId: req.body.submissionId,
      judgeUserId: req.auth!.userId,
      points: req.body.points,
      reasonCode: req.body.reasonCode,
      justification: req.body.justification,
      confirmAward: req.body.confirmAward,
    });
    res.status(201).json(out);
  } catch (err) {
    next(err);
  }
});

round1Router.post('/judge/analyze-exceptional', authMiddleware, requireRole(['JUDGE']), async (req, res, next) => {
  try {
    const out = await analyzeRound1ExceptionalQueue(req.auth!.userId);
    res.json(out);
  } catch (err) {
    next(err);
  }
});
