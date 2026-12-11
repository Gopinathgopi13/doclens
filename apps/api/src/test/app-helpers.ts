import { Writable } from 'node:stream';
import type pg from 'pg';
import { createApp, type AppConfig } from '../app.js';
import { checkDatabase } from '../db/pool.js';
import { createPrismaClient } from '../db/prisma.js';
import { createLogger } from '../infrastructure/logger.js';
import { createAuthRepository } from '../modules/auth/auth.repository.js';
import { createAuthService } from '../modules/auth/auth.service.js';
import { sessionCookieConfig } from '../modules/auth/session-cookie.js';
import {
  createDocumentsService,
  type DocumentLimits,
  type InspectPdf,
} from '../modules/documents/documents.service.js';
import { inspectPdfIsolated } from '../modules/ingestion/pdf/run-pdf-task.js';

export const TEST_LIMITS: DocumentLimits = {
  maxBytes: 2 * 1024 * 1024,
  maxPages: 20,
  maxDocuments: 20,
  maxStoredBytes: 50 * 1024 * 1024,
};

export const WEB_ORIGIN = 'http://localhost:3000';

export function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    webOrigin: WEB_ORIGIN,
    trustProxyHops: 0,
    sessionCookie: sessionCookieConfig(WEB_ORIGIN),
    authRateLimit: { windowMs: 60_000, perIp: 1_000, loginFailuresPerEmail: 1_000 },
    maxUploadBytes: TEST_LIMITS.maxBytes,
    uploadIdleTimeoutMs: 30_000,
    uploadDeadlineMs: 120_000,
    uploadConcurrency: 16,
    uploadsPerUserPerWindow: 1_000,
    ...overrides,
  };
}

/** Real app wired to the database as the restricted runtime role; logs are captured. */
export function buildIntegrationApp(
  appPool: pg.Pool,
  overrides: Partial<AppConfig> = {},
  limits: DocumentLimits = TEST_LIMITS,
  inspectPdf: InspectPdf = (bytes) =>
    inspectPdfIsolated(bytes, { maxPages: limits.maxPages, timeoutMs: 15_000, memoryMb: 256 }),
) {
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
    documentsService: createDocumentsService({
      prisma,
      limits,
      inspectPdf,
    }),
    config: testConfig({ maxUploadBytes: limits.maxBytes, ...overrides }),
  });
  return { app, prisma, logLines };
}
