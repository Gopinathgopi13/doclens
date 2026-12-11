/**
 * Embedding provider boundary. The worker depends only on this interface; the API never
 * needs it in this phase. Implementations must return exactly one finite vector of
 * `dimensions` numbers per input, in input order.
 */
export interface EmbeddingProvider {
  /** Recorded on every published version; vectors of different models are never mixed. */
  readonly model: string;
  readonly dimensions: number;
  embed(texts: readonly string[], signal: AbortSignal): Promise<number[][]>;
}

/**
 * Provider failure with a safe, content-free description. `transient` failures (timeouts,
 * rate limits, 5xx, network) are retried with backoff; others fail the job.
 */
export class EmbeddingProviderError extends Error {
  constructor(
    message: string,
    readonly transient: boolean,
    /** HTTP status when there was one; never the provider's raw error body. */
    readonly status?: number,
  ) {
    super(message);
    this.name = 'EmbeddingProviderError';
  }
}

/** Shared response validation: count, order, dimensions and finite values. */
export function validateEmbeddings(
  vectors: unknown,
  expectedCount: number,
  dimensions: number,
): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== expectedCount) {
    throw new EmbeddingProviderError('Embedding response has the wrong number of vectors', false);
  }
  return vectors.map((vector: unknown) => {
    if (!Array.isArray(vector) || vector.length !== dimensions) {
      throw new EmbeddingProviderError('Embedding response has the wrong dimensions', false);
    }
    for (const value of vector) {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new EmbeddingProviderError('Embedding response contains non-finite values', false);
      }
    }
    return vector as number[];
  });
}

/** Embeds many texts in bounded batches with bounded concurrency, preserving order. */
export async function embedAll(
  provider: EmbeddingProvider,
  texts: readonly string[],
  options: { batchSize: number; concurrency: number; signal: AbortSignal },
): Promise<number[][]> {
  const batches: { start: number; items: readonly string[] }[] = [];
  for (let i = 0; i < texts.length; i += options.batchSize) {
    batches.push({ start: i, items: texts.slice(i, i + options.batchSize) });
  }
  const results: number[][] = new Array<number[]>(texts.length);
  // The first failure cancels every other lane: no more document text is sent to the provider
  // once the job is known to have failed.
  const failed = new AbortController();
  const signal = AbortSignal.any([options.signal, failed.signal]);
  let next = 0;
  const runLane = async () => {
    try {
      while (next < batches.length) {
        signal.throwIfAborted();
        const batch = batches[next];
        next += 1;
        if (!batch) return;
        const vectors = validateEmbeddings(
          await provider.embed(batch.items, signal),
          batch.items.length,
          provider.dimensions,
        );
        vectors.forEach((v, i) => (results[batch.start + i] = v));
      }
    } catch (error) {
      failed.abort(error);
      throw error;
    }
  };
  await Promise.all(Array.from({ length: Math.min(options.concurrency, batches.length) }, runLane));
  return results;
}
