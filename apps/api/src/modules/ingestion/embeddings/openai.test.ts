import { describe, expect, it, vi } from 'vitest';
import { createOpenAIEmbeddingProvider, type OpenAIEmbeddingOptions } from './openai.js';
import { embedAll, EmbeddingProviderError } from './provider.js';

const DIMS = 4;
const vector = (seed: number) => Array.from({ length: DIMS }, (_, i) => seed + i / 10);

function okResponse(
  count: number,
  mutate?: (data: { index: number; embedding: unknown[] }[]) => void,
) {
  const data: { index: number; embedding: unknown[] }[] = Array.from(
    { length: count },
    (_, index) => ({
      index,
      embedding: vector(index),
    }),
  );
  mutate?.(data);
  return new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function provider(fetchImpl: typeof fetch, overrides: Partial<OpenAIEmbeddingOptions> = {}) {
  return createOpenAIEmbeddingProvider({
    apiKey: 'sk-test-secret-key',
    baseUrl: 'https://embeddings.example/v1/',
    model: 'text-embedding-3-small',
    dimensions: DIMS,
    timeoutMs: 1_000,
    maxRetries: 2,
    retryBaseMs: 1,
    fetchImpl,
    ...overrides,
  });
}

const signal = () => new AbortController().signal;

describe('OpenAI embedding provider', () => {
  it('sends the configured model and dimensions and returns vectors in input order', async () => {
    const fetchImpl = vi.fn<typeof fetch>((_url, init) => {
      const body = JSON.parse(init?.body as string) as { input: string[] };
      return Promise.resolve(
        okResponse(body.input.length, (data) => data.reverse()), // provider may reorder; index wins
      );
    });
    const result = await provider(fetchImpl).embed(['a', 'b', 'c'], signal());
    expect(result).toEqual([vector(0), vector(1), vector(2)]);
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe('https://embeddings.example/v1/embeddings');
    expect(JSON.parse(init?.body as string)).toMatchObject({
      model: 'text-embedding-3-small',
      dimensions: DIMS,
    });
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sk-test-secret-key');
  });

  it('can omit the dimensions parameter for models that reject it', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() => Promise.resolve(okResponse(1)));
    await provider(fetchImpl, { sendDimensions: false }).embed(['a'], signal());
    expect(JSON.parse(fetchImpl.mock.calls[0]?.[1]?.body as string)).not.toHaveProperty(
      'dimensions',
    );
  });

  it('retries rate limiting, honouring Retry-After, then succeeds', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response('{"error":"slow down: quoted input text"}', {
          status: 429,
          headers: { 'retry-after': '0' },
        }),
      )
      .mockResolvedValueOnce(okResponse(1));
    await expect(provider(fetchImpl).embed(['a'], signal())).resolves.toEqual([vector(0)]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('gives up after bounded retries with a transient, content-free error', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response('{"error":"internal: echo of private text"}', { status: 503 })),
    );
    const error = await provider(fetchImpl)
      .embed(['private text'], signal())
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EmbeddingProviderError);
    expect(error).toMatchObject({ transient: true, status: 503 });
    expect((error as Error).message).not.toMatch(/private|echo|sk-test/);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('times out slow requests and treats them as transient', async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason as Error);
          });
        }),
    );
    const error = await provider(fetchImpl, { timeoutMs: 20, maxRetries: 1 })
      .embed(['a'], signal())
      .catch((e: unknown) => e);
    expect(error).toMatchObject({
      name: 'EmbeddingProviderError',
      transient: true,
      message: 'Embedding request timed out',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each([401, 403])('treats HTTP %i (bad or revoked key) as permanent', async (status) => {
    const fetchImpl = vi.fn<typeof fetch>(() => Promise.resolve(new Response('{}', { status })));
    await expect(provider(fetchImpl).embed(['a'], signal())).rejects.toMatchObject({
      transient: false,
      status,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('does not retry permanent client errors', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response('{}', { status: 400 })),
    );
    await expect(provider(fetchImpl).embed(['a'], signal())).rejects.toMatchObject({
      transient: false,
      status: 400,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['too few vectors', (d: { index: number; embedding: unknown[] }[]) => d.pop()],
    ['wrong dimensions', (d: { index: number; embedding: unknown[] }[]) => d[0]?.embedding.push(1)],
    [
      'non-numeric value',
      (d: { index: number; embedding: unknown[] }[]) =>
        d[0] ? (d[0].embedding[0] = null) : undefined,
    ],
    [
      'duplicate indices',
      (d: { index: number; embedding: unknown[] }[]) => (d[1] ? (d[1].index = 0) : undefined),
    ],
  ])('rejects an invalid response: %s', async (_label, mutate) => {
    const fetchImpl = vi.fn<typeof fetch>(() => Promise.resolve(okResponse(2, mutate)));
    await expect(provider(fetchImpl).embed(['a', 'b'], signal())).rejects.toMatchObject({
      transient: false,
    });
  });

  it('stops immediately when the caller cancels', async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn<typeof fetch>(() => {
      controller.abort(new Error('lease lost'));
      return Promise.reject(new Error('aborted'));
    });
    await expect(provider(fetchImpl).embed(['a'], controller.signal)).rejects.toThrow('aborted');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('embedAll', () => {
  it('batches with bounded concurrency and preserves order', async () => {
    let inFlight = 0;
    let peak = 0;
    const fake = {
      model: 'm',
      dimensions: 1,
      embed: async (texts: readonly string[]) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight -= 1;
        return texts.map((t) => [Number(t)]);
      },
    };
    const texts = Array.from({ length: 23 }, (_, i) => String(i));
    const result = await embedAll(fake, texts, { batchSize: 5, concurrency: 2, signal: signal() });
    expect(result).toEqual(texts.map((t) => [Number(t)]));
    expect(peak).toBe(2);
  });

  it('stops sending batches after the first failure', async () => {
    const sent: string[] = [];
    const failing = {
      model: 'm',
      dimensions: 1,
      embed: async (texts: readonly string[], batchSignal: AbortSignal) => {
        sent.push(...texts);
        await new Promise((r) => setTimeout(r, 5));
        batchSignal.throwIfAborted();
        if (texts.includes('0')) throw new EmbeddingProviderError('HTTP 400', false, 400);
        return texts.map(() => [1]);
      },
    };
    const texts = Array.from({ length: 40 }, (_, i) => String(i));
    await expect(
      embedAll(failing, texts, { batchSize: 2, concurrency: 2, signal: signal() }),
    ).rejects.toMatchObject({
      status: 400,
    });
    await new Promise((r) => setTimeout(r, 30));
    // Only the two batches already in flight were sent; nothing after the failure.
    expect(sent.length).toBeLessThanOrEqual(4);
  });

  it('validates vectors from any provider', async () => {
    const bad = { model: 'm', dimensions: 2, embed: () => Promise.resolve([[1, Number.NaN]]) };
    await expect(
      embedAll(bad, ['x'], { batchSize: 1, concurrency: 1, signal: signal() }),
    ).rejects.toThrow(/non-finite/);
  });
});
