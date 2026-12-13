import { createHash } from 'node:crypto';
import type {
  AskRequest,
  AskResponse,
  Conversation,
  ConversationDetailResponse,
  ListConversationsResponse,
  ListMessagesResponse,
} from '@doclens/contracts';
import { z } from 'zod';
import { withOwner, type OwnerTransaction } from '../../db/owner-context.js';
import type { PrismaClient } from '../../db/prisma.js';
import type { Logger } from '../../infrastructure/logger.js';
import { AppError } from '../../lib/errors.js';
import { lockOwnerLifecycle } from '../documents/lifecycle.js';
import { EmbeddingProviderError } from '../ingestion/embeddings/provider.js';
import { answerQuestion, type RagDeps } from '../rag/answer.js';
import { GenerationProviderError } from '../rag/generation/provider.js';
import { normalizeQuestion } from '../rag/query.js';
import { resolveScope } from '../rag/retrieval.js';
import {
  activeVersions,
  createConversation,
  deleteConversation,
  findConversation,
  insertExchange,
  listConversations,
  listMessages,
  lockConversation,
  messagesByIds,
  recentQuestions,
  renameConversation,
  type Keyset,
} from './conversations.repository.js';

export interface ConversationsServiceOptions {
  prisma: PrismaClient;
  /** Null when no provider/model is configured: asking then fails fast with 503. */
  rag: RagDeps | null;
  embeddingModel: string;
  historyQuestions: number;
  /** A pending idempotency record older than this is considered abandoned. */
  staleRequestMs: number;
  logger: Logger;
}

const notFound = () => new AppError(404, 'NOT_FOUND', 'Conversation not found.');

const requestHash = (question: string, documentIds: readonly string[]) =>
  createHash('sha256')
    .update(JSON.stringify({ question, documentIds: [...documentIds].sort() }))
    .digest();

const CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)\|(.+)$/;
const cursorParts = z.object({ at: z.iso.datetime({ precision: 6 }), id: z.uuid() });
export const encodeKeyset = (k: Keyset) => Buffer.from(`${k.at}|${k.id}`).toString('base64url');
/** Shape *and* value validation, so a malformed cursor is a 400, never a failing SQL cast. */
export function decodeKeyset(value: string | undefined): Keyset | null {
  if (value === undefined) return null;
  const match = CURSOR.exec(Buffer.from(value, 'base64url').toString('utf8'));
  const parsed = cursorParts.safeParse({ at: match?.[1], id: match?.[2] });
  if (!parsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'Invalid cursor.');
  return parsed.data;
}

/** `claim` identifies this request's ownership of the key (rotated on takeover). */
type Begin =
  { kind: 'proceed'; claim: string | null } | { kind: 'replay'; assistantMessageId: string };

/**
 * Idempotency (optional Idempotency-Key): the first request with a key claims it; a repeat
 * returns the stored answer; a concurrent repeat gets 409; the same key with a different body
 * gets 422. The pending record is removed if the request fails, so the key can be retried.
 * A pending record older than the stale threshold may be taken over; the takeover rotates its
 * claim token, so the original (slow) request can neither complete nor release it afterwards.
 */
