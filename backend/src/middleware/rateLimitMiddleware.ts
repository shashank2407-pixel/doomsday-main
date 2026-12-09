import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';

interface Bucket {
  tokens: number;
  lastRefillMs: number;
}

const MAX_BUCKET_ENTRIES = 10_000;
const buckets = new Map<string, Bucket>();

/**
 * NAT-safe token bucket limiter with bounded memory (evicts oldest entries if > 10,000 keys)
 * so flood scripts rotating headers/IPs cannot cause unbounded RAM growth.
 */
export function createRateLimiter(options: {
  name: string;
  capacity: number;
  refillPerSec: number;
  keyBy?: 'authUser' | 'ip' | 'sessionOrIp';
}) {
  return (req: Request, res: Response, next: NextFunction) => {
    let identity = req.ip ?? 'unknown-ip';
    if (options.keyBy === 'authUser') {
      identity = req.auth?.userId ?? req.ip ?? 'anon';
    } else if (options.keyBy === 'sessionOrIp') {
      const rawCookie = req.cookies?.od_session;
      identity =
        typeof rawCookie === 'string' && rawCookie.length > 0
          ? `sess:${crypto.createHash('sha256').update(rawCookie).digest('hex').slice(0, 16)}`
          : req.ip ?? 'unknown-ip';
    }
    const key = `${options.name}:${identity}`;
    const now = Date.now();

    let bucket = buckets.get(key);
    if (!bucket) {
      if (buckets.size >= MAX_BUCKET_ENTRIES) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey) buckets.delete(oldestKey);
      }
      bucket = { tokens: options.capacity, lastRefillMs: now };
      buckets.set(key, bucket);
    } else {
      const elapsedSec = (now - bucket.lastRefillMs) / 1000;
      bucket.tokens = Math.min(options.capacity, bucket.tokens + elapsedSec * options.refillPerSec);
      bucket.lastRefillMs = now;
    }

    if (bucket.tokens < 1) {
      const retryAfter = Math.max(1, Math.ceil((1 - bucket.tokens) / options.refillPerSec));
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({
        error: 'RATE_LIMITED',
        message: `Too many requests. Retry in ${retryAfter}s.`,
        retryAfter,
      });
    }

    bucket.tokens -= 1;
    return next();
  };
}
