import { errorResponseSchema } from '@doclens/contracts';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { poolFor } from '../../test/db-helpers.js';
import {
  authed,
  createTestWorker,
  signupCookie,
  type TestWorker,
} from '../../test/documents-helpers.js';
import { createFakeEmbeddingProvider, createGate } from '../../test/fake-embeddings.js';
import { extractiveAnswer, scriptedGeneration } from '../../test/fake-generation.js';
import { policyPdf } from '../../test/pdf-fixtures.js';
import { ask, buildRagApp, newConversation, readyDocument } from '../../test/rag-helpers.js';

/**
 * Switching the embedding model: the worker re-embeds stored chunk text in the background and
 * swaps the vectors in atomically. No re-upload, chunk ids and text (and so conversations and
 * citations) unchanged, the old vectors stay in use until the swap, and the usual fencing
 * (lease, deletion, replacement) applies.
 */
const OLD = createFakeEmbeddingProvider().provider;
const NEW_MODEL = { model: 'test-alternative-embedding', dimensions: 768 };
const INPATIENT = 'What is the annual limit for inpatient expenses?';

let appPool: pg.Pool;
let workerPool: pg.Pool;
let admin: pg.Pool;
let oldApp: ReturnType<typeof buildRagApp>;
let newApp: ReturnType<typeof buildRagApp>;
let worker: TestWorker;

beforeAll(() => {
  appPool = poolFor('app', 10);
  workerPool = poolFor('worker', 6);
  admin = poolFor('migration', 2);
  oldApp = buildRagApp(appPool, {}, OLD);
  newApp = buildRagApp(appPool, {}, createFakeEmbeddingProvider(NEW_MODEL).provider);
  for (const ctx of [oldApp, newApp])
    ctx.setGeneration(scriptedGeneration(extractiveAnswer).provider);
  worker = createTestWorker(workerPool, admin);
});

afterAll(async () => {
  // The sweep is global: do not leave re-embedding jobs for other test files' documents.
  await admin.query("DELETE FROM ingestion_jobs WHERE kind = 'reembed'");
  await worker.close();
  await Promise.all([oldApp.prisma.$disconnect(), newApp.prisma.$disconnect()]);
  await Promise.all([appPool.end(), workerPool.end(), admin.end()]);
});

async function readyDoc() {
  const cookie = await signupCookie(oldApp.app);
  const doc = await readyDocument(oldApp.app, worker, cookie, policyPdf());
  const versionId = doc.pendingVersion?.id;
  if (!versionId) throw new Error('no version');
  return { cookie, doc, versionId };
}

async function chunksOf(versionId: string) {
  const { rows } = await admin.query<{ id: string; text: string; dims: number }>(
    'SELECT id, text, vector_dims(embedding) AS dims FROM document_chunks WHERE version_id = $1 ORDER BY ordinal',
    [versionId],
  );
  return rows;
}

async function provenance(versionId: string) {
  const { rows } = await admin.query<{
    embedding_model: string;
    embedding_dimensions: number;
    status: string;
  }>(
    'SELECT embedding_model, embedding_dimensions, status::text FROM document_versions WHERE id = $1',
    [versionId],
  );
  return rows[0];
}

async function jobOf(versionId: string) {
  const { rows } = await admin.query<{ kind: string; status: string; target_model: string }>(
    'SELECT kind::text, status::text, target_model FROM ingestion_jobs WHERE version_id = $1',
    [versionId],
  );
  return rows;
}

const enqueue = (spec: { model: string; dimensions: number }) =>
  worker.queue.enqueueReembedding(spec.model, spec.dimensions, 1_000);

