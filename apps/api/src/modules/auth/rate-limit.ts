import { emailSchema } from '@doclens/contracts';
import type { Request, RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit, type AugmentedRequest } from 'express-rate-limit';
import { AppError } from '../../lib/errors.js';

export interface AuthRateLimitConfig {
  windowMs: number;
  perIp: number;
  loginFailuresPerEmail: number;
}

/*
 * In-memory, per-process counters (express-rate-limit MemoryStore). With N API instances the
 * effective limit is up to N times higher and counters reset on restart. Acceptable for the
 * single-instance deployment; a shared store (e.g. PostgreSQL) is needed before scaling out.
 * Client IP comes from req.ip, which honours only the configured number of trusted proxy hops
 * (TRUST_PROXY_HOPS), so spoofed leftmost X-Forwarded-For entries are ignored.
 */

function limiter(
  windowMs: number,
  limit: number,
  key: (req: Request) => string,
  skipSuccessfulRequests = false,
): RequestHandler {
  return rateLimit({
    windowMs,
    limit,
    skipSuccessfulRequests,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: key,
    handler: (req, res, next, options) => {
      // Time left in this client's window, not the full window length.
      const info = (req as AugmentedRequest)[options.requestPropertyName];
      const resetAt = info?.resetTime?.getTime() ?? Date.now() + windowMs;
      res.set('Retry-After', String(Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))));
      next(new AppError(429, 'RATE_LIMITED', 'Too many attempts. Please try again later.'));
    },
  });
}

const clientIpKey = (req: Request) => ipKeyGenerator(req.ip ?? 'unknown');

/**
 * Failed logins per (email, client IP). Keying on the email alone would let anyone lock a
 * victim out by failing logins for their address; with the IP in the key an attacker only
 * blocks their own attempts, while the per-IP limiter still caps total guessing.
 */
function emailAndIpKey(req: Request): string {
  const body: unknown = req.body;
  const raw = typeof body === 'object' && body !== null && 'email' in body ? body.email : undefined;
  const email = emailSchema.safeParse(raw);
  return `${email.success ? email.data : '-'}|${clientIpKey(req)}`;
}

export function createAuthRateLimiters(config: AuthRateLimitConfig) {
  return {
    perIp: limiter(config.windowMs, config.perIp, clientIpKey),
    loginFailuresPerEmail: limiter(
      config.windowMs,
      config.loginFailuresPerEmail,
      emailAndIpKey,
      true,
    ),
  };
}
