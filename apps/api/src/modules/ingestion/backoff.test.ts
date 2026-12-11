import { describe, expect, it } from 'vitest';
import { backoffDelayMs } from './backoff.js';

describe('backoffDelayMs', () => {
  it('grows exponentially, is capped, and is fully jittered', () => {
    expect(backoffDelayMs(1, 1000, 60_000, () => 0.999)).toBe(999);
    expect(backoffDelayMs(4, 1000, 60_000, () => 0.999)).toBe(7992);
    expect(backoffDelayMs(20, 1000, 60_000, () => 0.999)).toBe(59_940);
    expect(backoffDelayMs(5, 1000, 60_000, () => 0)).toBe(0);
  });
});
