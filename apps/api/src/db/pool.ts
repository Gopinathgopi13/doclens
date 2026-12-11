import pg from 'pg';
import type { Logger } from '../infrastructure/logger.js';

export function createPool(
  connectionString: string,
  logger: Logger,
  applicationName: string,
  max = 10,
) {
  const pool = new pg.Pool({
    connectionString,
    application_name: applicationName,
    max,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    // Server-side bound on any single statement; callers needing longer must opt in explicitly.
    statement_timeout: 15_000,
  });
  // An idle client can fail (e.g. database restart). Without this listener the process
  // would crash; the pool discards the client and reconnects on next checkout.
  pool.on('error', (error: Error & { code?: string }) => {
    logger.warn({ errorName: error.name, errorCode: error.code }, 'idle database client error');
  });
  return pool;
}

/** Cheap connectivity probe used by readiness and worker heartbeats. Never throws. */
export async function checkDatabase(pool: pg.Pool, timeoutMs = 2_000): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      resolve(false);
    }, timeoutMs);
  });
  const probe = pool.query('SELECT 1').then(
    () => true,
    () => false,
  );
  try {
    return await Promise.race([probe, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
