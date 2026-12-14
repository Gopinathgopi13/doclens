import { setTimeout as sleep } from 'node:timers/promises';
import type { Logger } from '../../infrastructure/logger.js';
import type { ClaimedJob, JobQueue } from './queue.js';

export interface WorkerLoopOptions {
  claim: () => Promise<ClaimedJob | null>;
  process: (job: ClaimedJob) => Promise<unknown>;
  concurrency: number;
  pollIntervalMs: number;
  /** Aborting stops claiming; in-flight jobs keep running until they finish. */
  stop: AbortSignal;
  logger: Logger;
}

/**
 * Claims and runs up to `concurrency` jobs at a time. When idle it polls with jitter so that
 * several workers do not hit the database in lockstep. Resolves after `stop` aborts and every
 * in-flight job has settled.
 */
export async function runWorkerLoop(options: WorkerLoopOptions): Promise<void> {
  const active = new Set<Promise<unknown>>();
  const idle = () =>
    sleep(options.pollIntervalMs * (0.75 + Math.random() * 0.5), undefined, {
      signal: options.stop,
    }).catch(() => undefined);

  while (!options.stop.aborted) {
    if (active.size >= options.concurrency) {
      await Promise.race(active);
      continue;
    }
    let job: ClaimedJob | null;
    try {
      job = await options.claim();
    } catch (error) {
      options.logger.warn({ errorName: (error as Error).name }, 'claiming a job failed');
      await idle();
      continue;
    }
    if (!job) {
      await idle();
      continue;
    }
    const run = options
      .process(job)
      .catch((error: unknown) => {
        options.logger.error(
          { errorName: (error as Error).name, jobId: job.jobId },
          'job processing crashed',
        );
      })
      .finally(() => active.delete(run));
    active.add(run);
  }
  await Promise.allSettled(active);
}

/**
 * Wraps `claim` so that, when there is no job, the worker periodically queues re-embedding of
 * documents stored with another embedding model or length than its own (at most once per
 * `intervalMs`, `batch` documents at a time). New uploads are always claimed first.
 */
export function claimWithReembedSweep(
  queue: Pick<JobQueue, 'claim' | 'enqueueReembedding'>,
  options: {
    model: string;
    dimensions: number;
    intervalMs: number;
    batch: number;
    logger: Logger;
    now?: () => number;
  },
): () => Promise<ClaimedJob | null> {
  const now = options.now ?? Date.now;
  let nextSweep = 0;
  return async () => {
    const job = await queue.claim();
    if (job || now() < nextSweep) return job;
    nextSweep = now() + options.intervalMs;
    const queued = await queue.enqueueReembedding(options.model, options.dimensions, options.batch);
    if (queued === 0) return null;
    options.logger.info(
      { queued, model: options.model, dimensions: options.dimensions },
      'queued re-embedding for documents stored with another embedding model',
    );
    return queue.claim();
  };
}
