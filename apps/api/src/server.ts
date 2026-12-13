import { once } from 'node:events';
import { createApp } from './app.js';
import { apiEnvSchema, loadEnv } from './config/env.js';
import { checkDatabase, createPool } from './db/pool.js';
import { createPrismaClient } from './db/prisma.js';
import { createLogger } from './infrastructure/logger.js';
import { onShutdown, runMain } from './lib/process.js';
import { createAuthRepository } from './modules/auth/auth.repository.js';
import { createAuthService } from './modules/auth/auth.service.js';
import { createDocumentsService } from './modules/documents/documents.service.js';
import { inspectPdfIsolated } from './modules/ingestion/pdf/run-pdf-task.js';
import { createSemaphore } from './lib/semaphore.js';
import { createConversationsService } from './modules/conversations/conversations.service.js';
import { createOpenAIEmbeddingProvider } from './modules/ingestion/embeddings/openai.js';
import { createOpenAIGenerationProvider } from './modules/rag/generation/openai.js';
import { sessionCookieConfig } from './modules/auth/session-cookie.js';

runMain('api', async () => {
  const env = loadEnv(apiEnvSchema);
  const logger = createLogger({ level: env.LOG_LEVEL, service: 'api' });
  const pool = createPool(env.DATABASE_URL, logger, 'doclens-api');
  const prisma = createPrismaClient(pool);

  // Each inspection is a parsing thread with its own heap: bound how many run at once.
  const inspections = createSemaphore(env.PDF_INSPECT_CONCURRENCY);
  // Question answering needs both a key and an explicitly configured generation model.
  const rag =
    env.OPENAI_API_KEY && env.GENERATION_MODEL
      ? {
          prisma,
          embeddings: createOpenAIEmbeddingProvider({
            apiKey: env.OPENAI_API_KEY,
            baseUrl: env.OPENAI_BASE_URL,
            model: env.EMBEDDING_MODEL,
            dimensions: env.EMBEDDING_DIMENSIONS,
            timeoutMs: env.QUERY_EMBEDDING_TIMEOUT_MS,
            maxRetries: 1,
          }),
          generation: createOpenAIGenerationProvider({
            apiKey: env.OPENAI_API_KEY,
            baseUrl: env.OPENAI_BASE_URL,
            model: env.GENERATION_MODEL,
            timeoutMs: env.GENERATION_TIMEOUT_MS,
            maxRetries: env.GENERATION_MAX_RETRIES,
            maxOutputTokens: env.GENERATION_MAX_OUTPUT_TOKENS,
            ...(env.GENERATION_TEMPERATURE === 'omit'
              ? {}
              : { temperature: env.GENERATION_TEMPERATURE }),
          }),
          config: {
            candidatesPerList: env.RAG_CANDIDATES_PER_LIST,
            maxEvidenceChunks: env.RAG_MAX_EVIDENCE_CHUNKS,
            maxEvidenceTokens: env.RAG_MAX_EVIDENCE_TOKENS,
          },
        }
      : null;
  if (!rag)
    logger.warn('OPENAI_API_KEY or GENERATION_MODEL is not set: question answering is disabled');

  let shuttingDown = false;
  const app = createApp({
    logger,
    checkDatabase: () => checkDatabase(pool),
    isShuttingDown: () => shuttingDown,
    authService: createAuthService({
      repository: createAuthRepository(prisma),
      sessionTtlSeconds: env.SESSION_TTL_HOURS * 3_600,
    }),
    documentsService: createDocumentsService({
      prisma,
      limits: {
        maxBytes: env.DOC_MAX_BYTES,
        maxPages: env.DOC_MAX_PAGES,
        maxDocuments: env.DOC_MAX_PER_ACCOUNT,
        maxStoredBytes: env.DOC_MAX_ACCOUNT_BYTES,
      },
      inspectPdf: (bytes) =>
        inspections.run(() =>
          inspectPdfIsolated(bytes, {
            maxPages: env.DOC_MAX_PAGES,
            timeoutMs: env.PDF_INSPECT_TIMEOUT_MS,
            memoryMb: env.PDF_INSPECT_MEMORY_MB,
          }),
        ),
    }),
    conversationsService: createConversationsService({
      prisma,
      rag,
      embeddingModel: env.EMBEDDING_MODEL,
      historyQuestions: env.CHAT_HISTORY_QUESTIONS,
      staleRequestMs: env.CHAT_DEADLINE_MS * 2,
      logger,
    }),
    config: {
      webOrigin: env.WEB_ORIGIN,
      trustProxyHops: env.TRUST_PROXY_HOPS,
      sessionCookie: sessionCookieConfig(env.WEB_ORIGIN),
      authRateLimit: {
        windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
        perIp: env.AUTH_RATE_LIMIT_PER_IP,
        loginFailuresPerEmail: env.AUTH_LOGIN_FAILURES_PER_EMAIL,
      },
      maxUploadBytes: env.DOC_MAX_BYTES,
      uploadIdleTimeoutMs: env.DOC_UPLOAD_IDLE_TIMEOUT_MS,
      uploadDeadlineMs: env.DOC_UPLOAD_DEADLINE_MS,
      uploadConcurrency: env.DOC_UPLOAD_CONCURRENCY,
      uploadsPerUserPerWindow: env.DOC_UPLOADS_PER_USER,
      // Same variable the worker requires to process anything (see ingestion-worker.ts).
      ingestionAvailable: Boolean(env.OPENAI_API_KEY),
      chat: {
        deadlineMs: env.CHAT_DEADLINE_MS,
        concurrency: env.CHAT_CONCURRENCY,
        perUserPerWindow: env.CHAT_REQUESTS_PER_USER,
      },
    },
  });

  const server = app.listen(env.PORT);
  // Node's own per-request bound sits above the upload deadline so the API answers first.
  server.requestTimeout = env.DOC_UPLOAD_DEADLINE_MS + 60_000;
  try {
    // Rejects on a listen 'error' (e.g. EADDRINUSE) so runMain reports it as a startup failure.
    await once(server, 'listening');
  } catch (error) {
    await prisma.$disconnect();
    await pool.end();
    throw error;
  }
  logger.info({ port: env.PORT }, 'api listening');

  onShutdown(logger, env.SHUTDOWN_TIMEOUT_MS, async () => {
    shuttingDown = true;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    await prisma.$disconnect();
    await pool.end();
  });
});
