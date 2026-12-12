import { describe, expect, it } from 'vitest';
import { parseRetryAfterMs } from './retry-after.js';

const NOW = Date.parse('2026-12-12T10:00:00Z');

describe('parseRetryAfterMs', () => {
  it.each([
    [null, undefined],
    ['', undefined],
    ['   ', undefined],
    ['soon', undefined],
    ['1.5', undefined],
    ['-3', undefined],
    ['2026-12-12', undefined],
    ['0', 0],
    ['2', 2_000],
    ['9999', 30_000],
    ['Sat, 12 Dec 2026 10:00:05 GMT', 5_000],
    ['Sat, 12 Dec 2026 09:59:00 GMT', 0],
    ['Sat, 12 Dec 2026 12:00:00 GMT', 30_000],
    ['Xyz, 99 Foo 2026 10:00:05 GMT', undefined],
  ] as const)('%j → %j', (header, expected) => {
    expect(parseRetryAfterMs(header, 30_000, NOW)).toBe(expected);
  });
});
