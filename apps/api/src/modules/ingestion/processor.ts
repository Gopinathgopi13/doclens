import type { IngestionErrorCode } from '@doclens/contracts';
import type { Logger } from '../../infrastructure/logger.js';
import { backoffDelayMs } from './backoff.js';
import { chunkDocument, DEFAULT_CHUNKING, type ChunkingOptions } from './chunking.js';
import { embedAll, EmbeddingProviderError, type EmbeddingProvider } from './embeddings/provider.js';
import { PdfError, PdfTaskError } from './pdf/errors.js';
import type { ExtractedDocument } from './pdf/extract.js';
import type { ClaimedJob, FenceResult, JobQueue } from './queue.js';

export interface ProcessorConfig {
  maxAttempts: number;
  heartbeatMs: number;
  jobTimeoutMs: number;
  backoffBaseMs: number;
  backoffCapMs: number;
  embeddingBatchSize: number;
  embeddingConcurrency: number;
  chunking?: ChunkingOptions;
}

export interface ProcessorDeps {
  queue: JobQueue;
  /** Runs PDF extraction (isolated thread in production); must stop when `signal` aborts. */
  extract: (bytes: Uint8Array, signal: AbortSignal) => Promise<ExtractedDocument>;
  provider: EmbeddingProvider;
  config: ProcessorConfig;
  logger: Logger;
}

export type JobOutcome =
  'published' | 'reembedded' | 'retry_scheduled' | 'failed' | 'released' | 'gone' | 'stale';

class LeaseLostError extends Error {
  constructor() {
    super('Job lease lost');
    this.name = 'LeaseLostError';
  }
}

/** Permanent problems with the document vs. transient trouble worth retrying. */
function classify(
  error: unknown,
  jobTimedOut: boolean,
): { code: IngestionErrorCode; transient: boolean } {
  if (error instanceof PdfError) return { code: error.code, transient: false };
  if (error instanceof PdfTaskError) return { code: error.code, transient: true };
  if (error instanceof EmbeddingProviderError)
    return { code: 'PROVIDER_UNAVAILABLE', transient: error.transient };
  if (jobTimedOut) return { code: 'PROCESSING_TIMEOUT', transient: true };
  return { code: 'PROCESSING_FAILED', transient: true };
}

const fromFence = (state: FenceResult, ok: JobOutcome): JobOutcome => (state === 'ok' ? ok : state);

/**
 * Processes one claimed job end to end. No database transaction is open during extraction or
 * embedding: the job is fenced when marked processing and again, atomically, at publication.
 * A heartbeat extends the lease; losing it aborts the work immediately.
 */
export async function processJob(
  job: ClaimedJob,
  deps: ProcessorDeps,
  shutdown: AbortSignal,
): Promise<JobOutcome> {
  const { queue, config, logger } = deps;
  const log = logger.child({ jobId: job.jobId, attempt: job.attempts });

  if (job.attempts > config.maxAttempts) {
    // Re-claimed after crashes until attempts ran out: stop instead of crash-looping.
    log.warn('job exceeded max attempts; failing');
    return fromFence(
      await queue.fail(job, { code: 'PROCESSING_FAILED', retryInMs: null }),
      'failed',
    );
  }

  const lease = new AbortController();
  const deadline = AbortSignal.timeout(config.jobTimeoutMs);
  const signal = AbortSignal.any([lease.signal, shutdown, deadline]);
  const heartbeat = setInterval(() => {
    queue.heartbeat(job).then(
      (held) => {
        if (!held) lease.abort(new LeaseLostError());
      },
      () => {
        // Transient DB trouble: keep working; the fence at publication is authoritative.
      },
    );
  }, config.heartbeatMs);

  try {
    if (job.kind === 'reembed') {
      // Same chunks, new vectors: no PDF parsing, and the version stays ready (and answerable
      // with its previous vectors by an API still on the old model) until the atomic swap.
      const stored = await queue.loadChunks(job);
      if (!stored) return 'stale';
      const vectors = await embedAll(
        deps.provider,
        stored.map((c) => c.text),
        { batchSize: config.embeddingBatchSize, concurrency: config.embeddingConcurrency, signal },
      );
      signal.throwIfAborted();
      const committed = await queue.commitReembedding(job, {
        chunks: stored.map((chunk, i) => ({ id: chunk.id, embedding: vectors[i] ?? [] })),
        embeddingModel: deps.provider.model,
        embeddingDimensions: deps.provider.dimensions,
      });
      log.info({ outcome: committed, kind: job.kind, chunks: stored.length }, 'job finished');
      return fromFence(committed, 'reembedded');
    }

    const marked = await queue.markProcessing(job);
    if (marked !== 'ok') return marked;
    const bytes = await queue.loadSource(job);
    if (!bytes) return 'stale';

    const extracted = await deps.extract(bytes, signal);
    signal.throwIfAborted();
    let chunks: ReturnType<typeof chunkDocument>;
    try {
      chunks = chunkDocument(extracted.pages, config.chunking ?? DEFAULT_CHUNKING);
    } catch {
      // Deterministic for the same text: retrying cannot help.
      throw new PdfError('PROCESSING_FAILED', 'The extracted text could not be split into chunks.');
    }
    if (chunks.length === 0) {
      throw new PdfError('UNSUPPORTED_PDF', 'No extractable text found.');
    }
    const vectors = await embedAll(
      deps.provider,
      chunks.map((c) => c.text),
      { batchSize: config.embeddingBatchSize, concurrency: config.embeddingConcurrency, signal },
    );
    signal.throwIfAborted();

    const published = await queue.publish(job, {
      pageCount: extracted.pageCount,
      warnings: extracted.warnings,
      chunks: chunks.map((chunk, i) => ({ ...chunk, embedding: vectors[i] ?? [] })),
      embeddingModel: deps.provider.model,
      embeddingDimensions: deps.provider.dimensions,
    });
    log.info(
      { outcome: published, chunks: chunks.length, pages: extracted.pageCount },
      'job finished',
    );
    return fromFence(published, 'published');
  } catch (error) {
    if (lease.signal.aborted) {
      log.warn('lease lost; abandoning job without writing');
      return 'stale';
    }
    if (shutdown.aborted) {
      log.info('shutting down; releasing job');
      return fromFence(await queue.release(job), 'released');
    }
    const { code, transient } = classify(error, deadline.aborted);
    const status = error instanceof EmbeddingProviderError ? error.status : undefined;
    if (status === 401 || status === 403) {
      log.error({ status }, 'embedding provider rejected the credentials; check the embedding key');
    }
    const retry = transient && job.attempts < config.maxAttempts;
    const retryInMs = retry
      ? backoffDelayMs(job.attempts, config.backoffBaseMs, config.backoffCapMs)
      : null;
    // Only the classification is logged: never document content or provider responses.
    log.warn(
      { kind: job.kind, code, transient, retryInMs, errorName: (error as Error).name },
      'job attempt failed',
    );
    return fromFence(
      await queue.fail(job, { code, retryInMs }),
      retry ? 'retry_scheduled' : 'failed',
    );
  } finally {
    clearInterval(heartbeat);
  }
}
