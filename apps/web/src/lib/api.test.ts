import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from './api';

describe('api', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reports a deadline expiry as a timeout, not as a connection problem', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new DOMException('deadline', 'TimeoutError')));
    await expect(api('/x', null)).rejects.toMatchObject({ name: 'TimeoutError' });
  });

  it('reports other fetch failures as a network error', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
    await expect(api('/x', null)).rejects.toBeInstanceOf(ApiError);
    await expect(api('/x', null)).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });
});
