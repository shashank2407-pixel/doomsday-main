import { Router } from 'express';
import { z } from 'zod';
import { authMiddleware } from '../middleware/authMiddleware';
import { requireActiveTeam } from '../middleware/rbacMiddleware';
import { createRateLimiter } from '../middleware/rateLimitMiddleware';
import { validateBody } from '../middleware/validateMiddleware';
import { getTeamRound2Session, handleRound2ChatMessage, unlockRound2HintCard } from '../services/round2Service';

export const round2Router = Router();

const chatCooldownLimiter = createRateLimiter({
  name: 'r2_chat',
  capacity: 2,
  refillPerSec: 0.35, // ~1 message every ~3s per squad
  keyBy: 'authUser',
});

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
