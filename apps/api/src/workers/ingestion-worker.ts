import { setTimeout as sleep } from 'node:timers/promises';
import { loadEnv, workerEnvSchema } from '../config/env.js';
import { checkDatabase, createPool } from '../db/pool.js';
import { createLogger } from '../infrastructure/logger.js';
import { onShutdown, runMain } from '../lib/process.js';

/**
 * Document-processing worker entry point, deployed as its own container from the API image.
 *
 * Phase 2 scope is process lifecycle only: validated config, database connectivity, a
 * heartbeat that reports connectivity changes, and graceful shutdown. It does NOT process
 * documents yet. Leased, fenced job claiming (docs/03 "Upload and replace") replaces the
 * heartbeat loop in Phase 4.
 */
runMain('worker', async () => {
  const env = loadEnv(workerEnvSchema);
  const logger = createLogger({ level: env.LOG_LEVEL, service: 'worker' });
  const pool = createPool(env.DATABASE_URL, logger, 'doclens-worker');

  if (!(await checkDatabase(pool))) {
    await pool.end();
    throw new Error('Database unavailable at worker startup');
  }

  const stop = new AbortController();
  let loop: Promise<void> = Promise.resolve();
  onShutdown(logger, env.SHUTDOWN_TIMEOUT_MS, async () => {
    stop.abort();
    await loop;
    await pool.end();
  });

  logger.info('worker started (no job processing in this phase)');
  loop = (async () => {
    let healthy = true;
    while (!stop.signal.aborted) {
      try {
        await sleep(env.WORKER_HEARTBEAT_INTERVAL_MS, undefined, { signal: stop.signal });
      } catch {
        break; // aborted by shutdown
      }
      const ok = await checkDatabase(pool);
      if (ok !== healthy) {
        healthy = ok;
        if (ok) logger.info('database connectivity restored');
        else logger.warn('database unreachable');
      }
    }
  })();
});