async function beginRequest(
  tx: OwnerTransaction,
  input: {
    ownerId: string;
    key: string;
    conversationId: string;
    hash: Buffer;
    staleRequestMs: number;
  },
): Promise<Begin> {
  const inserted = await tx.$queryRaw<{ claim_token: string }[]>`
    INSERT INTO chat_requests (owner_id, idempotency_key, conversation_id, request_hash, status)
    VALUES (${input.ownerId}::uuid, ${input.key}::uuid, ${input.conversationId}::uuid, ${input.hash}, 'pending')
    ON CONFLICT DO NOTHING
    RETURNING claim_token`;
  if (inserted[0]) return { kind: 'proceed', claim: inserted[0].claim_token };
  const rows = await tx.$queryRaw<
    {
      conversation_id: string;
      request_hash: Uint8Array;
      status: string;
      assistant_message_id: string | null;
      stale: boolean;
    }[]
  >`
    SELECT conversation_id, request_hash, status, assistant_message_id,
           created_at < now() - ${input.staleRequestMs}::int * interval '1 millisecond' AS stale
    FROM chat_requests WHERE owner_id = ${input.ownerId}::uuid AND idempotency_key = ${input.key}::uuid
    FOR UPDATE`;
  const row = rows[0];
  if (!row)
    throw new AppError(409, 'REQUEST_IN_PROGRESS', 'This request is already being processed.');
  if (
    row.conversation_id !== input.conversationId ||
    !Buffer.from(row.request_hash).equals(input.hash)
  ) {
    throw new AppError(
      422,
      'VALIDATION_ERROR',
      'This Idempotency-Key was already used for a different request.',
    );
  }
  if (row.status === 'completed' && row.assistant_message_id) {
    return { kind: 'replay', assistantMessageId: row.assistant_message_id };
  }
  if (!row.stale)
    throw new AppError(409, 'REQUEST_IN_PROGRESS', 'This request is already being processed.');
  const taken = await tx.$queryRaw<{ claim_token: string }[]>`
    UPDATE chat_requests SET created_at = now(), updated_at = now(), claim_token = gen_random_uuid()
    WHERE owner_id = ${input.ownerId}::uuid AND idempotency_key = ${input.key}::uuid
    RETURNING claim_token`;
  return { kind: 'proceed', claim: taken[0]?.claim_token ?? null };
}

/**
 * PostgreSQL canceled a statement on the pool's `statement_timeout` (SQLSTATE 57014), as Prisma's
 * driver adapter reports it (P2010 with the driver error in `meta`). At commit this means the
 * owner lock was held longer than the bound; the transaction rolled back, so nothing was stored.
 */
function isStatementTimeout(error: unknown): boolean {
  const meta = (error as { meta?: { driverAdapterError?: { cause?: { originalCode?: unknown } } } })
    .meta;
  return meta?.driverAdapterError?.cause?.originalCode === '57014';
}

function providerFailure(error: unknown, signal: AbortSignal, logger: Logger): AppError | null {
  // A definite outcome (404 conversation gone, 409 version changed, …) wins over a deadline or
  // disconnect that fired meanwhile.
  if (error instanceof AppError) return null;
  // Prisma interactive-transaction timeout or a database statement timeout, e.g. waiting on the
  // owner lock behind a long publication: retryable, not an internal error (nothing committed).
  if ((error as { code?: unknown }).code === 'P2028' || isStatementTimeout(error)) {
    return new AppError(503, 'SERVICE_UNAVAILABLE', 'The service is busy. Please try again.');
  }
  if (signal.aborted) {
    const timedOut = (signal.reason as { name?: string } | undefined)?.name === 'TimeoutError';
    return timedOut
      ? new AppError(504, 'SERVICE_UNAVAILABLE', 'Answering took too long. Please try again.')
      : new AppError(503, 'SERVICE_UNAVAILABLE', 'The request was cancelled.');
  }
  if (error instanceof EmbeddingProviderError || error instanceof GenerationProviderError) {
    if (error.status === 401 || error.status === 403) {
      logger.error(
        { status: error.status },
        'AI provider rejected the credentials; check OPENAI_API_KEY',
      );
    }
    return new AppError(
      503,
      'PROVIDER_UNAVAILABLE',
      'The AI provider is unavailable. Please try again later.',
    );
  }
  return null;
}

