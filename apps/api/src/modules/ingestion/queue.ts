import type { ExtractionWarning, IngestionErrorCode } from '@doclens/contracts';
import { withOwner, type OwnerTransaction } from '../../db/owner-context.js';
import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';
import {
  deleteDependentConversations,
  lockDocument,
  lockOwnerLifecycle,
  type LockedDocument,
} from '../documents/lifecycle.js';
import type { Chunk } from './chunking.js';

/**
 * Worker-side job queue on PostgreSQL.
 *
 * Claiming goes through the SECURITY DEFINER function ingestion_claim_job (FOR UPDATE SKIP
 * LOCKED, fresh lease token per claim). Everything after the claim runs under the job owner's
 * RLS context with the worker's narrow grants. Every write is fenced: it re-checks, under the
 * lifecycle locks, that the document still exists, that this worker still holds the job's
 * current lease token, and that the version is still the document's pending version (active
 * version for re-embedding). A worker whose lease expired, whose job was re-claimed, or whose
 * document was replaced, discarded or deleted therefore writes nothing.
 */
export interface ClaimedJob {
  jobId: string;
  ownerId: string;
  documentId: string;
  versionId: string;
  leaseToken: string;
  /** Including this claim. */
  attempts: number;
  /** ingest: a new pending version. reembed: new vectors for the active version's chunks. */
  kind: 'ingest' | 'reembed';
}

export type FenceResult = 'ok' | 'gone' | 'stale';

export interface PublishInput {
  pageCount: number;
  warnings: ExtractionWarning[];
  chunks: (Chunk & { embedding: number[] })[];
  embeddingModel: string;
  embeddingDimensions: number;
}

export interface StoredChunk {
  id: string;
  text: string;
}

export interface ReembedInput {
  chunks: { id: string; embedding: number[] }[];
  embeddingModel: string;
  embeddingDimensions: number;
}

/** Rows per INSERT: 8 bind parameters each, far below PostgreSQL's 65,535 limit. */
const INSERT_BATCH = 200;

const vectorLiteral = (values: number[]) => `[${values.join(',')}]`;

type Fenced = { state: 'ok'; document: LockedDocument } | { state: 'gone' | 'stale' };

