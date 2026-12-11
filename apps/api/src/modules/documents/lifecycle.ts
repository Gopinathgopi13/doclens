import type { OwnerTransaction } from '../../db/owner-context.js';

/*
 * Lifecycle locking protocol (docs/03 "Delete and historical data"), shared by the API and the
 * worker. Every mutation of a document's version pointers takes, in this order:
 *   1. the owner's transaction-level advisory lock (serializes quota checks and lifecycle
 *      changes per account),
 *   2. the document row (SELECT ... FOR UPDATE),
 *   3. job rows, if needed.
 * A single global order makes upload, replacement, retry, discard, deletion and worker
 * publication mutually exclusive per document without deadlocks.
 */

export async function lockOwnerLifecycle(tx: OwnerTransaction, ownerId: string): Promise<void> {
  // $executeRaw: pg_advisory_xact_lock returns void, which $queryRaw cannot deserialize.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`doclens.owner:${ownerId}`}, 0))`;
}

export interface LockedDocument {
  id: string;
  activeVersionId: string | null;
  pendingVersionId: string | null;
}

/** Row-locks a document visible under the current owner context; null if it does not exist. */
export async function lockDocument(
  tx: OwnerTransaction,
  documentId: string,
): Promise<LockedDocument | null> {
  const rows = await tx.$queryRaw<
    { id: string; active_version_id: string | null; pending_version_id: string | null }[]
  >`
    SELECT id, active_version_id, pending_version_id FROM documents WHERE id = ${documentId}::uuid FOR UPDATE`;
  const row = rows[0];
  return row
    ? {
        id: row.id,
        activeVersionId: row.active_version_id,
        pendingVersionId: row.pending_version_id,
      }
    : null;
}

/**
 * Deletes every conversation that depends on the document: those that selected it, and those
 * with an answer built from any of its versions (cited or merely retrieved). Messages, sources
 * and citations cascade. Conservative by design (docs/03): replacing or deleting a document
 * removes whole affected conversations, including follow-ups that might repeat its content.
 */
export async function deleteDependentConversations(
  tx: OwnerTransaction,
  documentId: string,
): Promise<number> {
  return tx.$executeRaw`
    DELETE FROM conversations
    WHERE id IN (
      SELECT cd.conversation_id FROM conversation_documents cd WHERE cd.document_id = ${documentId}::uuid
      UNION
      SELECT m.conversation_id
      FROM message_sources s
      JOIN messages m ON m.id = s.message_id
      JOIN document_versions v ON v.id = s.version_id
      WHERE v.document_id = ${documentId}::uuid
    )`;
}
