import { createHash } from 'node:crypto';
import {
  EmbeddingProviderError,
  type EmbeddingProvider,
} from '../modules/ingestion/embeddings/provider.js';

/**
 * TEST-ONLY deterministic embedding provider: vectors derived from SHA-256 of the text. Never
 * wired into production code paths (the worker only constructs the OpenAI provider).
 */
export interface FakeProviderOptions {
  /** Fail this many calls with a transient error before succeeding. */
  transientFailures?: number;
  /** Fail every call with a permanent error. */
  permanentFailure?: boolean;
  /** Awaited before each call; lets tests hold the worker inside embedding. */
  gate?: () => Promise<void>;
  /** A different model name and length, to simulate switching embedding models. */
  model?: string;
  dimensions?: number;
}

export function deterministicVector(text: string, dimensions = 1536): number[] {
  const seed = createHash('sha256').update(text).digest();
  return Array.from({ length: dimensions }, (_, i) => ((seed[i % seed.length] ?? 0) - 128) / 128);
}

export function createFakeEmbeddingProvider(options: FakeProviderOptions = {}) {
  let failuresLeft = options.transientFailures ?? 0;
  const calls: string[][] = [];
  const provider: EmbeddingProvider = {
    model: options.model ?? 'test-deterministic-embedding',
    dimensions: options.dimensions ?? 1536,
    async embed(texts, signal) {
      calls.push([...texts]);
      await options.gate?.();
      signal.throwIfAborted();
      if (options.permanentFailure) throw new EmbeddingProviderError('HTTP 400', false, 400);
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        throw new EmbeddingProviderError('HTTP 503', true, 503);
      }
      return texts.map((t) => deterministicVector(t, options.dimensions));
    },
  };
  return { provider, calls };
}

/** A promise gate the test opens explicitly. */
export function createGate() {
  let open: () => void = () => undefined;
  let entered: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  const reached = new Promise<void>((resolve) => (entered = resolve));
  return {
    wait: async () => {
      entered();
      await opened;
    },
    open: () => {
      open();
    },
    reached,
  };
}
