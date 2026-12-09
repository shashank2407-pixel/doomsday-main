import { Request, Response, NextFunction } from 'express';
import { env } from '../config/env';
import { UserRole } from './authMiddleware';
import { writeAuditLog } from '../services/shared/auditService';

export function requireRole(allowedRoles: UserRole[]) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!req.auth) {
      return res.status(401).json({ error: 'AUTH_REQUIRED', message: 'Authentication required.' });
    }
    if (!allowedRoles.includes(req.auth.role)) {
      await writeAuditLog({
        actorUserId: req.auth.userId,
        actorRole: req.auth.role,
        actionType: 'UNAUTHORIZED_ACCESS_ATTEMPT',
        targetEntity: 'ENDPOINT',
        targetId: `${req.method} ${req.originalUrl}`,
        ipAddress: req.ip,
        details: { allowedRoles },
      }).catch(() => {});
      return res.status(403).json({ error: 'FORBIDDEN', message: 'Insufficient permissions.' });
    }
    return next();
  };
}

export function requireApiOnboarding() {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.auth) {
      return res.status(401).json({ error: 'AUTH_REQUIRED', message: 'Authentication required.' });
    }
    if (req.auth.role === 'TEAM' && !req.auth.apiOnboardingCompleted) {
      return res.status(403).json({
        error: 'API_ONBOARDING_REQUIRED',
        message: 'Mandatory Google Gemini 2.5 API key verification required before accessing event features.',
      });
    }
    return next();
  };
}

export function requireActiveTeam(options?: { allowMultiverse?: boolean; finalistsOnly?: boolean }) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.auth || req.auth.role !== 'TEAM' || !req.auth.teamId) {
      return res.status(403).json({ error: 'TEAM_ONLY', message: 'Squad account required.' });
    }
    if (!req.auth.apiOnboardingCompleted) {
      return res.status(403).json({
        error: 'API_ONBOARDING_REQUIRED',
        message: 'Mandatory Google Gemini 2.5 API key verification required before accessing event features.',
      });
    }
    let allowedStatuses = ['ACTIVE', 'FINALIST'];
    if (options?.finalistsOnly) {
      allowedStatuses = ['FINALIST'];
    } else if (options?.allowMultiverse) {
      allowedStatuses = ['ACTIVE', 'FINALIST', 'ELIMINATED_MULTIVERSE'];
    }
    if (!req.auth.teamStatus || !allowedStatuses.includes(req.auth.teamStatus)) {
      return res.status(403).json({
        error: 'TEAM_NOT_ELIGIBLE',
        message: `Your squad status (${req.auth.teamStatus ?? 'UNKNOWN'}) is not eligible for this action.`,
      });
    }
    return next();
  };
}

export function requireRound1ImageCapability() {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.auth || req.auth.role !== 'TEAM' || !req.auth.teamId) {
      return res.status(403).json({ error: 'TEAM_ONLY', message: 'Squad account required.' });
    }
    if (!req.auth.apiOnboardingCompleted) {
      return res.status(403).json({
        error: 'API_ONBOARDING_REQUIRED',
        message: 'Mandatory Google Gemini 2.5 API key verification required before accessing event features.',
      });
    }
    if (!req.auth.teamStatus || !['ACTIVE', 'FINALIST'].includes(req.auth.teamStatus)) {
      return res.status(403).json({
        error: 'TEAM_NOT_ELIGIBLE',
        message: `Your squad status (${req.auth.teamStatus ?? 'UNKNOWN'}) is not eligible for Round 1.`,
      });
    }
    if (!req.auth.imageGenerationVerified) {
      return res.status(403).json({
        error: 'R1_IMAGE_CAPABILITY_UNVERIFIED',
        message: `Round 1 requires verified image generation access on "${env.GEMINI_IMAGE_MODEL}". Re-verify your existing key or submit an updated Gemini API key with Nano Banana image output enabled.`,
        details: {
          requiredImageModel: env.GEMINI_IMAGE_MODEL,
          lastImageErrorCode: req.auth.imageGenerationErrorCode,
        },
      });
    }
    return next();
  };
}
