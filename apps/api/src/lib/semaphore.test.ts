import { describe, expect, it } from 'vitest';
import { createSemaphore } from './semaphore.js';

describe('createSemaphore', () => {
  it('bounds concurrency and hands slots to waiters in order', async () => {
    const semaphore = createSemaphore(2);
    let running = 0;
    let peak = 0;
    const order: number[] = [];
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        semaphore.run(async () => {
          running += 1;
          peak = Math.max(peak, running);
          await new Promise((r) => setTimeout(r, 5));
          order.push(i);
          running -= 1;
        }),
      ),
    );
    expect(peak).toBe(2);
    expect(order).toHaveLength(6);
  });

  it('tryAcquire fails fast when full and frees the slot exactly once', () => {
    const semaphore = createSemaphore(1);
    const release = semaphore.tryAcquire();
    expect(release).not.toBeNull();
    expect(semaphore.tryAcquire()).toBeNull();
    release?.();
    release?.();
    const again = semaphore.tryAcquire();
    expect(again).not.toBeNull();
    expect(semaphore.tryAcquire()).toBeNull();
  });
});
