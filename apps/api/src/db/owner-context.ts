import { z } from 'zod';
import type { PrismaClient } from './prisma.js';

export type OwnerTransaction = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];

const ownerIdSchema = z.uuid();

/**
 * Runs `work` in a transaction whose RLS owner context is `ownerId`.
 *
 * Invariants:
 * - ownerId must come from the authenticated session (server-derived), never from input.
 * - set_config(..., true) is transaction-local: the setting ends with COMMIT or ROLLBACK, so a
 *   pooled connection handed to the next request carries no owner context (default deny).
 * - All owner-scoped reads and writes must happen on `tx`; queries outside it run with no
 *   owner context and see nothing.
 */
export async function withOwner<T>(
  prisma: PrismaClient,
  ownerId: string,
  work: (tx: OwnerTransaction) => Promise<T>,
  options: { timeoutMs?: number } = {},
): Promise<T> {
  const owner = ownerIdSchema.parse(ownerId);
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.current_owner_id', ${owner}, true)`;
      return work(tx);
    },
    { timeout: options.timeoutMs ?? 10_000, maxWait: 10_000 },
  );
}
