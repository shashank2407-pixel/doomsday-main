import { Router } from 'express';
import { z } from 'zod';
import { authMiddleware } from '../middleware/authMiddleware';
import { createRateLimiter } from '../middleware/rateLimitMiddleware';
import { requireRole } from '../middleware/rbacMiddleware';
import { validateBody } from '../middleware/validateMiddleware';
import {
  getParticipantOnboardingStatus,
  reverifyParticipantImageCapability,
  submitAndVerifyParticipantGeminiKey,
} from '../services/shared/geminiOnboardingService';

export const onboardingRouter = Router();

const verifyRateLimiter = createRateLimiter({
  name: 'gemini_onboarding_verify',
  capacity: 10,
  refillPerSec: 0.25, // up to 10 quick tries, then 1 every 4s — prevents abuse without locking participants out
  keyBy: 'authUser',
});

onboardingRouter.get(
  '/gemini-status',
  authMiddleware,
  requireRole(['TEAM']),
  async (req, res, next) => {
    try {
      const status = await getParticipantOnboardingStatus(req.auth!.userId);
      res.json(status);
    } catch (err) {
      next(err);
    }
  }
);

const submitGeminiKeySchema = z.object({
  apiKey: z.string().max(512),
  requireImageCapability: z.boolean().optional(),
}).strict();

onboardingRouter.post(
  '/gemini-key',
  authMiddleware,
  requireRole(['TEAM']),
  verifyRateLimiter,
  validateBody(submitGeminiKeySchema),
  async (req, res, next) => {
    try {
      const result = await submitAndVerifyParticipantGeminiKey({
        userId: req.auth!.userId,
        role: req.auth!.role,
        rawApiKey: req.body.apiKey,
        requireImageCapability: Boolean(req.body.requireImageCapability),
        ipAddress: req.ip,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

onboardingRouter.post(
  '/gemini-verify-image',
  authMiddleware,
  requireRole(['TEAM']),
  verifyRateLimiter,
  async (req, res, next) => {
    try {
      const result = await reverifyParticipantImageCapability({
        userId: req.auth!.userId,
        role: req.auth!.role,
        ipAddress: req.ip,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);
