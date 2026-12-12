import { Router } from 'express';
import { z } from 'zod';
import { authMiddleware } from '../middleware/authMiddleware';
import { requireActiveTeam } from '../middleware/rbacMiddleware';
import { createRateLimiter } from '../middleware/rateLimitMiddleware';
import { validateBody } from '../middleware/validateMiddleware';
import { getTeamRound2Session, handleRound2ChatMessage, unlockRound2HintCard } from '../services/round2Service';
import {
  finalSubmitRound2Run,
  getRound2Workspace,
  sendChallengeBreachChat,
  unlockChallengeBreachHint,
} from '../services/round2OverhaulService';

export const round2Router = Router();

const chatCooldownLimiter = createRateLimiter({
  name: 'r2_chat',
  capacity: 6,
  refillPerSec: 1, // HTTP flood backstop; per-squad AI cooldown & single-flight lock enforced inside round2Service
  keyBy: 'authUser',
});

const breachFloodLimiter = createRateLimiter({
  name: 'r2_interrogate',
  capacity: 25,
  refillPerSec: 2, // Allows active breach iterations while blocking HTTP floods; per-squad cooldown enforced in service
  keyBy: 'authUser',
});

// ==========================================
// COHORT/HEAT GATEWAY COMPATIBILITY ROUTES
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
// ROUND 2: 6-PHRASE LIVE ULTRON BREACH (CONTINUOUS 30M)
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

const breachChatSchema = z.object({
  message: z.string().min(1).max(500),
}).strict();

round2Router.post(
  '/challenges/:order/breach-chat',
  authMiddleware,
  requireActiveTeam(),
  breachFloodLimiter,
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
      });
      res.json({ workspace });
    } catch (err) {
      next(err);
    }
  }
);
