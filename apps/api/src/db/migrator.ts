import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

/** Same relative location from src/db (tsx) and dist/db (compiled). */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../drizzle', import.meta.url));

// Arbitrary constant identifying the DocLens migration lock in pg_advisory_lock's key space.
export const MIGRATION_LOCK_KEY = 0x0d0c1e25;

const LOCK_NOT_AVAILABLE = '55P03';

export class MigrationLockTimeoutError extends Error {
  constructor(timeoutMs: number, options?: ErrorOptions) {
    super(`Timed out after ${timeoutMs} ms waiting for the migration lock`, options);
    this.name = 'MigrationLockTimeoutError';
  }
}

export interface MigrationOptions {
  /** Upper bound on waiting for another runner to release the lock. */
  lockTimeoutMs?: number;
  connectionTimeoutMs?: number;
}

/**
 * Applies pending migrations. A session-level advisory lock serializes concurrent runners
 * (e.g. two deploys starting at once) so migrations never execute twice in parallel. Waiting
 * for that lock is bounded so a stuck runner fails the next one loudly instead of hanging it.
 */
export async function runMigrations(
  connectionString: string,
  { lockTimeoutMs = 120_000, connectionTimeoutMs = 10_000 }: MigrationOptions = {},
): Promise<void> {
  const client = new pg.Client({
    connectionString,
    application_name: 'doclens-migrate',
    connectionTimeoutMillis: connectionTimeoutMs,
  });
  // A dropped connection also rejects the in-flight query, which is what surfaces the
  // failure; this listener only prevents an unhandled 'error' event from crashing first.
  client.on('error', () => undefined);
  await client.connect();
  try {
    // lock_timeout applies to advisory locks too. It is reset before migrating so DDL in
    // migrations is not subject to this bound.
    await client.query(`SET lock_timeout = ${String(Math.trunc(lockTimeoutMs))}`);
    try {
      await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    } catch (error) {
      if ((error as { code?: unknown }).code === LOCK_NOT_AVAILABLE) {
        throw new MigrationLockTimeoutError(lockTimeoutMs, { cause: error });
      }
      throw error;
    }
    await client.query('RESET lock_timeout');
    await migrate(drizzle({ client }), { migrationsFolder: MIGRATIONS_FOLDER });
  } finally {
    // Closing the session releases the advisory lock even if unlock is never reached.
    await client.end();
  }
}
