import { describe, expect, it, vi } from 'vitest';
import { createLogger } from '../../infrastructure/logger.js';
import type { ClaimedJob } from './queue.js';
import { claimWithReembedSweep } from './worker-loop.js';

const job: ClaimedJob = {
  jobId: 'j',
  ownerId: 'o',
  documentId: 'd',
  versionId: 'v',
  leaseToken: 't',
  attempts: 1,
  kind: 'ingest',
};

function setup(claims: (ClaimedJob | null)[], queued: number[]) {
  let clock = 0;
  const queue = {
    claim: vi.fn(() => Promise.resolve(claims.shift() ?? null)),
    enqueueReembedding: vi.fn(() => Promise.resolve(queued.shift() ?? 0)),
  };
  const claim = claimWithReembedSweep(queue, {
    model: 'm',
    dimensions: 8,
    intervalMs: 1_000,
    batch: 5,
    logger: createLogger({ level: 'silent', service: 'worker' }),
    now: () => clock,
  });
  return { queue, claim, advance: (ms: number) => (clock += ms) };
}

describe('claimWithReembedSweep', () => {
  it('claims waiting jobs first and sweeps only when idle', async () => {
    const { queue, claim } = setup([job], []);
    await expect(claim()).resolves.toBe(job);
    expect(queue.enqueueReembedding).not.toHaveBeenCalled();
  });

  it('when idle, queues re-embedding for its own model and claims the result', async () => {
    const reembed = { ...job, kind: 'reembed' as const };
    const { queue, claim } = setup([null, reembed], [3]);
    await expect(claim()).resolves.toBe(reembed);
    expect(queue.enqueueReembedding).toHaveBeenCalledWith('m', 8, 5);
  });

  it('sweeps at most once per interval', async () => {
    const { queue, claim, advance } = setup([], []);
    await claim();
    await claim();
    expect(queue.enqueueReembedding).toHaveBeenCalledTimes(1);
    advance(1_000);
    await claim();
    expect(queue.enqueueReembedding).toHaveBeenCalledTimes(2);
  });
});