export function createConversationsService(options: ConversationsServiceOptions) {
  const { prisma, logger } = options;

  async function exchangeResponse(
    ownerId: string,
    assistantMessageId: string,
  ): Promise<AskResponse> {
    return withOwner(prisma, ownerId, async (tx) => {
      const rows = await tx.$queryRaw<{ user_id: string | null }[]>`
        SELECT (SELECT u.id FROM messages u
                WHERE u.conversation_id = a.conversation_id AND u.role = 'user' AND u.created_at < a.created_at
                ORDER BY u.created_at DESC, u.id DESC LIMIT 1) AS user_id
        FROM messages a WHERE a.id = ${assistantMessageId}::uuid`;
      const userId = rows[0]?.user_id;
      const byId = await messagesByIds(
        tx,
        userId ? [userId, assistantMessageId] : [assistantMessageId],
      );
      const assistant = byId.get(assistantMessageId);
      const user = userId ? byId.get(userId) : undefined;
      if (!assistant || !user) throw notFound();
      return {
        status: assistant.status ?? 'insufficient_evidence',
        answer: assistant.content,
        citations: assistant.citations,
        userMessage: user,
        assistantMessage: assistant,
      };
    });
  }

  return {
    async list(
      ownerId: string,
      limit: number,
      cursor: string | undefined,
    ): Promise<ListConversationsResponse> {
      const keyset = decodeKeyset(cursor);
      const page = await withOwner(prisma, ownerId, (tx) => listConversations(tx, limit, keyset));
      return {
        conversations: page.conversations,
        nextCursor: page.next ? encodeKeyset(page.next) : null,
      };
    },

    create(ownerId: string, title: string | undefined): Promise<Conversation> {
      return withOwner(prisma, ownerId, (tx) => createConversation(tx, ownerId, title ?? null));
    },

    async messages(
      ownerId: string,
      conversationId: string,
      limit: number,
      cursor: string | undefined,
    ): Promise<ListMessagesResponse> {
      const keyset = decodeKeyset(cursor);
      return withOwner(prisma, ownerId, async (tx) => {
        if (!(await findConversation(tx, conversationId))) throw notFound();
        const page = await listMessages(tx, conversationId, limit, keyset);
        return { messages: page.messages, nextCursor: page.next ? encodeKeyset(page.next) : null };
      });
    },

    async get(
      ownerId: string,
      conversationId: string,
      limit: number,
    ): Promise<ConversationDetailResponse> {
      return withOwner(prisma, ownerId, async (tx) => {
        const conversation = await findConversation(tx, conversationId);
        if (!conversation) throw notFound();
        const page = await listMessages(tx, conversationId, limit, null);
        return {
          conversation,
          messages: page.messages,
          nextCursor: page.next ? encodeKeyset(page.next) : null,
        };
      });
    },

    async rename(ownerId: string, conversationId: string, title: string): Promise<Conversation> {
      const renamed = await withOwner(prisma, ownerId, (tx) =>
        renameConversation(tx, conversationId, title),
      );
      if (!renamed) throw notFound();
      return renamed;
    },

    async remove(ownerId: string, conversationId: string): Promise<void> {
      await withOwner(prisma, ownerId, async (tx) => {
        await lockOwnerLifecycle(tx, ownerId);
        if (!(await lockConversation(tx, conversationId))) throw notFound();
        await deleteConversation(tx, conversationId);
      });
    },

    /**
     * Read-only idempotency lookup used before rate limiting: returns the stored exchange for a
     * completed request with the same key and body, otherwise null (the full ask path then
     * handles every other case, race-free).
     */
    async replay(
      ownerId: string,
      conversationId: string,
      input: AskRequest,
      key: string,
    ): Promise<AskResponse | null> {
      const hash = requestHash(normalizeQuestion(input.question), input.documentIds);
      const assistantMessageId = await withOwner(prisma, ownerId, async (tx) => {
        const rows = await tx.$queryRaw<
          { assistant_message_id: string | null; request_hash: Uint8Array }[]
        >`
          SELECT assistant_message_id, request_hash FROM chat_requests
          WHERE owner_id = ${ownerId}::uuid AND idempotency_key = ${key}::uuid
            AND conversation_id = ${conversationId}::uuid AND status = 'completed'`;
        const row = rows[0];
        return row && Buffer.from(row.request_hash).equals(hash) ? row.assistant_message_id : null;
      });
      return assistantMessageId ? exchangeResponse(ownerId, assistantMessageId) : null;
    },

    /**
     * Answers a question over an explicit document scope.
     * 1. Validate conversation, idempotency key, scope (owned, ready, same embedding model) and
     *    load prior questions — one short transaction.
     * 2. Retrieve, generate and validate — no transaction open during provider calls.
     * 3. Commit under the lifecycle lock order (owner lock → conversation row): the conversation
     *    must still exist and every used version must still be its document's active version;
     *    otherwise 409 and nothing is stored. A replaced/deleted document therefore never leaves
     *    an obsolete answer behind. Cancelled requests are not committed.
     */
    async ask(
      ownerId: string,
      conversationId: string,
      input: AskRequest,
      idempotencyKey: string | undefined,
      signal: AbortSignal,
      /** Called once provider work is about to start (used for quota accounting). */
      onProviderWork: () => void = () => undefined,
    ): Promise<AskResponse> {
      const rag = options.rag;
      if (!rag)
        throw new AppError(
          503,
          'PROVIDER_UNAVAILABLE',
          'Question answering is not configured on this server.',
        );
      const question = normalizeQuestion(input.question);
      const documentIds = [...input.documentIds];
      const hash = requestHash(question, documentIds);
      const started = Date.now();

      const prepared = await withOwner(prisma, ownerId, async (tx) => {
        if (!(await findConversation(tx, conversationId))) throw notFound();
        let claim: string | null = null;
        if (idempotencyKey !== undefined) {
          const begun = await beginRequest(tx, {
            ownerId,
            key: idempotencyKey,
            conversationId,
            hash,
            staleRequestMs: options.staleRequestMs,
          });
          if (begun.kind === 'replay') return begun;
          claim = begun.claim;
        }
        const scope = await resolveScope(tx, documentIds, options.embeddingModel);
        const priorQuestions = await recentQuestions(tx, conversationId, options.historyQuestions);
        return { kind: 'proceed' as const, scope, priorQuestions, claim };
      });
      if (prepared.kind === 'replay') return exchangeResponse(ownerId, prepared.assistantMessageId);

      const releaseKey = async () => {
        if (idempotencyKey === undefined) return;
        await withOwner(
          prisma,
          ownerId,
          (tx) => tx.$executeRaw`
          DELETE FROM chat_requests
          WHERE owner_id = ${ownerId}::uuid AND idempotency_key = ${idempotencyKey}::uuid
            AND status = 'pending' AND claim_token = ${prepared.claim}::uuid`,
        ).catch(() => undefined);
      };

      try {
        onProviderWork();
        const result = await answerQuestion(
          rag,
          { ownerId, question, priorQuestions: prepared.priorQuestions, scope: prepared.scope },
          signal,
        );
        signal.throwIfAborted();
        // The commit may wait for the owner lock behind a worker publication (bounded at 120 s
        // there): allow it longer than the default transaction timeout.
        const stored = await withOwner(
          prisma,
          ownerId,
          async (tx) => {
            await lockOwnerLifecycle(tx, ownerId);
            const conversation = await lockConversation(tx, conversationId);
            if (!conversation) throw notFound();
            const active = await activeVersions(tx, documentIds);
            for (const { documentId, versionId } of prepared.scope) {
              if (active.get(documentId) !== versionId) {
                throw new AppError(
                  409,
                  'VERSION_CONFLICT',
                  'A selected document changed while the answer was being prepared. Please ask again.',
                );
              }
            }
            const exchange = await insertExchange(tx, {
              ownerId,
              conversationId,
              question,
              answer: result.answer,
              evidence: result.evidence,
              documentIds,
              // Truncate by code points so an astral character is never split.
              title:
                conversation.title === null ? Array.from(question).slice(0, 80).join('') : null,
            });
            if (idempotencyKey !== undefined) {
              const completed = await tx.$executeRaw`
              UPDATE chat_requests SET status = 'completed', assistant_message_id = ${exchange.assistantMessageId}::uuid, updated_at = now()
              WHERE owner_id = ${ownerId}::uuid AND idempotency_key = ${idempotencyKey}::uuid
                AND status = 'pending' AND claim_token = ${prepared.claim}::uuid`;
              if (completed !== 1) {
                // Another request took over this key (we outlived the stale threshold): roll back
                // so a key never yields two stored answers.
                throw new AppError(
                  409,
                  'REQUEST_IN_PROGRESS',
                  'This request is already being processed.',
                );
              }
            }
            return exchange;
          },
          { timeoutMs: 30_000 },
        );
        // Metadata only: never the question, evidence or answer text.
        logger.info(
          {
            conversationId,
            status: result.answer.status,
            evidence: result.evidence.length,
            citations: result.answer.citations.length,
            generations: result.generations,
            durationMs: Date.now() - started,
          },
          'question answered',
        );
        return await exchangeResponse(ownerId, stored.assistantMessageId);
      } catch (error) {
        await releaseKey();
        throw providerFailure(error, signal, logger) ?? error;
      }
    },
  };
}

export type ConversationsService = ReturnType<typeof createConversationsService>;
