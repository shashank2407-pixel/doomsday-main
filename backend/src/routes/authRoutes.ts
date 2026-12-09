import { Router } from 'express';
import { z } from 'zod';
import { authMiddleware } from '../middleware/authMiddleware';
import { createRateLimiter } from '../middleware/rateLimitMiddleware';
import { validateBody } from '../middleware/validateMiddleware';
import { loginWithPassword, logoutSession } from '../services/shared/authService';
import { env } from '../config/env';

export const authRouter = Router();

const loginSchema = z.object({
  username: z.string().min(2).max(64),
  password: z.string().min(1).max(128),
}).strict();

const loginBackstopLimiter = createRateLimiter({
  name: 'login_ip',
  capacity: 1200,
  refillPerSec: 40,
  keyBy: 'ip',
});

authRouter.post('/login', loginBackstopLimiter, validateBody(loginSchema), async (req, res, next) => {
  try {
    const result = await loginWithPassword({
      username: req.body.username,
      password: req.body.password,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });

    res.cookie('od_session', result.rawToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.NODE_ENV === 'production' && env.FRONTEND_ORIGIN.startsWith('https://'),
      maxAge: 12 * 60 * 60 * 1000,
      path: '/',
    });

    res.json({
      user: result.user,
      csrfToken: result.csrfToken,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/logout', authMiddleware, async (req, res, next) => {
  try {
    await logoutSession(req.cookies?.od_session, req.auth?.userId, req.auth?.role);
    res.clearCookie('od_session', { path: '/' });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', authMiddleware, (req, res) => {
  res.json({
    user: {
      userId: req.auth!.userId,
      username: req.auth!.username,
      displayName: req.auth!.displayName,
      role: req.auth!.role,
      teamId: req.auth!.teamId,
      teamCode: req.auth!.teamCode,
      teamName: req.auth!.teamName,
      teamStatus: req.auth!.teamStatus,
      apiOnboardingCompleted: req.auth!.apiOnboardingCompleted,
      apiKeyStatus: req.auth!.apiKeyStatus,
      apiKeyVerifiedAt: req.auth!.apiKeyVerifiedAt,
      apiKeyUpdatedAt: req.auth!.apiKeyUpdatedAt,
      apiKeyReplacementCount: req.auth!.apiKeyReplacementCount,
      imageGenerationVerified: req.auth!.imageGenerationVerified,
      imageGenerationModel: req.auth!.imageGenerationModel,
      imageGenerationVerifiedAt: req.auth!.imageGenerationVerifiedAt,
      imageGenerationErrorCode: req.auth!.imageGenerationErrorCode,
    },
    csrfToken: req.auth!.csrfToken,
  });
});
