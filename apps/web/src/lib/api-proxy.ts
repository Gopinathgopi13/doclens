import 'server-only';
import { randomUUID } from 'node:crypto';
import { API_BASE_PATH, type ErrorCode, type ErrorResponse } from '@doclens/contracts';

/**
 * Same-origin proxy from the browser-facing Next.js server to the private Express API.
 * The browser only ever talks to this origin, so session cookies stay first-party and the
 * API is not exposed to the host network.
 */

// Allowlist: anything else (e.g. internal routing headers) is not forwarded upstream.
const FORWARDED_REQUEST_HEADERS = [
  'accept',
  'accept-language',
  'content-type',
  'cookie',
  'origin',
  'referer',
  'user-agent',
  // Rewritten at the socket level by src/server/forwarded-for.ts so that its rightmost entry
  // is the real client address; the API trusts only that entry (TRUST_PROXY_HOPS).
  'x-forwarded-for',
  // Lets clients retry a question safely (POST /conversations/:id/messages).
  'idempotency-key',
] as const;

// Hop-by-hop headers, and encoding/length headers that are wrong once fetch has decoded the
// body. set-cookie is re-added separately because Headers.forEach would merge multiple values.
const DROPPED_RESPONSE_HEADERS = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'content-encoding',
  'content-length',
  'set-cookie',
]);

const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export interface ProxyOptions {
  apiBaseUrl: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

export function resolveRequestId(header: string | null): string {
  return header !== null && REQUEST_ID_PATTERN.test(header) ? header : randomUUID();
}

/** Returns null when the resolved path escapes the versioned API prefix. */
export function buildUpstreamUrl(requestUrl: URL, apiBaseUrl: string): URL | null {
  // WHATWG URL parsing resolves (percent-encoded) dot segments, so check the result.
  const target = new URL(requestUrl.pathname + requestUrl.search, apiBaseUrl);
  return target.pathname.startsWith(`${API_BASE_PATH}/`) ? target : null;
}

function errorResponse(status: number, code: ErrorCode, message: string, requestId: string) {
  const body: ErrorResponse = { error: { code, message, requestId } };
  return Response.json(body, {
    status,
    headers: { 'x-request-id': requestId, 'cache-control': 'no-store' },
  });
}

function upstreamFailure(error: unknown, clientAborted: boolean, requestId: string): Response {
  const errorName = error instanceof Error ? error.name : 'unknown';
  // The browser went away: nobody will read a response, and it is not a server fault.
  if (clientAborted) {
    return errorResponse(502, 'SERVICE_UNAVAILABLE', 'Request cancelled.', requestId);
  }
  const timedOut = errorName === 'TimeoutError';
  // Log only the failure class and correlation id; request content is never logged.
  console.error(
    JSON.stringify({
      level: 'error',
      msg: timedOut ? 'api proxy upstream timeout' : 'api proxy upstream failure',
      requestId,
      errorName,
    }),
  );
  return timedOut
    ? errorResponse(504, 'SERVICE_UNAVAILABLE', 'The service did not respond in time.', requestId)
    : errorResponse(
        502,
        'SERVICE_UNAVAILABLE',
        'The service is temporarily unavailable. Please try again.',
        requestId,
      );
}

export async function proxyToApi(request: Request, options: ProxyOptions): Promise<Response> {
  const requestId = resolveRequestId(request.headers.get('x-request-id'));
  const target = buildUpstreamUrl(new URL(request.url), options.apiBaseUrl);
  if (target === null) return errorResponse(404, 'NOT_FOUND', 'Not found.', requestId);

  const headers = new Headers({ 'x-request-id': requestId });
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }

  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  // The timeout bounds only the API's think time: it starts once the request body has been
  // fully forwarded (immediately for bodyless requests) and is cleared when response headers
  // arrive. A slow but progressing upload or download is never cut off by it. A stalled
  // client upload is bounded by the Node server's request timeout instead. The transfer stays
  // tied to request.signal, so a client disconnect still cancels it.
  const headersDeadline = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const startDeadline = () => {
    timer ??= setTimeout(() => {
      headersDeadline.abort(new DOMException('API response timed out', 'TimeoutError'));
    }, options.timeoutMs);
  };
  let body: ReadableStream<Uint8Array> | null = null;
  if (hasBody && request.body) {
    body = request.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({ flush: startDeadline }),
    );
  } else {
    startDeadline();
  }
  let upstream: Response;
  try {
    upstream = await (options.fetchImpl ?? fetch)(target, {
      method: request.method,
      headers,
      body,
      // Required by Node's fetch to stream a request body (uploads are not buffered here).
      duplex: 'half',
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.any([request.signal, headersDeadline.signal]),
    } as RequestInit & { duplex: 'half' });
  } catch (error) {
    return upstreamFailure(error, request.signal.aborted, requestId);
  } finally {
    clearTimeout(timer);
  }

  const responseHeaders = new Headers();
  upstream.headers.forEach((value, name) => {
    if (!DROPPED_RESPONSE_HEADERS.has(name)) responseHeaders.set(name, value);
  });
  for (const cookie of upstream.headers.getSetCookie()) {
    responseHeaders.append('set-cookie', cookie);
  }
  return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
}
