import { Router } from 'express';
import { z } from 'zod';
import { authMiddleware } from '../middleware/authMiddleware';
import { requireActiveTeam, requireRole } from '../middleware/rbacMiddleware';
import { createRateLimiter } from '../middleware/rateLimitMiddleware';
import { validateBody } from '../middleware/validateMiddleware';
import { getTeamRound2Session, handleRound2ChatMessage, unlockRound2HintCard } from '../services/round2Service';
import {
  finalSubmitRound2Run,
  getRound2JudgeEntries,
  getRound2JudgeEntryDetail,
  getRound2Workspace,
  interrogateChallengeAi,
  saveRound2JudgeEvaluation,
  sendChallengeBreachChat,
  submitChallengeAnswer,
  submitChallengeDecision,
  unlockChallengeBreachHint,
} from '../services/round2OverhaulService';

export const round2Router = Router();

const chatCooldownLimiter = createRateLimiter({
  name: 'r2_chat',
  capacity: 6,
  refillPerSec: 1, // HTTP flood backstop; per-squad AI cooldown & single-flight lock enforced inside round2Service
  keyBy: 'authUser',
});

const interrogateFloodLimiter = createRateLimiter({
  name: 'r2_interrogate',
  capacity: 25,
  refillPerSec: 2, // Allows legitimate analytical interrogation sequences while blocking HTTP floods; per-squad cooldown enforced in service
  keyBy: 'authUser',
});

// ==========================================
// LEGACY BATCH/HEAT COMPATIBILITY ROUTES
// ==========================================
round2Router.get('/session', authMiddleware, requireActiveTeam(), async (req, res, next) => {
  try {
    const data = await getTeamRound2Session(req.auth!.teamId!);
    res.json({ data });
  } catch (err) {
    next(err);
  }
});

const chatSchema = z.object({
  message: z.string().min(1).max(400),
}).strict();

round2Router.post('/chat', authMiddleware, requireActiveTeam(), chatCooldownLimiter, validateBody(chatSchema), async (req, res, next) => {
  try {
    const reply = await handleRound2ChatMessage({
      teamId: req.auth!.teamId!,
      userId: req.auth!.userId,
      message: req.body.message,
    });
    res.json(reply);
  } catch (err) {
    next(err);
  }
});

round2Router.post('/hint', authMiddleware, requireActiveTeam(), async (req, res, next) => {
  try {
    const hint = await unlockRound2HintCard(req.auth!.teamId!, req.auth!.userId);
    res.json(hint);
  } catch (err) {
    next(err);
  }
});

// ==========================================
// ROUND 2 OVERHAUL: MULTI-STAGE STRATEGIC GAUNTLET (PARTICIPANTS)
// ==========================================
round2Router.get('/workspace', authMiddleware, requireActiveTeam(), async (req, res, next) => {
  try {
    const data = await getRound2Workspace({
      teamId: req.auth!.teamId!,
      userId: req.auth!.userId,
    });
    res.json(data);
  } catch (err) {
    next(err);
  }
});

const decisionSchema = z.object({
  selectedStrategyId: z.string().min(1).max(100),
  initialHypothesis: z.string().min(15).max(4000),
}).strict();

round2Router.post(
  '/challenges/:order/decision',
  authMiddleware,
  requireActiveTeam(),
  validateBody(decisionSchema),
  async (req, res, next) => {
    try {
      const challengeOrder = Number(req.params.order);
      if (!Number.isInteger(challengeOrder) || challengeOrder < 1 || challengeOrder > 6) {
        return res.status(400).json({ error: 'INVALID_CHALLENGE_ORDER' });
      }
      const out = await submitChallengeDecision({
        teamId: req.auth!.teamId!,
        userId: req.auth!.userId,
        challengeOrder,
        selectedStrategyId: req.body.selectedStrategyId,
        initialHypothesis: req.body.initialHypothesis,
      });
      res.json(out);
    } catch (err) {
      next(err);
    }
  }
);

const interrogateSchema = z.object({
  message: z.string().min(1).max(1200),
}).strict();

round2Router.post(
  '/challenges/:order/interrogate',
  authMiddleware,
  requireActiveTeam(),
  interrogateFloodLimiter,
  validateBody(interrogateSchema),
  async (req, res, next) => {
    try {
      const challengeOrder = Number(req.params.order);
      if (!Number.isInteger(challengeOrder) || challengeOrder < 1 || challengeOrder > 6) {
        return res.status(400).json({ error: 'INVALID_CHALLENGE_ORDER' });
      }
      const out = await interrogateChallengeAi({
        teamId: req.auth!.teamId!,
        userId: req.auth!.userId,
        challengeOrder,
        message: req.body.message,
      });
      res.json(out);
    } catch (err) {
      next(err);
    }
  }
);

const challengeSubmitSchema = z.object({
  selectedStrategyId: z.string().min(1).max(100),
  initialHypothesis: z.string().max(4000).optional(),
  postRevealRevision: z.string().max(4000).default(''),
  finalJustification: z.string().min(25).max(8000),
}).strict();

