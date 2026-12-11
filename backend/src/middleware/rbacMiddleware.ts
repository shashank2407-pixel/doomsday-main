import { Request, Response, NextFunction } from 'express';
import { UserRole } from './authMiddleware';
import { writeAuditLog } from '../services/shared/auditService';
import { resolveCloudflareCredentials } from '../services/shared/cloudflareImageService';
import { resolveRound1ModelPolicy } from '../services/shared/geminiOnboardingService';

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

export function requireActiveTeam(options?: { allowMultiverse?: boolean; finalistsOnly?: boolean; allowChampion?: boolean; allowPostGameRead?: boolean }) {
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
    if (options?.allowPostGameRead) {
      allowedStatuses = ['ACTIVE', 'FINALIST', 'CHAMPION', 'ELIMINATED_MULTIVERSE'];
    } else if (options?.finalistsOnly) {
      allowedStatuses = options.allowChampion ? ['FINALIST', 'CHAMPION'] : ['FINALIST'];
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
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.auth || req.auth.role !== 'TEAM' || !req.auth.teamId) {
        return res.status(403).json({ error: 'TEAM_ONLY', message: 'Squad account required.' });
      }
      if (!req.auth.apiOnboardingCompleted) {
        return res.status(403).json({
          error: 'API_ONBOARDING_REQUIRED',
          message: 'Mandatory Google Gemini API key verification required before accessing event features.',
        });
      }
      if (!req.auth.teamStatus || !['ACTIVE', 'FINALIST'].includes(req.auth.teamStatus)) {
        return res.status(403).json({
          error: 'TEAM_NOT_ELIGIBLE',
          message: `Your squad status (${req.auth.teamStatus ?? 'UNKNOWN'}) is not eligible for Round 1.`,
        });
      }

      const policy = await resolveRound1ModelPolicy();
      if (policy.imageProvider === 'cloudflare') {
        return next();
      }
      if (policy.imageProvider === 'auto') {
        if (req.auth.imageGenerationVerified) {
          return next();
        }
        const cf = await resolveCloudflareCredentials();
        if (cf) {
          return next();
        }
      }

      const hasMatchingGeminiImage =
        Boolean(req.auth.imageGenerationVerified) &&
        Boolean(req.auth.imageGenerationModel) &&
        (policy.imageModelMode === 'STRICT'
          ? req.auth.imageGenerationModel === policy.requiredImageModel
          : policy.allowedImageModels.includes(req.auth.imageGenerationModel!));

      if (!hasMatchingGeminiImage) {
        return res.status(403).json({
          error: 'R1_IMAGE_CAPABILITY_UNVERIFIED',
          message: `Round 1 requires verified image generation access on "${policy.requiredImageModel}". Re-verify your existing key or submit an updated Gemini API key with Nano Banana image output enabled.`,
          details: {
            requiredImageModel: policy.requiredImageModel,
            allowedImageModels: policy.allowedImageModels,
            imageProvider: policy.imageProvider,
            lastImageErrorCode: req.auth.imageGenerationErrorCode,
          },
        });
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}
