import { errorResponseSchema, type ErrorCode } from '@doclens/contracts';
import type { z } from 'zod';

/** A failed API call with the server's machine-readable code and safe message. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode | 'NETWORK_ERROR',
    message: string,
    readonly requestId?: string,
    readonly details?: { path: string; message: string }[],
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const BASE = '/api/v1';

export async function toApiError(response: Response): Promise<ApiError> {
  const body: unknown = await response.json().catch(() => null);
  const parsed = errorResponseSchema.safeParse(body);
  if (parsed.success) {
    const { code, message, requestId, details } = parsed.data.error;
    return new ApiError(response.status, code, message, requestId, details);
  }
  return new ApiError(response.status, 'INTERNAL_ERROR', 'Something went wrong. Please try again.');
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

/**
 * Same-origin JSON request through the web proxy. The session cookie travels automatically
 * (HttpOnly, never readable here); responses are validated against the shared contracts.
 */
export async function api<T>(
  path: string,
  schema: z.ZodType<T> | null,
  options: RequestOptions = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${BASE}${path}`, {
      method: options.method ?? 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...options.headers,
      },
      body: options.body === undefined ? null : JSON.stringify(options.body),
      signal: options.signal ?? null,
    });
  } catch (error) {
    // Cancellation and deadline expiry are reported as themselves, not as connection problems.
    const name = (error as { name?: string }).name;
    if (name === 'AbortError' || name === 'TimeoutError') throw error;
    throw new ApiError(
      0,
      'NETWORK_ERROR',
      'Cannot reach DocLens. Check your connection and try again.',
    );
  }
  if (!response.ok) throw await toApiError(response);
  if (schema === null || response.status === 204) return undefined as T;
  return schema.parse(await response.json());
}

/** Uploads a PDF with progress reporting (fetch cannot report upload progress). */
export function uploadPdf<T>(
  path: string,
  file: File,
  schema: z.ZodType<T>,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${BASE}${path}`);
    xhr.withCredentials = true;
    xhr.responseType = 'text';
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    xhr.onerror = () => {
      reject(
        new ApiError(
          0,
          'NETWORK_ERROR',
          'The upload was interrupted. Check your connection and try again.',
        ),
      );
    };
    xhr.onabort = () => {
      reject(new DOMException('Upload cancelled', 'AbortError'));
    };
    xhr.onload = () => {
      const response = new Response(xhr.responseText, {
        status: xhr.status,
        headers: { 'content-type': 'application/json' },
      });
      if (xhr.status >= 200 && xhr.status < 300) {
        response
          .json()
          .then((body) => {
            resolve(schema.parse(body));
          })
          .catch(reject);
      } else {
        void toApiError(response).then(reject);
      }
    };
    if (signal?.aborted) {
      reject(new DOMException('Upload cancelled', 'AbortError'));
      return;
    }
    signal?.addEventListener(
      'abort',
      () => {
        xhr.abort();
      },
      { once: true },
    );
    const form = new FormData();
    form.append('file', file, file.name);
    xhr.send(form);
  });
}

/** A short, user-facing message for any error thrown by the helpers above. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return 'Something went wrong. Please try again.';
}
