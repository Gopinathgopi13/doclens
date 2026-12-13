import type { Citation, Conversation, Message } from '@doclens/contracts';
import type { OwnerTransaction } from '../../db/owner-context.js';
import type { ValidatedAnswer } from '../rag/citations.js';
import type { EvidenceChunk } from '../rag/context.js';

/*
 * Owner-scoped persistence for conversations and messages (always inside withOwner). Keyset
 * cursors keep PostgreSQL's microsecond timestamps as text: never round-tripped through a JS
 * Date, which would truncate to milliseconds and skip rows.
 */

export interface Keyset {
  at: string;
  id: string;
}

interface ConversationRow {
  id: string;
  title: string | null;
  created_at: Date;
  updated_at: Date;
  updated_key: string;
}

const toConversation = (row: ConversationRow): Conversation => ({
  id: row.id,
  title: row.title,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

export async function createConversation(
  tx: OwnerTransaction,
  ownerId: string,
  title: string | null,
): Promise<Conversation> {
  const rows = await tx.$queryRaw<ConversationRow[]>`
    INSERT INTO conversations (owner_id, title) VALUES (${ownerId}::uuid, ${title})
    RETURNING id, title, created_at, updated_at, '' AS updated_key`;
  const row = rows[0];
  if (!row) throw new Error('conversation not created');
  return toConversation(row);
}

export async function findConversation(
  tx: OwnerTransaction,
  id: string,
): Promise<Conversation | null> {
  const rows = await tx.$queryRaw<ConversationRow[]>`
    SELECT id, title, created_at, updated_at, '' AS updated_key FROM conversations WHERE id = ${id}::uuid`;
  return rows[0] ? toConversation(rows[0]) : null;
}

/** Most recently active first; keyset on (updated_at, id). */
export async function listConversations(
  tx: OwnerTransaction,
  limit: number,
  cursor: Keyset | null,
): Promise<{ conversations: Conversation[]; next: Keyset | null }> {
  const rows = cursor
    ? await tx.$queryRaw<ConversationRow[]>`
        SELECT id, title, created_at, updated_at,
               to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_key
        FROM conversations WHERE (updated_at, id) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)
        ORDER BY updated_at DESC, id DESC LIMIT ${limit + 1}`
    : await tx.$queryRaw<ConversationRow[]>`
        SELECT id, title, created_at, updated_at,
               to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_key
        FROM conversations ORDER BY updated_at DESC, id DESC LIMIT ${limit + 1}`;
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    conversations: page.map(toConversation),
    next: rows.length > limit && last ? { at: last.updated_key, id: last.id } : null,
  };
}

export async function renameConversation(
  tx: OwnerTransaction,
  id: string,
  title: string,
): Promise<Conversation | null> {
  const rows = await tx.$queryRaw<ConversationRow[]>`
    -- A rename is not activity: updated_at (recency order, cursors) stays unchanged.
    UPDATE conversations SET title = ${title}
    WHERE id = ${id}::uuid
    RETURNING id, title, created_at, updated_at, '' AS updated_key`;
  return rows[0] ? toConversation(rows[0]) : null;
}

/** Lock order: owner advisory lock (taken by the caller) → conversation row. */
export async function lockConversation(
  tx: OwnerTransaction,
  id: string,
): Promise<{ id: string; title: string | null } | null> {
  const rows = await tx.$queryRaw<{ id: string; title: string | null }[]>`
    SELECT id, title FROM conversations WHERE id = ${id}::uuid FOR UPDATE`;
  return rows[0] ?? null;
}

export async function deleteConversation(tx: OwnerTransaction, id: string): Promise<void> {
  // Cascades messages, sources, citations and chat requests.
  await tx.$executeRaw`DELETE FROM conversations WHERE id = ${id}::uuid`;
}

interface MessageRow {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  answer_status: 'answered' | 'insufficient_evidence' | null;
  created_at: Date;
  created_key: string;
}

/** Newest first; keyset on (created_at, id). Citations are resolved from stored chunks. */
export async function listMessages(
  tx: OwnerTransaction,
  conversationId: string,
  limit: number,
  cursor: Keyset | null,
): Promise<{ messages: Message[]; next: Keyset | null }> {
  const rows = cursor
    ? await tx.$queryRaw<MessageRow[]>`
        SELECT id, role::text AS role, content, answer_status, created_at,
               to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_key
        FROM messages
        WHERE conversation_id = ${conversationId}::uuid
          AND (created_at, id) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)
        ORDER BY created_at DESC, id DESC LIMIT ${limit + 1}`
    : await tx.$queryRaw<MessageRow[]>`
        SELECT id, role::text AS role, content, answer_status, created_at,
               to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_key
        FROM messages WHERE conversation_id = ${conversationId}::uuid
        ORDER BY created_at DESC, id DESC LIMIT ${limit + 1}`;
  const page = rows.slice(0, limit);
  const citations = await citationsFor(
    tx,
    page.filter((m) => m.role === 'assistant').map((m) => m.id),
  );
  const last = page.at(-1);
  return {
    messages: page.map((row) => ({
      id: row.id,
      role: row.role,
      content: row.content,
      status: row.answer_status,
      citations: citations.get(row.id) ?? [],
      createdAt: row.created_at.toISOString(),
    })),
    next: rows.length > limit && last ? { at: last.created_key, id: last.id } : null,
  };
}

/** Server-side citation metadata: document, version, filename and page from the database. */
async function citationsFor(
  tx: OwnerTransaction,
  messageIds: string[],
): Promise<Map<string, Citation[]>> {
  const result = new Map<string, Citation[]>();
  if (messageIds.length === 0) return result;
  const rows = await tx.$queryRaw<
    {
      message_id: string;
      ordinal: number;
      quote: string;
      document_id: string;
      version_id: string;
      filename: string;
      page_number: number;
    }[]
  >`
    SELECT mc.message_id, mc.ordinal, mc.quote, c.document_id, c.version_id, v.filename, c.page_number
    FROM message_citations mc
    JOIN document_chunks c ON c.id = mc.chunk_id
    JOIN document_versions v ON v.id = c.version_id
    WHERE mc.message_id = ANY(${messageIds}::uuid[])
    ORDER BY mc.message_id, mc.ordinal`;
  for (const row of rows) {
    const list = result.get(row.message_id) ?? [];
    list.push({
      number: row.ordinal,
      documentId: row.document_id,
      versionId: row.version_id,
      filename: row.filename,
      page: row.page_number,
      excerpt: row.quote,
    });
    result.set(row.message_id, list);
  }
  return result;
}

/** The latest user questions (bounded), oldest first: context for follow-ups, never evidence. */
export async function recentQuestions(
  tx: OwnerTransaction,
  conversationId: string,
  limit: number,
): Promise<string[]> {
  const rows = await tx.$queryRaw<{ content: string }[]>`
    SELECT content FROM messages
    WHERE conversation_id = ${conversationId}::uuid AND role = 'user'
    ORDER BY created_at DESC, id DESC LIMIT ${limit}`;
  return rows.map((r) => r.content).reverse();
}

/** Versions that are still active for the given documents, under the current owner context. */
export async function activeVersions(
  tx: OwnerTransaction,
  documentIds: readonly string[],
): Promise<Map<string, string | null>> {
  const rows = await tx.$queryRaw<{ id: string; active_version_id: string | null }[]>`
    SELECT id, active_version_id FROM documents WHERE id = ANY(${[...documentIds]}::uuid[])`;
  return new Map(rows.map((r) => [r.id, r.active_version_id]));
}

export interface StoredExchange {
  userMessageId: string;
  assistantMessageId: string;
}

/**
 * Persists one question/answer exchange: both messages (distinct clock timestamps keep their
 * order), every evidence chunk as a source, validated citations, and the selected documents as
 * conversation dependencies (for invalidation on replace/delete).
 */
export async function insertExchange(
  tx: OwnerTransaction,
  input: {
    ownerId: string;
    conversationId: string;
    question: string;
    answer: ValidatedAnswer;
    evidence: readonly EvidenceChunk[];
    documentIds: readonly string[];
    title: string | null;
  },
): Promise<StoredExchange> {
  const insertMessage = async (
    role: 'user' | 'assistant',
    content: string,
    status: string | null,
  ) => {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO messages (owner_id, conversation_id, role, content, answer_status, created_at)
      VALUES (${input.ownerId}::uuid, ${input.conversationId}::uuid, ${role}::message_role, ${content}, ${status}, clock_timestamp())
      RETURNING id`;
    const id = rows[0]?.id;
    if (!id) throw new Error('message not stored');
    return id;
  };
  const userMessageId = await insertMessage('user', input.question, null);
  const assistantMessageId = await insertMessage(
    'assistant',
    input.answer.text,
    input.answer.status,
  );

  for (const chunk of input.evidence) {
    await tx.$executeRaw`
      INSERT INTO message_sources (owner_id, message_id, version_id, chunk_id)
      VALUES (${input.ownerId}::uuid, ${assistantMessageId}::uuid, ${chunk.versionId}::uuid, ${chunk.chunkId}::uuid)`;
  }
  for (const citation of input.answer.citations) {
    await tx.$executeRaw`
      INSERT INTO message_citations (owner_id, message_id, chunk_id, ordinal, quote)
      VALUES (${input.ownerId}::uuid, ${assistantMessageId}::uuid, ${citation.chunkId}::uuid, ${citation.number}::int, ${citation.quote})`;
  }
  for (const documentId of input.documentIds) {
    await tx.$executeRaw`
      INSERT INTO conversation_documents (owner_id, conversation_id, document_id)
      VALUES (${input.ownerId}::uuid, ${input.conversationId}::uuid, ${documentId}::uuid)
      ON CONFLICT DO NOTHING`;
  }
  await tx.$executeRaw`
    UPDATE conversations SET updated_at = clock_timestamp(), title = coalesce(title, ${input.title})
    WHERE id = ${input.conversationId}::uuid`;
  return { userMessageId, assistantMessageId };
}

export async function messagesByIds(
  tx: OwnerTransaction,
  ids: readonly string[],
): Promise<Map<string, Message>> {
  const rows = await tx.$queryRaw<MessageRow[]>`
    SELECT id, role::text AS role, content, answer_status, created_at, '' AS created_key
    FROM messages WHERE id = ANY(${[...ids]}::uuid[])`;
  const citations = await citationsFor(
    tx,
    rows.filter((r) => r.role === 'assistant').map((r) => r.id),
  );
  return new Map(
    rows.map((row) => [
      row.id,
      {
        id: row.id,
        role: row.role,
        content: row.content,
        status: row.answer_status,
        citations: citations.get(row.id) ?? [],
        createdAt: row.created_at.toISOString(),
      },
    ]),
  );
}
