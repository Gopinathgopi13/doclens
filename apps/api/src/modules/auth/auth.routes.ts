import { loginRequestSchema, signupRequestSchema, type AuthUserResponse } from '@doclens/contracts';
import { Router, type Response } from 'express';
import type { UserRecord } from './auth.repository.js';
import { authenticatedUser, requireAuth } from './auth.middleware.js';
import type { AuthService, IssuedSession } from './auth.service.js';
import { createAuthRateLimiters, type AuthRateLimitConfig } from './rate-limit.js';
import {
  clearSessionCookie,
  readSessionToken,
  setSessionCookie,
  type SessionCookieConfig,
} from './session-cookie.js';

export interface AuthRouterOptions {
  service: AuthService;
  cookie: SessionCookieConfig;
  rateLimit: AuthRateLimitConfig;
}

/** Public projection: never includes the password hash or any token. */
const toResponse = (user: UserRecord): AuthUserResponse => ({
  user: { id: user.id, email: user.email, createdAt: user.createdAt.toISOString() },
});

export function authRouter({ service, cookie, rateLimit }: AuthRouterOptions): Router {
  const router = Router();
  const limits = createAuthRateLimiters(rateLimit);

  const respondWithSession = (res: Response, status: number, session: IssuedSession) => {
    setSessionCookie(res, cookie, session.token, session.expiresAt);
    res.status(status).json(toResponse(session.user));
  };

  router.post('/signup', limits.perIp, async (req, res) => {
    const input = signupRequestSchema.parse(req.body);
    respondWithSession(res, 201, await service.signup(input, readSessionToken(req, cookie)));
  });

  router.post('/login', limits.perIp, limits.loginFailuresPerEmail, async (req, res) => {
    const input = loginRequestSchema.parse(req.body);
    respondWithSession(res, 200, await service.login(input, readSessionToken(req, cookie)));
  });

  // Idempotent: always clears the cookie, revokes the session if one was presented.
  router.post('/logout', async (req, res) => {
    await service.logout(readSessionToken(req, cookie));
    clearSessionCookie(res, cookie);
    res.status(204).end();
  });

  router.get('/me', requireAuth(service, cookie), (req, res) => {
    res.json(toResponse(authenticatedUser(req)));
  });

  return router;
}