describe('re-embedding after an embedding model change', () => {
  it('re-embeds stored documents in place: no re-upload, history and chunks preserved', async () => {
    const { cookie, doc, versionId } = await readyDoc();
    const conversationId = await newConversation(oldApp.app, cookie);
    expect((await ask(oldApp.app, cookie, conversationId, INPATIENT, [doc.id])).status).toBe(200);
    const before = await chunksOf(versionId);
    expect(before.every((c) => c.dims === 1536)).toBe(true);

    // An API already on the new model refuses, with a temporary, explanatory conflict.
    const early = await ask(newApp.app, cookie, conversationId, INPATIENT, [doc.id]);
    expect(early.status).toBe(409);
    expect(errorResponseSchema.parse(early.body).error.message).toMatch(/re-indexed/);

    expect(await enqueue(NEW_MODEL)).toBeGreaterThanOrEqual(1);
    expect(await jobOf(versionId)).toEqual([
      { kind: 'reembed', status: 'queued', target_model: NEW_MODEL.model },
    ]);
    const job = await worker.claimFor(versionId);
    expect(job.kind).toBe('reembed');
    const newProvider = createFakeEmbeddingProvider(NEW_MODEL);
    expect(await worker.process(job, { provider: newProvider.provider })).toBe('reembedded');
    // Stored chunk text was embedded; the PDF was not parsed again.
    expect(newProvider.calls.flat()).toEqual(before.map((c) => c.text));

    const after = await chunksOf(versionId);
    expect(after.map(({ id, text }) => ({ id, text }))).toEqual(
      before.map(({ id, text }) => ({ id, text })),
    );
    expect(after.every((c) => c.dims === NEW_MODEL.dimensions)).toBe(true);
    expect(await provenance(versionId)).toEqual({
      embedding_model: NEW_MODEL.model,
      embedding_dimensions: NEW_MODEL.dimensions,
      status: 'ready',
    });
    expect(await jobOf(versionId)).toEqual([]);

    // The earlier exchange survives: re-embedding does not invalidate conversations.
    const { rows } = await admin.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM messages WHERE conversation_id = $1',
      [conversationId],
    );
    expect(rows[0]?.n).toBe(2);
    const answered = await ask(newApp.app, cookie, conversationId, INPATIENT, [doc.id]);
    expect(answered.status).toBe(200);
    // The old model can no longer query it; nothing is queued again for the new one.
    expect((await ask(oldApp.app, cookie, conversationId, INPATIENT, [doc.id])).status).toBe(409);
    await enqueue(NEW_MODEL);
    expect(await jobOf(versionId)).toEqual([]);
  });

  it('never writes to a document deleted while it was being re-embedded', async () => {
    const { cookie, doc, versionId } = await readyDoc();
    await enqueue(NEW_MODEL);
    const job = await worker.claimFor(versionId);
    const gate = createGate();
    const running = worker.process(job, {
      provider: createFakeEmbeddingProvider({ ...NEW_MODEL, gate: gate.wait }).provider,
    });
    await gate.reached;
    expect((await authed(oldApp.app, cookie).delete(`/api/v1/documents/${doc.id}`)).status).toBe(
      204,
    );
    gate.open();
    expect(['gone', 'stale']).toContain(await running);
    expect(await chunksOf(versionId)).toEqual([]);
    expect(await provenance(versionId)).toBeUndefined();
  });

  it('a failed re-embedding keeps the previous vectors in use and is not retried in a loop', async () => {
    const { cookie, doc, versionId } = await readyDoc();
    await enqueue(NEW_MODEL);
    const job = await worker.claimFor(versionId);
    const failing = createFakeEmbeddingProvider({ ...NEW_MODEL, permanentFailure: true });
    expect(await worker.process(job, { provider: failing.provider })).toBe('failed');
    expect(await provenance(versionId)).toMatchObject({
      embedding_model: OLD.model,
      status: 'ready',
    });
    const conversationId = await newConversation(oldApp.app, cookie);
    expect((await ask(oldApp.app, cookie, conversationId, INPATIENT, [doc.id])).status).toBe(200);

    // Same configuration: the failed job stays (no retry loop). A corrected configuration
    // replaces it with a new job.
    await enqueue(NEW_MODEL);
    expect(await jobOf(versionId)).toEqual([
      { kind: 'reembed', status: 'failed', target_model: NEW_MODEL.model },
    ]);
    await enqueue({ model: 'test-corrected-embedding', dimensions: 512 });
    expect(await jobOf(versionId)).toEqual([
      { kind: 'reembed', status: 'queued', target_model: 'test-corrected-embedding' },
    ]);
    await admin.query('DELETE FROM ingestion_jobs WHERE version_id = $1', [versionId]);
  });

  it('gives the worker no way around the queue function or to change chunk text', async () => {
    const { versionId } = await readyDoc();
    const client = await workerPool.connect();
    try {
      await expect(
        client.query(
          `INSERT INTO ingestion_jobs (owner_id, document_id, version_id, kind, target_model, target_dimensions)
           SELECT owner_id, document_id, id, 'reembed', 'x', 1 FROM document_versions WHERE id = $1`,
          [versionId],
        ),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        client.query("UPDATE document_chunks SET text = 'tampered' WHERE version_id = $1", [
          versionId,
        ]),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      client.release();
    }
    await expect(worker.queue.enqueueReembedding('', 10, 10)).rejects.toThrow();
  });
});
