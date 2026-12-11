import { readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createLogger } from '../infrastructure/logger.js';
import {
  MIGRATION_LOCK_KEY,
  MIGRATIONS_FOLDER,
  MigrationLockTimeoutError,
  runMigrations,
} from './migrator.js';
import { checkDatabase, createPool } from './pool.js';

/**
 * Runs against a real pgvector database. Set TEST_DATABASE_URL to a disposable database;
 * CI provides one as a service container. Skipped (and reported as skipped) otherwise.
 */
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('migrations against PostgreSQL + pgvector', () => {
  const pool = url
    ? createPool(url, createLogger({ level: 'silent', service: 'api' }), 'test')
    : undefined;

  afterAll(async () => {
    await pool?.end();
  });

  it('applies migrations idempotently, including concurrent runs', async () => {
    if (!url) return;
    await Promise.all([runMigrations(url), runMigrations(url)]);
    await runMigrations(url);
  });

  it('installs the pgvector extension with working vector distance', async () => {
    if (!pool) return;
    const ext = await pool.query<{ extversion: string }>(
      "SELECT extversion FROM pg_extension WHERE extname = 'vector'",
    );
    expect(ext.rowCount).toBe(1);
    const distance = await pool.query<{ d: number }>(
      "SELECT ('[1,0]'::vector <=> '[0,1]'::vector)::float8 AS d",
    );
    expect(distance.rows[0]?.d).toBeCloseTo(1);
  });

  it('reports the database as reachable', async () => {
    if (!pool) return;
    await expect(checkDatabase(pool)).resolves.toBe(true);
  });

  it('records each migration exactly once', async () => {
    if (!url) return;
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      const journal = JSON.parse(
        readFileSync(path.join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
      ) as { entries: unknown[] };
      const rows = await client.query('SELECT hash FROM drizzle.__drizzle_migrations');
      expect(rows.rowCount).toBe(journal.entries.length);
    } finally {
      await client.end();
    }
  });

  it('fails with a clear error instead of waiting forever for a held lock', async () => {
    if (!url) return;
    const holder = new pg.Client({ connectionString: url });
    await holder.connect();
    try {
      await holder.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
      await expect(runMigrations(url, { lockTimeoutMs: 200 })).rejects.toBeInstanceOf(
        MigrationLockTimeoutError,
      );
    } finally {
      await holder.end();
    }
  });
});
