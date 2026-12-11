import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { loadEnv, migrateEnvSchema } from '../config/env.js';
import { createLogger } from '../infrastructure/logger.js';
import { runMain } from '../lib/process.js';

/** Runtime roles created (NOLOGIN) by the migrations; this step enables their logins. */
export const RUNTIME_ROLES = ['doclens_app', 'doclens_worker'] as const;
export type RuntimeRole = (typeof RUNTIME_ROLES)[number];

const SCRAM_ITERATIONS = 4096; // PostgreSQL's default scram_iterations

/**
 * Builds a PostgreSQL SCRAM-SHA-256 password verifier (RFC 5802/7677) client-side, so the
 * plaintext password never reaches the server and cannot appear in server logs, statement
 * statistics or error reports. Passwords are restricted to printable ASCII (see env schema),
 * for which SASLprep is the identity, so the verifier matches what PostgreSQL would compute.
 */
export function scramSha256Verifier(password: string, salt = randomBytes(16)): string {
  const salted = pbkdf2Sync(password, salt, SCRAM_ITERATIONS, 32, 'sha256');
  const clientKey = createHmac('sha256', salted).update('Client Key').digest();
  const storedKey = createHash('sha256').update(clientKey).digest();
  const serverKey = createHmac('sha256', salted).update('Server Key').digest();
  return `SCRAM-SHA-256$${String(SCRAM_ITERATIONS)}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`;
}

/**
 * Sets LOGIN and the password verifier of each runtime role. Runs as the migration role right
 * after `prisma migrate deploy`. Passwords come from the environment, never from migrations
 * or Git, and are never logged.
 *
 * ALTER ROLE cannot take bind parameters, so the statement is built server-side with
 * format('%I', '%L'), which quotes the identifier and literal safely. Statement logging is
 * disabled for the transaction as defense in depth (requires the superuser migration role).
 */
export async function provisionRuntimeRoles(
  connectionString: string,
  passwords: Readonly<Record<RuntimeRole, string>>,
): Promise<void> {
  const client = new pg.Client({
    connectionString,
    application_name: 'doclens-provision',
    connectionTimeoutMillis: 10_000,
  });
  client.on('error', () => undefined);
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL log_statement = 'none'");
    await client.query("SET LOCAL log_min_error_statement = 'panic'");
    for (const role of RUNTIME_ROLES) {
      const { rows } = await client.query<{ statement: string }>(
        "SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L', $1::text, $2::text) AS statement",
        [role, scramSha256Verifier(passwords[role])],
      );
      const statement = rows[0]?.statement;
      if (statement === undefined) throw new Error(`Could not build ALTER ROLE for ${role}`);
      await client.query(statement);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    // The statement (which carries the verifier) is never part of the message.
    throw new Error(
      `Provisioning runtime roles failed (${(error as { code?: string }).code ?? 'unknown'})`,
      { cause: error },
    );
  } finally {
    await client.end();
  }
}

// Entry point when executed directly (node dist/db/provision-roles.js).
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runMain('migrate', async () => {
    const env = loadEnv(migrateEnvSchema);
    const logger = createLogger({ level: env.LOG_LEVEL, service: 'migrate' });
    await provisionRuntimeRoles(env.MIGRATION_DATABASE_URL, {
      doclens_app: env.APP_DB_PASSWORD,
      doclens_worker: env.WORKER_DB_PASSWORD,
    });
    logger.info({ roles: RUNTIME_ROLES }, 'runtime database roles provisioned');
  });
}
