import { parseCookie } from 'cookie';
import type { CookieOptions, Request, Response } from 'express';

export interface SessionCookieConfig {
  name: string;
  secure: boolean;
}

/**
 * Over HTTPS the cookie uses the __Host- prefix, which browsers only accept with Secure,
 * Path=/ and no Domain: it cannot be set by sibling subdomains or over plain HTTP.
 */
export function sessionCookieConfig(webOrigin: string): SessionCookieConfig {
  const secure = new URL(webOrigin).protocol === 'https:';
  return {
    name: secure ? '__Host-doclens_session' : 'doclens_session',
    secure,
  };
}

function baseOptions(config: SessionCookieConfig): CookieOptions {
  // Lax still blocks the cookie on cross-site subresource/POST requests; the Origin check
  // is the primary CSRF control.
  return { httpOnly: true, secure: config.secure, sameSite: 'lax', path: '/' };
}

export function readSessionToken(req: Request, config: SessionCookieConfig): string | undefined {
  const header = req.headers.cookie;
  return header ? parseCookie(header)[config.name] : undefined;
}

export function setSessionCookie(
  res: Response,
  config: SessionCookieConfig,
  token: string,
  expiresAt: Date,
) {
  res.cookie(config.name, token, { ...baseOptions(config), expires: expiresAt });
}

export function clearSessionCookie(res: Response, config: SessionCookieConfig) {
  res.clearCookie(config.name, baseOptions(config));
}
