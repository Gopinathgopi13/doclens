import { setTimeout as sleep } from 'node:timers/promises';
import { loadEnv, workerEnvSchema } from '../config/env.js';
import { checkDatabase, createPool } from '../db/pool.js';
import { createPrismaClient } from '../db/prisma.js';
import { createLogger } from '../infrastructure/logger.js';
import { onShutdown, runMain } from '../lib/process.js';
import { embeddingProviderFromEnv } from '../config/providers.js';
import { extractPdfIsolated } from '../modules/ingestion/pdf/run-pdf-task.js';
import { processJob } from '../modules/ingestion/processor.js';
import { createJobQueue } from '../modules/ingestion/queue.js';
import { claimWithReembedSweep, runWorkerLoop } from '../modules/ingestion/worker-loop.js';

/**
 * Ingestion worker process (own container, database role doclens_worker).
 * Claims jobs, extracts PDFs in isolated threads, chunks, embeds and publishes atomically.
 * Shutdown: stop claiming, let in-flight jobs finish within SHUTDOWN_TIMEOUT_MS, then cancel
 * them; cancelled jobs are released back to the queue (or reclaimed after their lease).
 */
runMain('worker', async () => {
  const env = loadEnv(workerEnvSchema);
  const logger = createLogger({ level: env.LOG_LEVEL, service: 'worker' });
  // Each job holds at most one transaction at a time, plus heartbeats.
  const pool = createPool(
    env.DATABASE_URL,
    logger,
    'doclens-worker',
    env.WORKER_CONCURRENCY * 2 + 2,
  );
  const prisma = createPrismaClient(pool);

  if (!(await checkDatabase(pool))) {
    await pool.end();
    throw new Error('Database unavailable at worker startup');
  }

  const stopClaiming = new AbortController();
  const cancelJobs = new AbortController();
  let loop: Promise<void> = Promise.resolve();
  onShutdown(logger, env.SHUTDOWN_TIMEOUT_MS, async () => {
    stopClaiming.abort();
    const drained = await Promise.race([
      loop.then(() => true),
      sleep(Math.max(1_000, env.SHUTDOWN_TIMEOUT_MS - 5_000)).then(() => false),
    ]);
    if (!drained) {
      cancelJobs.abort();
      await loop;
    }
    await prisma.$disconnect();
    await pool.end();
  });

  const provider = embeddingProviderFromEnv(env, {
    timeoutMs: env.EMBEDDING_TIMEOUT_MS,
    maxRetries: env.EMBEDDING_MAX_RETRIES,
  });
  if (!provider) {
    logger.warn('No embedding API key is set: ingestion is disabled and documents stay queued');
    loop = sleep(2 ** 31 - 1, undefined, { signal: stopClaiming.signal }).catch(() => undefined);
    return;
  }

  const queue = createJobQueue(prisma, { leaseSeconds: env.JOB_LEASE_SECONDS });
  const deps = {
    queue,
    provider,
    logger,
    extract: (bytes: Uint8Array, signal: AbortSignal) =>
      extractPdfIsolated(
        bytes,
        {
          maxPages: env.DOC_MAX_PAGES,
          timeoutMs: env.PDF_EXTRACT_TIMEOUT_MS,
          memoryMb: env.PDF_THREAD_MEMORY_MB,
        },
        signal,
      ),
    config: {
      maxAttempts: env.JOB_MAX_ATTEMPTS,
      heartbeatMs: Math.floor((env.JOB_LEASE_SECONDS * 1000) / 3),
      jobTimeoutMs: env.JOB_TIMEOUT_MS,
      backoffBaseMs: env.JOB_BACKOFF_BASE_MS,
      backoffCapMs: env.JOB_BACKOFF_CAP_MS,
      embeddingBatchSize: env.EMBEDDING_BATCH_SIZE,
      embeddingConcurrency: env.EMBEDDING_CONCURRENCY,
    },
  };

  logger.info(
    { concurrency: env.WORKER_CONCURRENCY, model: provider.model, dimensions: provider.dimensions },
    'ingestion worker started',
  );
  loop = runWorkerLoop({
    claim: claimWithReembedSweep(queue, {
      model: provider.model,
      dimensions: provider.dimensions,
      intervalMs: env.REEMBED_SWEEP_INTERVAL_MS,
      batch: 50,
      logger,
    }),
    process: (job) => processJob(job, deps, cancelJobs.signal),
    concurrency: env.WORKER_CONCURRENCY,
    pollIntervalMs: env.WORKER_POLL_INTERVAL_MS,
    stop: stopClaiming.signal,
    logger,
  });
});
