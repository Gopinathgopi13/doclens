import type { RequestHandler } from 'express';
import { AppError } from '../lib/errors.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF defense: every state-changing request (including signup and login) must carry an
 * Origin header equal to the web app's origin. Browsers always send Origin on cross-origin
 * and same-origin POST/PUT/PATCH/DELETE, and pages cannot forge it. Requests without Origin
 * (e.g. scripts) are rejected too: there is no non-browser client for unsafe methods.
 */
export function requireAllowedOrigin(allowedOrigin: string): RequestHandler {
  return (req, _res, next) => {
    if (SAFE_METHODS.has(req.method) || req.get('origin') === allowedOrigin) {
      next();
      return;
    }
    next(new AppError(403, 'FORBIDDEN', 'Request origin is not allowed.'));
  };
}
