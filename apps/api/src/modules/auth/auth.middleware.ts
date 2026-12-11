import type { Request, RequestHandler } from 'express';
import { AppError } from '../../lib/errors.js';
import type { UserRecord } from './auth.repository.js';
import type { AuthService } from './auth.service.js';
import {
  clearSessionCookie,
  readSessionToken,
  type SessionCookieConfig,
} from './session-cookie.js';

/**
 * Resolves the session cookie to a user, or fails with 401. The owner id used for every
 * later data access comes from here, never from request input.
 */
export function requireAuth(service: AuthService, cookie: SessionCookieConfig): RequestHandler {
  return async (req, res, next) => {
    const token = readSessionToken(req, cookie);
    const user = await service.authenticate(token);
    if (!user) {
      // A presented but expired/revoked/malformed cookie is removed, so the browser stops
      // sending it (and the API stops looking it up) on every request.
      if (token !== undefined) clearSessionCookie(res, cookie);
      throw new AppError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    }
    req.auth = { user };
    next();
  };
}

/** For handlers mounted behind requireAuth. */
export function authenticatedUser(req: Request): UserRecord {
  if (!req.auth) throw new Error('authenticatedUser() used on a route without requireAuth');
  return req.auth.user;
}
