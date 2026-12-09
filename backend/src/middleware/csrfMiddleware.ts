import { Request, Response, NextFunction } from 'express';
import { env } from '../config/env';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function csrfMiddleware(req: Request, res: Response, next: NextFunction) {
  if (SAFE_METHODS.has(req.method)) {
    return next();
  }
  const origin = req.headers.origin;
  if (origin && env.NODE_ENV === 'production' && origin !== env.FRONTEND_ORIGIN) {
    return res.status(403).json({ error: 'CSRF_ORIGIN_MISMATCH', message: 'Invalid request origin.' });
  }
  if (!req.auth) {
    return next();
  }
  const headerToken = req.headers['x-csrf-token'];
  if (typeof headerToken !== 'string' || headerToken !== req.auth.csrfToken) {
    return res.status(403).json({ error: 'CSRF_INVALID', message: 'Missing or invalid CSRF token.' });
  }
  return next();
}
