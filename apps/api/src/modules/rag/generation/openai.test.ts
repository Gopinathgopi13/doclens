import { describe, expect, it, vi } from 'vitest';
import { createOpenAIGenerationProvider } from './openai.js';
import { GenerationProviderError } from './provider.js';

const messages = [
  { role: 'system' as const, content: 'rules' },
  { role: 'user' as const, content: 'private question text' },
];
const answer = { status: 'answered', claims: [], explanation: '' };
const completion = (content: string | null, extra: Record<string, unknown> = {}) =>
  new Response(
    JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content, ...extra } }] }),
    { status: 200 },
  );

function provider(fetchImpl: typeof fetch, overrides = {}) {
  return createOpenAIGenerationProvider({
    apiKey: 'sk-test-secret',
    baseUrl: 'https://llm.example/v1',
    model: 'gpt-test',
    timeoutMs: 1_000,
    maxRetries: 1,
    maxOutputTokens: 500,
    temperature: 0,
    retryBaseMs: 1,
    fetchImpl,
    ...overrides,
  });
}
const signal = () => new AbortController().signal;

describe('OpenAI generation provider', () => {
  it('requests strict structured output with no tools and parses the JSON answer', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(completion(JSON.stringify(answer))),
    );
    await expect(provider(fetchImpl).generate(messages, signal())).resolves.toEqual(answer);
    const body = JSON.parse(fetchImpl.mock.calls[0]?.[1]?.body as string) as Record<
      string,
      unknown
    >;
    expect(body).toMatchObject({ model: 'gpt-test', temperature: 0, max_completion_tokens: 500 });
    expect(body.response_format).toMatchObject({
      type: 'json_schema',
      json_schema: { strict: true },
    });
    expect(body).not.toHaveProperty('tools');
    const omitted = vi.fn<typeof fetch>(() => Promise.resolve(completion(JSON.stringify(answer))));
    await provider(omitted, { temperature: undefined }).generate(messages, signal());
    expect(JSON.parse(omitted.mock.calls[0]?.[1]?.body as string)).not.toHaveProperty(
      'temperature',
    );
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('https://llm.example/v1/chat/completions');
    const legacy = vi.fn<typeof fetch>(() => Promise.resolve(completion(JSON.stringify(answer))));
    await provider(legacy, { maxTokensField: 'max_tokens' }).generate(messages, signal());
    const legacyBody = JSON.parse(legacy.mock.calls[0]?.[1]?.body as string) as object;
    expect(legacyBody).toMatchObject({ max_tokens: 500 });
    expect(legacyBody).not.toHaveProperty('max_completion_tokens');
  });

  it.each([401, 403])('fails immediately on HTTP %i without retrying', async (status) => {
    const fetchImpl = vi.fn<typeof fetch>(() => Promise.resolve(new Response('{}', { status })));
    await expect(provider(fetchImpl).generate(messages, signal())).rejects.toMatchObject({
      transient: false,
      status,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('retries a transient failure once, then gives up with a content-free error', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response('{"error":"echo: private question text"}', { status: 503 })),
    );
    const error = await provider(fetchImpl)
      .generate(messages, signal())
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GenerationProviderError);
    expect((error as Error).message).not.toMatch(/private|sk-test/);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('times out slow requests', async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason as Error);
          });
        }),
    );
    await expect(
      provider(fetchImpl, { timeoutMs: 20, maxRetries: 0 }).generate(messages, signal()),
    ).rejects.toMatchObject({
      message: 'Generation request timed out',
      transient: true,
    });
  });

  it('treats a refusal as insufficient evidence, flags truncation and rejects non-JSON output', async () => {
    const refusal = vi.fn<typeof fetch>(() =>
      Promise.resolve(completion(null, { refusal: 'I cannot help with that.' })),
    );
    await expect(provider(refusal).generate(messages, signal())).resolves.toMatchObject({
      status: 'insufficient_evidence',
    });
    const garbage = vi.fn<typeof fetch>(() => Promise.resolve(completion('not json')));
    await expect(provider(garbage).generate(messages, signal())).rejects.toMatchObject({
      transient: false,
    });
    // Truncation (e.g. reasoning tokens exhausting the budget) is checked before empty content,
    // and yields an invalid structure so the caller's validation retry runs.
    const truncated = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '' } }] }),
        ),
      ),
    );
    await expect(provider(truncated).generate(messages, signal())).resolves.toEqual({
      status: 'incomplete',
    });
  });

  it('stops when the caller cancels', async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn<typeof fetch>(() => {
      controller.abort(new Error('client disconnected'));
      return Promise.reject(new Error('aborted'));
    });
    await expect(provider(fetchImpl).generate(messages, controller.signal)).rejects.toThrow(
      'aborted',
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('uses jittered backoff (not an immediate retry) when Retry-After is absent', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 503 }))
      .mockResolvedValueOnce(completion(JSON.stringify(answer)));
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.999);
    const started = Date.now();
    await provider(fetchImpl, { retryBaseMs: 200 }).generate(messages, signal());
    random.mockRestore();
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);
  });

  it('can be cancelled while waiting to retry', async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response('{}', { status: 503 })),
    );
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.999);
    const pending = provider(fetchImpl, { retryBaseMs: 10_000 }).generate(
      messages,
      controller.signal,
    );
    setTimeout(() => {
      controller.abort(new Error('client disconnected'));
    }, 30);
    await expect(pending).rejects.toThrow();
    random.mockRestore();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