round2Router.post(
  '/challenges/:order/submit',
  authMiddleware,
  requireActiveTeam(),
  validateBody(challengeSubmitSchema),
  async (req, res, next) => {
    try {
      const challengeOrder = Number(req.params.order);
      if (!Number.isInteger(challengeOrder) || challengeOrder < 1 || challengeOrder > 6) {
        return res.status(400).json({ error: 'INVALID_CHALLENGE_ORDER' });
      }
      const out = await submitChallengeAnswer({
        teamId: req.auth!.teamId!,
        userId: req.auth!.userId,
        challengeOrder,
        selectedStrategyId: req.body.selectedStrategyId,
        initialHypothesis: req.body.initialHypothesis,
        postRevealRevision: req.body.postRevealRevision,
        finalJustification: req.body.finalJustification,
      });
      res.json(out);
    } catch (err) {
      next(err);
    }
  }
);

const breachChatSchema = z.object({
  message: z.string().min(1).max(500),
}).strict();

round2Router.post(
  '/challenges/:order/breach-chat',
  authMiddleware,
  requireActiveTeam(),
  interrogateFloodLimiter,
  validateBody(breachChatSchema),
  async (req, res, next) => {
    try {
      const challengeOrder = Number(req.params.order);
      if (!Number.isInteger(challengeOrder) || challengeOrder < 1 || challengeOrder > 6) {
        return res.status(400).json({ error: 'INVALID_CHALLENGE_ORDER' });
      }
      const out = await sendChallengeBreachChat({
        teamId: req.auth!.teamId!,
        userId: req.auth!.userId,
        challengeOrder,
        message: req.body.message,
      });
      res.json(out);
    } catch (err) {
      next(err);
    }
  }
);

round2Router.post(
  '/challenges/:order/breach-hint',
  authMiddleware,
  requireActiveTeam(),
  async (req, res, next) => {
    try {
      const challengeOrder = Number(req.params.order);
      if (!Number.isInteger(challengeOrder) || challengeOrder < 1 || challengeOrder > 6) {
        return res.status(400).json({ error: 'INVALID_CHALLENGE_ORDER' });
      }
      const out = await unlockChallengeBreachHint({
        teamId: req.auth!.teamId!,
        userId: req.auth!.userId,
        challengeOrder,
      });
      res.json(out);
    } catch (err) {
      next(err);
    }
  }
);

const finalSubmitR2Schema = z.object({
  confirmSubmission: z.boolean(),
  finalReviewNotes: z.string().max(3000).optional(),
}).strict();

round2Router.post(
  '/final-submit',
  authMiddleware,
  requireActiveTeam(),
  validateBody(finalSubmitR2Schema),
  async (req, res, next) => {
    try {
      const workspace = await finalSubmitRound2Run({
        teamId: req.auth!.teamId!,
        userId: req.auth!.userId,
        confirmSubmission: req.body.confirmSubmission,
        finalReviewNotes: req.body.finalReviewNotes,
      });
      res.json({ workspace });
    } catch (err) {
      next(err);
    }
  }
);

// ==========================================
// JUDGE CONSOLE: ROUND 2 SUBMISSION & EVALUATION
// ==========================================
round2Router.get('/judge/entries', authMiddleware, requireRole(['JUDGE']), async (req, res, next) => {
  try {
    const out = await getRound2JudgeEntries(req.auth!.userId);
    res.json(out);
  } catch (err) {
    next(err);
  }
});

round2Router.get('/judge/entries/:runId', authMiddleware, requireRole(['JUDGE']), async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.runId);
    if (!idCheck.success) return res.status(400).json({ error: 'INVALID_RUN_ID' });
    const out = await getRound2JudgeEntryDetail(idCheck.data, req.auth!.userId);
    res.json(out);
  } catch (err) {
    next(err);
  }
});

const judgeScoreR2Schema = z.object({
  runId: z.string().uuid(),
  perChallengeScores: z.record(z.string(), z.number().min(0).max(100)),
  judgeComments: z.string().max(2500).default(''),
  tieBreakerNote: z.string().max(1000).optional(),
  finalize: z.boolean().default(true),
  overrideReason: z.string().max(1000).optional(),
}).strict();

round2Router.post('/judge/scores', authMiddleware, requireRole(['JUDGE']), validateBody(judgeScoreR2Schema), async (req, res, next) => {
  try {
    const evaluation = await saveRound2JudgeEvaluation({
      runId: req.body.runId,
      judgeUserId: req.auth!.userId,
      perChallengeScores: req.body.perChallengeScores,
      judgeComments: req.body.judgeComments,
      tieBreakerNote: req.body.tieBreakerNote,
      finalize: req.body.finalize,
      overrideReason: req.body.overrideReason,
    });
    res.json({ evaluation });
  } catch (err) {
    next(err);
  }
});