/** Takes the lifecycle locks in protocol order and verifies this worker may still write. */
async function fence(tx: OwnerTransaction, job: ClaimedJob): Promise<Fenced> {
  await lockOwnerLifecycle(tx, job.ownerId);
  const document = await lockDocument(tx, job.documentId);
  if (!document) return { state: 'gone' };
  const leased = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM ingestion_jobs
    WHERE id = ${job.jobId}::uuid AND lease_token = ${job.leaseToken}::uuid AND status = 'running'
    FOR UPDATE`;
  // An ingest job works on the pending version; a re-embedding job on the active one. A
  // replaced, discarded or deleted version therefore never receives writes.
  const target = job.kind === 'ingest' ? document.pendingVersionId : document.activeVersionId;
  if (leased.length === 0 || target !== job.versionId) return { state: 'stale' };
  return { state: 'ok', document };
}

export function createJobQueue(prisma: PrismaClient, options: { leaseSeconds: number }) {
  const scoped = <T>(
    job: ClaimedJob,
    work: (tx: OwnerTransaction) => Promise<T>,
    timeoutMs?: number,
  ) => withOwner(prisma, job.ownerId, work, timeoutMs === undefined ? {} : { timeoutMs });

  return {
    async claim(): Promise<ClaimedJob | null> {
      const rows = await prisma.$queryRaw<
        {
          job_id: string;
          owner_id: string;
          document_id: string;
          version_id: string;
          lease_token: string;
          attempts: number;
          kind: string;
        }[]
      >`SELECT * FROM ingestion_claim_job(${options.leaseSeconds}::int)`;
      const row = rows[0];
      return row
        ? {
            jobId: row.job_id,
            ownerId: row.owner_id,
            documentId: row.document_id,
            versionId: row.version_id,
            leaseToken: row.lease_token,
            attempts: row.attempts,
            kind: row.kind === 'reembed' ? 'reembed' : 'ingest',
          }
        : null;
    },

    /**
     * Queues re-embedding for up to `limit` active versions recorded with another embedding
     * model or length (across owners, through the SECURITY DEFINER function). Returns how many.
     */
    async enqueueReembedding(model: string, dimensions: number, limit: number): Promise<number> {
      const rows = await prisma.$queryRaw<{ queued: number }[]>`
        SELECT ingestion_enqueue_reembed(${model}, ${dimensions}::int, ${limit}::int) AS queued`;
      return rows[0]?.queued ?? 0;
    },

    /** The active version's chunk ids and text, or null if the job no longer applies. */
    async loadChunks(job: ClaimedJob): Promise<StoredChunk[] | null> {
      return scoped(job, async (tx) => {
        const fenced = await fence(tx, job);
        if (fenced.state !== 'ok') return null;
        return tx.$queryRaw<StoredChunk[]>`
          SELECT id, text FROM document_chunks
          WHERE version_id = ${job.versionId}::uuid ORDER BY ordinal`;
      });
    },

    /**
     * Atomic re-embedding: every chunk's vector and the version's recorded model and length are
     * replaced together, and the job is removed; nothing else changes (chunk ids and text, and
     * so stored conversations and citations, stay valid). Only for the current lease holder,
     * and only while the version is still the document's active version.
     */
    async commitReembedding(job: ClaimedJob, input: ReembedInput): Promise<FenceResult> {
      return scoped(
        job,
        async (tx) => {
          const fenced = await fence(tx, job);
          if (fenced.state !== 'ok') return fenced.state;
          let updated = 0;
          for (let i = 0; i < input.chunks.length; i += INSERT_BATCH) {
            const batch = input.chunks.slice(i, i + INSERT_BATCH);
            updated += await tx.$executeRaw`
              UPDATE document_chunks AS c SET embedding = u.embedding::vector
              FROM unnest(${batch.map((c) => c.id)}::uuid[], ${batch.map((c) => vectorLiteral(c.embedding))}::text[])
                AS u(id, embedding)
              WHERE c.id = u.id AND c.version_id = ${job.versionId}::uuid`;
          }
          const [{ total } = { total: -1 }] = await tx.$queryRaw<{ total: number }[]>`
            SELECT count(*)::int AS total FROM document_chunks WHERE version_id = ${job.versionId}::uuid`;
          // Every chunk must get a new vector, or the version would mix two models.
          if (updated !== input.chunks.length || total !== input.chunks.length) {
            throw new Error('Re-embedding does not cover every chunk of the version');
          }
          await tx.$executeRaw`
            UPDATE document_versions
            SET embedding_model = ${input.embeddingModel}, embedding_dimensions = ${input.embeddingDimensions}::int
            WHERE id = ${job.versionId}::uuid AND status = 'ready'`;
          await tx.$executeRaw`DELETE FROM ingestion_jobs WHERE id = ${job.jobId}::uuid`;
          return 'ok';
        },
        120_000,
      );
    },

    /** Extends the lease. False means the lease was lost (expired and re-claimed, or job gone). */
    async heartbeat(job: ClaimedJob): Promise<boolean> {
      const updated = await scoped(
        job,
        (tx) => tx.$executeRaw`
        UPDATE ingestion_jobs
        SET lease_until = now() + make_interval(secs => ${options.leaseSeconds}::int), updated_at = now()
        WHERE id = ${job.jobId}::uuid AND lease_token = ${job.leaseToken}::uuid AND status = 'running'`,
      );
      return updated === 1;
    },

    async markProcessing(job: ClaimedJob): Promise<FenceResult> {
      return scoped(job, async (tx) => {
        const fenced = await fence(tx, job);
        if (fenced.state === 'ok') {
          await tx.$executeRaw`UPDATE document_versions SET status = 'processing' WHERE id = ${job.versionId}::uuid`;
        }
        return fenced.state;
      });
    },

    async loadSource(job: ClaimedJob): Promise<Buffer | null> {
      return scoped(job, async (tx) => {
        const rows = await tx.$queryRaw<{ original_bytes: Uint8Array | null }[]>`
          SELECT original_bytes FROM document_versions
          WHERE id = ${job.versionId}::uuid AND document_id = ${job.documentId}::uuid`;
        const bytes = rows[0]?.original_bytes;
        return bytes ? Buffer.from(bytes) : null;
      });
    },

    /**
     * Atomic publication: chunks + embeddings, version ready, active pointer switched, pending
     * cleared, dependent conversations invalidated, obsolete version (bytes, chunks, job) and
     * this job removed. All or nothing, and only for the current lease holder.
     */
    async publish(job: ClaimedJob, input: PublishInput): Promise<FenceResult> {
      return scoped(
        job,
        async (tx) => {
          const fenced = await fence(tx, job);
          if (fenced.state !== 'ok') return fenced.state;
          const obsoleteVersionId = fenced.document.activeVersionId;

          for (let i = 0; i < input.chunks.length; i += INSERT_BATCH) {
            const rows = input.chunks.slice(i, i + INSERT_BATCH).map(
              (chunk) => Prisma.sql`(
                ${job.ownerId}::uuid, ${job.documentId}::uuid, ${job.versionId}::uuid,
                ${chunk.pageNumber}::int, ${chunk.ordinal}::int, ${chunk.text},
                ${vectorLiteral(chunk.embedding)}::vector, ${JSON.stringify(chunk.layout)}::jsonb)`,
            );
            await tx.$executeRaw`
              INSERT INTO document_chunks (owner_id, document_id, version_id, page_number, ordinal, text, embedding, layout)
              VALUES ${Prisma.join(rows)}`;
          }

          await deleteDependentConversations(tx, job.documentId);
          await tx.$executeRaw`
            UPDATE document_versions
            SET status = 'ready', page_count = ${input.pageCount}::int, warnings = ${JSON.stringify(input.warnings)}::jsonb,
                embedding_model = ${input.embeddingModel}, embedding_dimensions = ${input.embeddingDimensions}::int,
                error_code = NULL
            WHERE id = ${job.versionId}::uuid`;
          await tx.$executeRaw`
            UPDATE documents SET active_version_id = ${job.versionId}::uuid, pending_version_id = NULL, updated_at = now()
            WHERE id = ${job.documentId}::uuid`;
          if (obsoleteVersionId !== null) {
            // Cascades the obsolete version's chunks, embeddings and job; frees its bytes.
            await tx.$executeRaw`DELETE FROM document_versions WHERE id = ${obsoleteVersionId}::uuid`;
          }
          await tx.$executeRaw`DELETE FROM ingestion_jobs WHERE id = ${job.jobId}::uuid`;
          return 'ok';
        },
        120_000,
      );
    },

    /** Records a failure: re-queued with backoff while retryable, otherwise final. */
    async fail(
      job: ClaimedJob,
      failure: { code: IngestionErrorCode; retryInMs: number | null },
    ): Promise<FenceResult> {
      return scoped(job, async (tx) => {
        const fenced = await fence(tx, job);
        if (fenced.state !== 'ok') return fenced.state;
        if (failure.retryInMs !== null) {
          await tx.$executeRaw`
            UPDATE ingestion_jobs
            SET status = 'queued', lease_token = NULL, lease_until = NULL, error_code = ${failure.code},
                run_after = now() + ${failure.retryInMs}::int * interval '1 millisecond', updated_at = now()
            WHERE id = ${job.jobId}::uuid`;
          if (job.kind === 'ingest') {
            await tx.$executeRaw`UPDATE document_versions SET status = 'queued' WHERE id = ${job.versionId}::uuid`;
          }
        } else {
          await tx.$executeRaw`
            UPDATE ingestion_jobs
            SET status = 'failed', lease_token = NULL, lease_until = NULL, error_code = ${failure.code}, updated_at = now()
            WHERE id = ${job.jobId}::uuid`;
          // A failed re-embedding leaves the version ready with its previous vectors.
          if (job.kind === 'ingest') {
            await tx.$executeRaw`
              UPDATE document_versions SET status = 'failed', error_code = ${failure.code} WHERE id = ${job.versionId}::uuid`;
          }
        }
        return 'ok';
      });
    },

    /** Graceful shutdown: hand the job back immediately without consuming an attempt. */
    async release(job: ClaimedJob): Promise<FenceResult> {
      return scoped(job, async (tx) => {
        const fenced = await fence(tx, job);
        if (fenced.state !== 'ok') return fenced.state;
        await tx.$executeRaw`
          UPDATE ingestion_jobs
          SET status = 'queued', lease_token = NULL, lease_until = NULL, run_after = now(),
              attempts = greatest(attempts - 1, 0), updated_at = now()
          WHERE id = ${job.jobId}::uuid`;
        if (job.kind === 'ingest') {
          await tx.$executeRaw`UPDATE document_versions SET status = 'queued' WHERE id = ${job.versionId}::uuid`;
        }
        return 'ok';
      });
    },
  };
}

export type JobQueue = ReturnType<typeof createJobQueue>;
