import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { inject } from 'vitest';

/** Pool connected as a given role of the integration database. */
/** `statementTimeoutMs` mirrors the production pool's server-side bound (db/pool.ts). */
export function poolFor(
  role: 'migration' | 'app' | 'worker',
  max = 4,
  statementTimeoutMs?: number,
): pg.Pool {
  const url = {
    migration: inject('migrationDatabaseUrl'),
    app: inject('appDatabaseUrl'),
    worker: inject('workerDatabaseUrl'),
  }[role];
  return new pg.Pool({
    connectionString: url,
    max,
    ...(statementTimeoutMs === undefined ? {} : { statement_timeout: statementTimeoutMs }),
  });
}

/** Runs `work` in a transaction with the RLS owner context set transaction-locally. */
export async function asOwner<T>(
  pool: pg.Pool,
  ownerId: string | null,
  work: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (ownerId !== null) {
      await client.query("SELECT set_config('app.current_owner_id', $1, true)", [ownerId]);
    }
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export const uniqueEmail = (label = 'user') =>
  `${label}-${randomBytes(6).toString('hex')}@example.test`;

/** Creates a user through the same SECURITY DEFINER function the API uses. */
export async function createUser(appPool: pg.Pool, label = 'user'): Promise<string> {
  const { rows } = await appPool.query<{ id: string }>('SELECT id FROM auth_create_user($1, $2)', [
    uniqueEmail(label),
    `$argon2id$v=19$m=19456,t=2,p=1$${randomUUID()}$placeholderhash`,
  ]);
  const id = rows[0]?.id;
  if (!id) throw new Error('user not created');
  return id;
}

export const ZERO_VECTOR = `[${Array.from({ length: 1536 }, () => '0').join(',')}]`;

export interface OwnedGraph {
  documentId: string;
  versionId: string;
  chunkId: string;
  conversationId: string;
  messageId: string;
}

/**
 * Fixture: one row in every owner-scoped table for `ownerId`, inserted by the migration role
 * (superuser, not subject to RLS). Access checks then run as the restricted roles.
 */
export async function createOwnedGraph(admin: pg.Pool, ownerId: string): Promise<OwnedGraph> {
  const one = async (sql: string, params: unknown[]) => {
    const { rows } = await admin.query<{ id: string }>(sql, params);
    const id = rows[0]?.id;
    if (!id) throw new Error(`no id returned: ${sql}`);
    return id;
  };
  const documentId = await one(
    "INSERT INTO documents (owner_id, title) VALUES ($1, 'Policy') RETURNING id",
    [ownerId],
  );
  const versionId = await one(
    `INSERT INTO document_versions
       (owner_id, document_id, version_no, filename, sha256, mime, byte_size, original_bytes, status, page_count,
        embedding_model, embedding_dimensions)
     VALUES ($1, $2, 1, 'policy.pdf', $3, 'application/pdf', 4, '\\x25504446', 'ready', 1, 'fixture-model', 1536) RETURNING id`,
    [ownerId, documentId, randomBytes(32)],
  );
  await admin.query('UPDATE documents SET active_version_id = $1 WHERE id = $2', [
    versionId,
    documentId,
  ]);
  await admin.query(
    "INSERT INTO ingestion_jobs (owner_id, document_id, version_id, status) VALUES ($1, $2, $3, 'succeeded')",
    [ownerId, documentId, versionId],
  );
  const chunkId = await one(
    `INSERT INTO document_chunks (owner_id, document_id, version_id, page_number, ordinal, text, embedding)
     VALUES ($1, $2, $3, 1, 0, 'Inpatient expenses are covered up to the annual limit.', $4) RETURNING id`,
    [ownerId, documentId, versionId, ZERO_VECTOR],
  );
  const conversationId = await one(
    "INSERT INTO conversations (owner_id, title) VALUES ($1, 'Coverage') RETURNING id",
    [ownerId],
  );
  await admin.query(
    'INSERT INTO conversation_documents (owner_id, conversation_id, document_id) VALUES ($1, $2, $3)',
    [ownerId, conversationId, documentId],
  );
  const messageId = await one(
    "INSERT INTO messages (owner_id, conversation_id, role, answer_status, content) VALUES ($1, $2, 'assistant', 'answered', 'Covered [1].') RETURNING id",
    [ownerId, conversationId],
  );
  await admin.query(
    'INSERT INTO message_sources (owner_id, message_id, version_id, chunk_id) VALUES ($1, $2, $3, $4)',
    [ownerId, messageId, versionId, chunkId],
  );
  await admin.query(
    "INSERT INTO message_citations (owner_id, message_id, chunk_id, ordinal, quote) VALUES ($1, $2, $3, 1, 'Inpatient expenses are covered')",
    [ownerId, messageId, chunkId],
  );
  await admin.query(
    `INSERT INTO chat_requests (owner_id, idempotency_key, conversation_id, request_hash, status, assistant_message_id)
     VALUES ($1, gen_random_uuid(), $2, $3, 'completed', $4)`,
    [ownerId, conversationId, randomBytes(32), messageId],
  );
  return { documentId, versionId, chunkId, conversationId, messageId };
}
