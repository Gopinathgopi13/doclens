import { describe, expect, it, vi } from 'vitest';
import { newUuid } from './uuid';

describe('newUuid', () => {
  it('produces distinct v4 UUIDs, also where randomUUID is unavailable (plain HTTP)', () => {
    vi.stubGlobal('isSecureContext', false);
    const ids = new Set(Array.from({ length: 50 }, () => newUuid()));
    expect(ids.size).toBe(50);
    for (const id of ids)
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    vi.unstubAllGlobals();
  });
});
