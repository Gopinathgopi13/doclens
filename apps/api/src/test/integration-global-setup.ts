import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { provisionRuntimeRoles } from '../db/provision-roles.js';

declare module 'vitest' {
  export interface ProvidedContext {
    migrationDatabaseUrl: string;
    appDatabaseUrl: string;
    workerDatabaseUrl: string;
  }
}

const IMAGE = 'pgvector/pgvector:1.0.0-pg18';
const TEST_DATABASE = 'doclens_it';
const API_DIR = fileURLToPath(new URL('../..', import.meta.url));

function withDatabase(url: string, database: string, credentials?: [string, string]): string {
  const next = new URL(url);
  next.pathname = `/${database}`;
  if (credentials) {
    next.username = credentials[0];
    next.password = encodeURIComponent(credentials[1]);
  }
  return next.toString();
}

async function waitForPostgres(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 2_000 });
    client.on('error', () => undefined);
    try {
      await client.connect();
      await client.query('SELECT 1');
      await client.end();
      return;
    } catch {
      await client.end().catch(() => undefined);
      if (Date.now() > deadline) throw new Error('Test PostgreSQL container did not become ready');
      await sleep(500);
    }
  }
}

/**
 * Default: start a private, throwaway pgvector container on a random loopback port. The
 * official image only listens on TCP after initialization, so a successful TCP query means
 * the final server is up. The container is removed in teardown.
 */
async function startContainer(): Promise<{ url: string; stop: () => void }> {
  const password = randomBytes(18).toString('hex');
  const id = execFileSync(
    'docker',
    [
      'run',
      '-d',
      '--rm',
      '--label',
      'doclens.test=integration',
      '-e',
      `POSTGRES_PASSWORD=${password}`,
      '-p',
      '127.0.0.1::5432',
      IMAGE,
    ],
    { encoding: 'utf8' },
  ).trim();
  const stop = () => {
    execFileSync('docker', ['rm', '-f', id], { stdio: 'ignore' });
  };
  try {
    const mapping = execFileSync('docker', ['port', id, '5432/tcp'], { encoding: 'utf8' });
    const port = /:(\d+)\s*$/m.exec(mapping)?.[1];
    if (!port) throw new Error('Could not determine the test container port');
    const url = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;
    await waitForPostgres(url, 90_000);
    return { url, stop };
  } catch (error) {
    stop();
    throw error;
  }
}

/**
 * Opt-in external cluster (TEST_DATABASE_URL). Database roles are cluster-wide and these tests
 * reset the runtime role passwords, so two safeguards apply: an explicit acknowledgement and a
 * check that the cluster holds no databases other than the defaults and earlier test runs.
 */
async function assertDisposableCluster(url: string): Promise<void> {
  if (process.env.TEST_DATABASE_DISPOSABLE !== 'true') {
    throw new Error(
      'TEST_DATABASE_URL is set but TEST_DATABASE_DISPOSABLE=true is not. Integration tests reset ' +
        'cluster-wide role passwords; only point them at a throwaway cluster, or unset ' +
        'TEST_DATABASE_URL to let the tests start their own container.',
    );
  }
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query<{ datname: string }>(
      `SELECT datname FROM pg_database
       WHERE datname NOT IN ('postgres', 'template0', 'template1') AND datname NOT LIKE 'doclens\\_it%'`,
    );
    if (rows.length > 0) {
      throw new Error(
        `Refusing to run integration tests: the cluster contains other databases (${rows.map((r) => r.datname).join(', ')}).`,
      );
    }
  } finally {
    await client.end();
  }
}

/**
 * Creates a fresh database, applies all migrations with the real `prisma migrate deploy`
 * and gives the runtime roles throwaway passwords.
 */
export default async function setup(project: TestProject): Promise<() => void> {
  let adminUrl = process.env.TEST_DATABASE_URL;
  let teardown: () => void = () => {
    // nothing to clean up for an external cluster
  };
  if (adminUrl) {
    await assertDisposableCluster(adminUrl);
  } else {
    const container = await startContainer();
    adminUrl = container.url;
    teardown = container.stop;
  }

  try {
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      await admin.query(`DROP DATABASE IF EXISTS ${TEST_DATABASE} WITH (FORCE)`);
      await admin.query(`CREATE DATABASE ${TEST_DATABASE}`);
    } finally {
      await admin.end();
    }

    const migrationUrl = withDatabase(adminUrl, TEST_DATABASE);
    const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
    execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
      cwd: API_DIR,
      env: { ...process.env, MIGRATION_DATABASE_URL: migrationUrl },
      stdio: 'pipe',
    });

    const passwords = {
      doclens_app: randomBytes(24).toString('hex'),
      doclens_worker: randomBytes(24).toString('hex'),
    };
    await provisionRuntimeRoles(migrationUrl, passwords);

    project.provide('migrationDatabaseUrl', migrationUrl);
    project.provide(
      'appDatabaseUrl',
      withDatabase(adminUrl, TEST_DATABASE, ['doclens_app', passwords.doclens_app]),
    );
    project.provide(
      'workerDatabaseUrl',
      withDatabase(adminUrl, TEST_DATABASE, ['doclens_worker', passwords.doclens_worker]),
    );
  } catch (error) {
    teardown();
    throw error;
  }
  return teardown;
}
