import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorResponseSchema } from '@doclens/contracts';
import { buildUpstreamUrl, proxyToApi, resolveRequestId } from './api-proxy';

const API = 'http://api.internal:4000';

afterEach(() => {
  vi.restoreAllMocks();
});

function fakeFetch(response: Response) {
  return vi.fn<typeof fetch>().mockResolvedValue(response);
}

describe('buildUpstreamUrl', () => {
  it('maps versioned API paths and keeps the query string', () => {
    const url = buildUpstreamUrl(new URL('http://web/api/v1/health/ready?x=1'), API);
    expect(url?.toString()).toBe(`${API}/api/v1/health/ready?x=1`);
  });

  it('rejects encoded dot segments that escape the API prefix', () => {
    expect(buildUpstreamUrl(new URL('http://web/api/v1/%2e%2e/%2e%2e/admin'), API)).toBeNull();
  });
});

describe('resolveRequestId', () => {
  it('keeps a well-formed id and replaces a malformed one', () => {
    expect(resolveRequestId('abc-123')).toBe('abc-123');
    const generated = resolveRequestId('bad id\n');
    expect(generated).not.toBe('bad id\n');
    expect(generated).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('proxyToApi', () => {
  it('forwards only allowlisted headers plus a request id', async () => {
    const fetchImpl = fakeFetch(new Response('{}', { status: 200 }));
    const request = new Request('http://web/api/v1/health/live', {
      headers: { cookie: 'sid=1', 'x-internal-secret': 'nope', 'x-request-id': 'req-1' },
    });

    await proxyToApi(request, { apiBaseUrl: API, timeoutMs: 1_000, fetchImpl });

    const init = fetchImpl.mock.calls[0]?.[1];
    const sent = new Headers(init?.headers);
    expect(sent.get('cookie')).toBe('sid=1');
    expect(sent.get('x-request-id')).toBe('req-1');
    expect(sent.has('x-internal-secret')).toBe(false);
  });

  it('preserves multiple set-cookie headers and drops hop-by-hop headers', async () => {
    const upstreamHeaders = new Headers({ connection: 'keep-alive', 'x-request-id': 'r' });
    upstreamHeaders.append('set-cookie', 'a=1; HttpOnly');
    upstreamHeaders.append('set-cookie', 'b=2; HttpOnly');
    const fetchImpl = fakeFetch(new Response(null, { status: 204, headers: upstreamHeaders }));

    const response = await proxyToApi(
      new Request('http://web/api/v1/auth/logout', { method: 'POST' }),
      { apiBaseUrl: API, timeoutMs: 1_000, fetchImpl },
    );

    expect(response.status).toBe(204);
    expect(response.headers.getSetCookie()).toEqual(['a=1; HttpOnly', 'b=2; HttpOnly']);
    expect(response.headers.has('connection')).toBe(false);
  });

  it('returns the error envelope when the API is unreachable', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const response = await proxyToApi(new Request('http://web/api/v1/health/ready'), {
      apiBaseUrl: API,
      timeoutMs: 1_000,
      fetchImpl,
    });

    expect(response.status).toBe(502);
    const body = errorResponseSchema.parse(await response.json());
    expect(body.error.code).toBe('SERVICE_UNAVAILABLE');
    expect(response.headers.get('x-request-id')).toBe(body.error.requestId);
  });

  it('returns 404 without calling the API for paths outside the prefix', async () => {
    const fetchImpl = fakeFetch(new Response(null));
    const response = await proxyToApi(new Request('http://web/api/v1/%2e%2e/secret'), {
      apiBaseUrl: API,
      timeoutMs: 1_000,
      fetchImpl,
    });
    expect(response.status).toBe(404);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('returns 504 when the API does not send response headers in time', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetchImpl = vi.fn<typeof fetch>(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason as Error);
          });
        }),
    );

    const response = await proxyToApi(new Request('http://web/api/v1/health/ready'), {
      apiBaseUrl: API,
      timeoutMs: 20,
      fetchImpl,
    });

    expect(response.status).toBe(504);
    expect(errorResponseSchema.parse(await response.json()).error.code).toBe('SERVICE_UNAVAILABLE');
  });

  it('does not abort a response body that is still streaming after the timeout', async () => {
    let upstreamSignal: AbortSignal | undefined;
    const fetchImpl = vi.fn<typeof fetch>((_input, init) => {
      upstreamSignal = init?.signal ?? undefined;
      return Promise.resolve(new Response('streaming body', { status: 200 }));
    });

    const response = await proxyToApi(new Request('http://web/api/v1/documents/1/preview'), {
      apiBaseUrl: API,
      timeoutMs: 20,
      fetchImpl,
    });
    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(upstreamSignal?.aborted).toBe(false);
    expect(await response.text()).toBe('streaming body');
  });

  it('does not log an error when the client disconnects', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const client = new AbortController();
    client.abort();
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new DOMException('aborted', 'AbortError'));

    await proxyToApi(new Request('http://web/api/v1/health/ready', { signal: client.signal }), {
      apiBaseUrl: API,
      timeoutMs: 1_000,
      fetchImpl,
    });

    expect(consoleError).not.toHaveBeenCalled();
  });
});
