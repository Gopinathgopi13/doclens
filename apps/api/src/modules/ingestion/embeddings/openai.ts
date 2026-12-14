import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { parseRetryAfterMs } from '../../../lib/retry-after.js';
import { backoffDelayMs } from '../backoff.js';
import { EmbeddingProviderError, validateEmbeddings, type EmbeddingProvider } from './provider.js';

export interface OpenAIEmbeddingOptions {
  apiKey: string;
  /** OpenAI or a compatible endpoint, e.g. https://api.openai.com/v1 */
  baseUrl: string;
  model: string;
  /** Length of the vectors the model returns. */
  dimensions: number;
  /** Send `dimensions` in the request (default true); some models reject the parameter. */
  sendDimensions?: boolean;
  timeoutMs: number;
  /** Retries after the first attempt, for transient failures only. */
  maxRetries: number;
  retryBaseMs?: number;
  fetchImpl?: typeof fetch;
}

const responseSchema = z.object({
  data: z.array(
    z.object({ index: z.number().int().nonnegative(), embedding: z.array(z.unknown()) }),
  ),
});

const TRANSIENT_STATUS = new Set([408, 409, 429, 500, 502, 503, 504]);

/**
 * Embeddings over the OpenAI-compatible HTTP API (OpenAI or any compatible service) (no SDK). Each request is bounded by a timeout; transient
 * failures are retried with jittered exponential backoff (honouring Retry-After). Error
 * messages contain only the HTTP status: provider bodies may echo input text and are never
 * logged or stored. The API key is only placed in the Authorization header.
 */
export function createOpenAIEmbeddingProvider(options: OpenAIEmbeddingOptions): EmbeddingProvider {
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = `${options.baseUrl.replace(/\/+$/, '')}/embeddings`;
  const retryBaseMs = options.retryBaseMs ?? 1_000;

  async function attempt(texts: readonly string[], signal: AbortSignal): Promise<number[][]> {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${options.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: options.model,
          input: texts,
          ...(options.sendDimensions === false ? {} : { dimensions: options.dimensions }),
          encoding_format: 'float',
        }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs)]),
      });
    } catch (error) {
      if (signal.aborted) throw error; // cancelled by the caller, not a provider failure
      const timedOut = (error as { name?: string }).name === 'TimeoutError';
      throw new EmbeddingProviderError(
        timedOut ? 'Embedding request timed out' : 'Embedding request failed',
        true,
      );
    }
    if (!response.ok) {
      await response.body?.cancel();
      const error = new EmbeddingProviderError(
        `Embedding provider returned HTTP ${String(response.status)}`,
        // 401/403 (bad or revoked key) are permanent: retrying only burns attempts. The
        // processor logs them as a configuration problem.
        TRANSIENT_STATUS.has(response.status),
        response.status,
      );
      throw Object.assign(error, {
        retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after'), 60_000),
      });
    }
    const parsed = responseSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new EmbeddingProviderError('Embedding response is malformed', false);
    const ordered = [...parsed.data.data].sort((a, b) => a.index - b.index);
    if (ordered.some((item, i) => item.index !== i)) {
      throw new EmbeddingProviderError('Embedding response indices do not match the inputs', false);
    }
    return validateEmbeddings(
      ordered.map((item) => item.embedding),
      texts.length,
      options.dimensions,
    );
  }

  return {
    model: options.model,
    dimensions: options.dimensions,
    async embed(texts, signal) {
      for (let retry = 0; ; retry += 1) {
        try {
          return await attempt(texts, signal);
        } catch (error) {
          const transient = error instanceof EmbeddingProviderError && error.transient;
          if (!transient || retry >= options.maxRetries || signal.aborted) throw error;
          const hinted = (error as { retryAfterMs?: number }).retryAfterMs;
          await sleep(hinted ?? backoffDelayMs(retry + 1, retryBaseMs, 30_000), undefined, {
            signal,
          });
        }
      }
    },
  };
}
