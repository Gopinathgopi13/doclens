import { Writable } from 'node:stream';
import type pg from 'pg';
import { createApp, type AppConfig } from '../app.js';
import { checkDatabase } from '../db/pool.js';
import { createPrismaClient, type PrismaClient } from '../db/prisma.js';
import { createConversationsService } from '../modules/conversations/conversations.service.js';
import type { RagDeps } from '../modules/rag/answer.js';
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
/** Model name recorded by the test-only deterministic embedding provider. */
export const TEST_EMBEDDING_MODEL = 'test-deterministic-embedding';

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
    ingestionAvailable: true,
    chat: { deadlineMs: 30_000, concurrency: 16, perUserPerWindow: 1_000 },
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
  /** Builds RAG dependencies on the app's Prisma client; omitted means "not configured". */
  rag?: (prisma: PrismaClient) => RagDeps,
) {
  const logLines: string[] = [];
  const logStream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      logLines.push(chunk.toString());
      callback();
    },
  });
  const prisma = createPrismaClient(appPool);
  const ragDeps = rag ? rag(prisma) : null;
  const logger = createLogger({ level: 'info', service: 'api' }, logStream);
  const app = createApp({
    logger,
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
    conversationsService: createConversationsService({
      prisma,
      rag: ragDeps,
      // Retrieval only uses versions embedded with the configured model: the provider's own.
      embeddingModel: ragDeps?.embeddings.model ?? TEST_EMBEDDING_MODEL,
      historyQuestions: 4,
      staleRequestMs: 60_000,
      logger,
    }),
    config: testConfig({ maxUploadBytes: limits.maxBytes, ...overrides }),
  });
  return { app, prisma, logLines };
}
