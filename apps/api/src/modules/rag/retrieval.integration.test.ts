import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withOwner } from '../../db/owner-context.js';
import { createPrismaClient, type PrismaClient } from '../../db/prisma.js';
import { createOwnedGraph, createUser, poolFor } from '../../test/db-helpers.js';
import { keywordCandidates } from './retrieval.js';

let app: pg.Pool;
let admin: pg.Pool;
let prisma: PrismaClient;

beforeAll(() => {
  app = poolFor('app', 2);
  admin = poolFor('migration', 2);
  prisma = createPrismaClient(app);
});

afterAll(async () => {
  await prisma.$disconnect();
  await Promise.all([app.end(), admin.end()]);
});

describe('keyword retrieval', () => {
  it('treats "-term" as an ordinary term, never as a negation that matches everything else', async () => {
    const owner = await createUser(app);
    const graph = await createOwnedGraph(admin, owner);
    await admin.query(
      `INSERT INTO document_chunks (owner_id, document_id, version_id, page_number, ordinal, text, embedding)
       SELECT $1, $2, $3, 2, 1, 'Unrelated text about parking permits.', embedding FROM document_chunks WHERE id = $4`,
      [owner, graph.documentId, graph.versionId, graph.chunkId],
    );
    const rows = await withOwner(prisma, owner, (tx) =>
      keywordCandidates(tx, [graph.versionId], 'zzzz -inpatient', 20),
    );
    // Only the chunk containing "inpatient" matches; the parking chunk must not.
    expect(rows.map((r) => r.id)).toEqual([graph.chunkId]);
  });

  it('matches across stemmed forms and returns nothing for stop-word-only queries', async () => {
    const owner = await createUser(app);
    const graph = await createOwnedGraph(admin, owner);
    const covered = await withOwner(prisma, owner, (tx) =>
      keywordCandidates(tx, [graph.versionId], 'covering expenses', 20),
    );
    expect(covered.map((r) => r.id)).toEqual([graph.chunkId]);
    const none = await withOwner(prisma, owner, (tx) =>
      keywordCandidates(tx, [graph.versionId], 'what is the', 20),
    );
    expect(none).toEqual([]);
  });
});
