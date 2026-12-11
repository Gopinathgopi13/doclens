/** Counting semaphore for bounding concurrent expensive work within one process. */
export interface Semaphore {
  /** Takes a slot immediately or returns null when all are busy. */
  tryAcquire(): (() => void) | null;
  /** Runs `work` once a slot is free, releasing it afterwards. */
  run<T>(work: () => Promise<T>): Promise<T>;
}

export function createSemaphore(limit: number): Semaphore {
  let active = 0;
  const waiting: (() => void)[] = [];

  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else active -= 1;
  };
  const releaseOnce = () => {
    let released = false;
    return () => {
      if (!released) {
        released = true;
        release();
      }
    };
  };

  return {
    tryAcquire() {
      if (active >= limit) return null;
      active += 1;
      return releaseOnce();
    },
    async run(work) {
      if (active < limit) active += 1;
      else await new Promise<void>((resolve) => waiting.push(resolve));
      const done = releaseOnce();
      try {
        return await work();
      } finally {
        done();
      }
    },
  };
}
