import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { pool } from '../db/pool';
import { createRateLimiter } from './rateLimitMiddleware';

const authUserFloodLimiter = createRateLimiter({
  name: 'auth_user_flood',
  capacity: 120,
  refillPerSec: 15,
  keyBy: 'authUser',
});

export type UserRole = 'TEAM' | 'JUDGE' | 'ADMIN' | 'SUPER_ADMIN';

export interface AuthContext {
  userId: string;
  username: string;
  displayName: string;
  role: UserRole;
  teamId: string | null;
  teamCode: string | null;
  teamName: string | null;
  teamStatus: string | null;
  apiOnboardingCompleted: boolean;
  apiKeyStatus: 'NOT_SUBMITTED' | 'FAILED' | 'VERIFIED';
  apiKeyVerifiedAt: string | null;
  apiKeyUpdatedAt: string | null;
  apiKeyReplacementCount: number;
  imageGenerationVerified: boolean;
  imageGenerationModel: string | null;
  imageGenerationVerifiedAt: string | null;
  imageGenerationErrorCode: string | null;
  csrfToken: string;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
      requestId?: string;
    }
  }
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

const MAX_SESSION_CACHE = 2000;
const SESSION_CACHE_TTL_MS = 4000;
const sessionCache = new Map<string, { auth: AuthContext; expiresAtMs: number; sessionExpMs: number }>();
const inFlightSessions = new Map<string, Promise<AuthContext | { error: string; message: string }>>();
let sessionCacheGeneration = 0;

export function clearSessionCache(tokenHash?: string) {
  if (tokenHash) {
    sessionCache.delete(tokenHash);
    inFlightSessions.delete(tokenHash);
  } else {
    sessionCacheGeneration += 1;
    sessionCache.clear();
    inFlightSessions.clear();
  }
}

async function resolveSessionAuth(tokenHash: string): Promise<AuthContext | { error: string; message: string }> {
  const gen = sessionCacheGeneration;
  const loader = (async (): Promise<AuthContext | { error: string; message: string }> => {
    const { rows } = await pool.query(
      `SELECT s.user_id, s.csrf_token, s.session_epoch, s.expires_at,
              u.*,
              t.team_code, t.team_name, t.status AS team_status,
              e.session_epoch AS global_epoch
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         LEFT JOIN teams t ON t.id = u.team_id
         CROSS JOIN event_state e
        WHERE s.token_hash = $1
          AND s.revoked_at IS NULL
          AND s.expires_at > NOW()
          AND e.id = 1`,
      [tokenHash]
    );

    if (rows.length === 0) {
      sessionCache.delete(tokenHash);
      return { error: 'SESSION_INVALID', message: 'Session expired or revoked.' };
    }

    const row = rows[0];
    if (!row.is_active || row.session_epoch !== row.global_epoch) {
      sessionCache.delete(tokenHash);
      return { error: 'SESSION_REVOKED', message: 'Account disabled or session revoked.' };
    }

    const authCtx: AuthContext = {
      userId: row.user_id,
      username: row.username,
      displayName: row.display_name,
      role: row.role_code,
      teamId: row.team_id,
      teamCode: row.team_code,
      teamName: row.team_name,
      teamStatus: row.team_status,
      apiOnboardingCompleted: Boolean(row.api_onboarding_completed),
      apiKeyStatus: row.api_key_status ?? 'NOT_SUBMITTED',
      apiKeyVerifiedAt: row.api_key_verified_at ?? null,
      apiKeyUpdatedAt: row.api_key_updated_at ?? null,
      apiKeyReplacementCount: Number(row.api_key_replacement_count ?? 0),
      imageGenerationVerified: Boolean(row.gemini_image_verified),
      imageGenerationModel: (row.gemini_image_model as string | null) ?? null,
      imageGenerationVerifiedAt: row.gemini_image_verified_at ?? null,
      imageGenerationErrorCode: (row.gemini_image_error_code as string | null) ?? null,
      csrfToken: row.csrf_token,
    };

    if (sessionCacheGeneration === gen) {
      if (sessionCache.size >= MAX_SESSION_CACHE) {
        const oldest = sessionCache.keys().next().value;
        if (oldest) sessionCache.delete(oldest);
      }
      sessionCache.set(tokenHash, {
        auth: authCtx,
        expiresAtMs: Date.now() + SESSION_CACHE_TTL_MS,
        sessionExpMs: new Date(row.expires_at).getTime(),
      });
    }
    return authCtx;
  })().finally(() => {
    if (inFlightSessions.get(tokenHash) === loader) {
      inFlightSessions.delete(tokenHash);
    }
  });

  inFlightSessions.set(tokenHash, loader);
  return loader;
}

export async function authMiddleware(req: Request, res: Response, next: NextFunction) {
  try {
    const rawToken = req.cookies?.od_session;
    if (!rawToken || typeof rawToken !== 'string') {
      return res.status(401).json({ error: 'AUTH_REQUIRED', message: 'Please log in.' });
    }

    const tokenHash = hashSessionToken(rawToken);
    const now = Date.now();
    const cached = sessionCache.get(tokenHash);

    let authCtx: AuthContext | null = null;
    if (cached && now < cached.expiresAtMs && now < cached.sessionExpMs) {
      authCtx = cached.auth;
    } else {
      const pending = inFlightSessions.get(tokenHash) ?? resolveSessionAuth(tokenHash);
      const resolved = await pending;
      if ('error' in resolved) {
        return res.status(401).json(resolved);
      }
      authCtx = resolved;
    }

    req.auth = authCtx;

    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const headerToken = req.headers['x-csrf-token'];
      if (typeof headerToken !== 'string' || headerToken !== req.auth.csrfToken) {
        return res.status(403).json({ error: 'CSRF_INVALID', message: 'Missing or invalid CSRF token.' });
      }
    }

    return authUserFloodLimiter(req, res, next);
  } catch (err) {
    return next(err);
  }
}
