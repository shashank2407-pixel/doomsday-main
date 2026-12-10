import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';

export interface AppError extends Error {
  statusCode?: number;
  code?: string;
  details?: unknown;
  constraint?: string;
}

export function attachRequestId(req: Request, _res: Response, next: NextFunction) {
  req.requestId = crypto.randomUUID();
  next();
}

export function errorMiddleware(err: AppError, req: Request, res: Response, _next: NextFunction) {
  let statusCode = err.statusCode && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500;
  let errorCode = err.code ?? (statusCode === 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR');
  let message = err.message;

  // Map common PostgreSQL constraint/input errors to clean 4xx responses
  if (err.code === '23505') {
    statusCode = 409;
    errorCode = 'DUPLICATE_RECORD';
    message = 'A record with that unique username, code, or order already exists.';
  } else if (err.code === '23503') {
    statusCode = 400;
    errorCode = 'INVALID_REFERENCE';
    message = 'Referenced record does not exist.';
  } else if (err.code === '22P02') {
    statusCode = 400;
    errorCode = 'INVALID_ID_FORMAT';
    message = 'Invalid ID or parameter format.';
  }

  if (statusCode >= 500) {
    console.error(`[ERROR][${req.requestId ?? 'no-id'}] ${req.method} ${req.originalUrl}:`, err);
    // Preserve deliberate sanitized operational 502/503 messages (e.g., CLOUDFLARE_NOT_CONFIGURED, upstream errors),
    // while masking unexpected 500 internal crashes so stack/SQL details never leak.
    if (statusCode === 500 || !err.code) {
      message = 'An internal server error occurred.';
    }
  }

  const retryAfter = (err.details as any)?.retryAfterSeconds;
  if (statusCode === 429 && typeof retryAfter === 'number' && retryAfter > 0) {
    res.setHeader('Retry-After', String(retryAfter));
  }

  res.status(statusCode).json({
    error: errorCode,
    message,
    requestId: req.requestId,
    ...(err.details ? { details: err.details } : {}),
  });
}
