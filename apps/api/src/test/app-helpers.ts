import { Writable } from 'node:stream';
import type pg from 'pg';
import { createApp, type AppConfig } from '../app.js';
import { checkDatabase } from '../db/pool.js';
import { createPrismaClient } from '../db/prisma.js';
import { createLogger } from '../infrastructure/logger.js';
import { createAuthRepository } from '../modules/auth/auth.repository.js';
import { createAuthService } from '../modules/auth/auth.service.js';
import { sessionCookieConfig } from '../modules/auth/session-cookie.js';

export const WEB_ORIGIN = 'http://localhost:3000';

export function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    webOrigin: WEB_ORIGIN,
    trustProxyHops: 0,
    sessionCookie: sessionCookieConfig(WEB_ORIGIN),
    authRateLimit: { windowMs: 60_000, perIp: 1_000, loginFailuresPerEmail: 1_000 },
    ...overrides,
  };
}

/** Real app wired to the database as the restricted runtime role; logs are captured. */
export function buildIntegrationApp(appPool: pg.Pool, overrides: Partial<AppConfig> = {}) {
  const logLines: string[] = [];
  const logStream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      logLines.push(chunk.toString());
      callback();
    },
  });
  const prisma = createPrismaClient(appPool);
  const app = createApp({
    logger: createLogger({ level: 'info', service: 'api' }, logStream),
    checkDatabase: () => checkDatabase(appPool),
    isShuttingDown: () => false,
    authService: createAuthService({
      repository: createAuthRepository(prisma),
      sessionTtlSeconds: 3_600,
    }),
    config: testConfig(overrides),
  });
  return { app, prisma, logLines };
}
