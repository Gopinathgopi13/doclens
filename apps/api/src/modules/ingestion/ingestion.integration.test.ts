import { documentResponseSchema, type Document } from '@doclens/contracts';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildIntegrationApp } from '../../test/app-helpers.js';
import { poolFor } from '../../test/db-helpers.js';
import {
  authed,
  createTestWorker,
  remainingRows,
  signupCookie,
  upload,
  type TestWorker,
} from '../../test/documents-helpers.js';
import { createFakeEmbeddingProvider, createGate } from '../../test/fake-embeddings.js';
import { hostileTextPdf, policyPdf, scannedPdf, tablePdf } from '../../test/pdf-fixtures.js';
import { PdfTaskError } from './pdf/errors.js';
import { extractPdfIsolated } from './pdf/run-pdf-task.js';

let appPool: pg.Pool;
let workerPool: pg.Pool;
let admin: pg.Pool;
let ctx: ReturnType<typeof buildIntegrationApp>;
let worker: TestWorker;

beforeAll(() => {
  appPool = poolFor('app', 8);
  workerPool = poolFor('worker', 8);
  admin = poolFor('migration', 2);
  ctx = buildIntegrationApp(appPool);
  worker = createTestWorker(workerPool, admin);
});

afterAll(async () => {
  await worker.close();
  await ctx.prisma.$disconnect();
  await Promise.all([appPool.end(), workerPool.end(), admin.end()]);
});

async function uploadDoc(
  cookie: string,
  bytes: Buffer,
  filename = 'policy.pdf',
): Promise<Document> {
  const res = await upload(ctx.app, cookie, bytes, filename);
  expect(res.status).toBe(202);
  return documentResponseSchema.parse(res.body).document;
}

async function getDoc(cookie: string, id: string): Promise<Document> {
  return documentResponseSchema.parse(
    (await authed(ctx.app, cookie).get(`/api/v1/documents/${id}`)).body,
  ).document;
}

const pendingId = (doc: Document) => {
  if (!doc.pendingVersion) throw new Error('no pending version');
  return doc.pendingVersion.id;
};

async function chunksOf(versionId: string) {
  const { rows } = await admin.query<{
    page_number: number;
    ordinal: number;
    text: string;
    dims: number;
  }>(
    'SELECT page_number, ordinal, text, vector_dims(embedding) AS dims FROM document_chunks WHERE version_id = $1 ORDER BY ordinal',
    [versionId],
  );
  return rows;
}

/** Uploads and fully ingests a document; returns it in ready state. */
async function readyDoc(cookie: string, bytes = policyPdf()): Promise<Document> {
  const doc = await uploadDoc(cookie, bytes);
  expect(await worker.process(await worker.claimFor(pendingId(doc)))).toBe('published');
  return getDoc(cookie, doc.id);
}

describe('successful ingestion', () => {
  it('extracts, chunks, embeds and publishes atomically with correct page numbers', async () => {
    const cookie = await signupCookie(ctx.app);
    const uploaded = await uploadDoc(cookie, policyPdf());
    const versionId = pendingId(uploaded);
    const job = await worker.claimFor(versionId);
    expect(Object.keys(job).sort()).toEqual([
      'attempts',
      'documentId',
      'jobId',
      'kind',
      'leaseToken',
      'ownerId',
      'versionId',
    ]);
    expect(job.kind).toBe('ingest');

    expect(await worker.process(job)).toBe('published');
    const doc = await getDoc(cookie, uploaded.id);
    expect(doc).toMatchObject({ status: 'ready', pendingVersion: null });
    expect(doc.activeVersion).toMatchObject({
      id: versionId,
      status: 'ready',
      pageCount: 3,
      errorCode: null,
    });

    const chunks = await chunksOf(versionId);
    expect(chunks.map((c) => c.page_number)).toEqual([1, 2, 3]);
    expect(chunks.map((c) => c.ordinal)).toEqual([0, 1, 2]);
    expect(chunks.every((c) => c.dims === 1536)).toBe(true);
    expect(chunks.find((c) => c.text.includes('50,000 dollars'))?.page_number).toBe(2);
    expect(chunks.find((c) => c.text.includes('within 90 days'))?.page_number).toBe(3);

    const { rows } = await admin.query<{ model: string; dims: number; jobs: number }>(
      `SELECT embedding_model AS model, embedding_dimensions AS dims,
              (SELECT count(*)::int FROM ingestion_jobs WHERE version_id = $1) AS jobs
       FROM document_versions WHERE id = $1`,
      [versionId],
    );
    expect(rows[0]).toEqual({ model: 'test-deterministic-embedding', dims: 1536, jobs: 0 });
  });

  it('keeps table rows with their headers in chunks and surfaces the warning', async () => {
    const cookie = await signupCookie(ctx.app);
    const doc = await readyDoc(cookie, tablePdf());
    const chunks = await chunksOf(doc.activeVersion?.id ?? '');
    expect(chunks[0]?.text).toContain(
      'Plan: Gold; Deductible: 500; Copay: 10; Annual limit: 100000',
    );
    expect(doc.activeVersion?.warnings.map((w) => w.code)).toEqual(['TABLE_RECONSTRUCTED']);
  });

  it('serves the exact original bytes as an authenticated, no-store PDF preview', async () => {
    const cookie = await signupCookie(ctx.app);
    const bytes = policyPdf();
    const doc = await readyDoc(cookie, bytes);
    const res = await authed(ctx.app, cookie)
      .get(`/api/v1/documents/${doc.id}/preview`)
      .buffer(true)
      .parse((response, callback) => {
        const parts: Buffer[] = [];
        response.on('data', (chunk: Buffer) => parts.push(chunk));
        response.on('end', () => {
          callback(null, Buffer.concat(parts));
        });
      });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['content-disposition']).toMatch(/^inline; filename="policy\.pdf"/);
    expect(Buffer.compare(res.body as Buffer, bytes)).toBe(0);

    const stale = await authed(ctx.app, cookie).get(
      `/api/v1/documents/${doc.id}/preview?versionId=00000000-0000-4000-8000-000000000000`,
    );
    expect(stale.status).toBe(409);
  });
});

describe('untrusted text', () => {
  it('ingests literal special tokens as plain text', async () => {
    const cookie = await signupCookie(ctx.app);
    const doc = await readyDoc(cookie, hostileTextPdf());
    const chunks = await chunksOf(doc.activeVersion?.id ?? '');
    expect(chunks.map((c) => c.text).join(' ')).toContain('<|endoftext|>');
  });

  it('stores text whose extraction produced NUL characters and lone surrogates', async () => {
    const cookie = await signupCookie(ctx.app);
    const doc = await uploadDoc(cookie, policyPdf());
    const outcome = await worker.process(await worker.claimFor(pendingId(doc)), {
      extract: () =>
        Promise.resolve({
          pageCount: 1,
          warnings: [],
          pages: [
            {
              pageNumber: 1,
              blocks: [
                { type: 'paragraph', text: 'Broken\u0000font\ud800 mapping in this sentence.' },
                {
                  type: 'table',
                  header: ['Na\u0000me', 'Value'],
                  rows: [
                    ['A', '1'],
                    ['B', '2'],
                  ],
                },
              ],
            },
          ],
        }),
    });
    expect(outcome).toBe('published');
    const chunks = await chunksOf(pendingId(doc));
    expect(chunks[0]?.text).toContain('Brokenfont\ufffd mapping');
    expect(chunks[0]?.text).not.toContain('\u0000');
  });
});

describe('failures and retries', () => {
  it('retries when the parsing thread fails for infrastructure reasons', async () => {
    const cookie = await signupCookie(ctx.app);
    const doc = await uploadDoc(cookie, policyPdf());
    const outcome = await worker.process(await worker.claimFor(pendingId(doc)), {
      extract: () => Promise.reject(new PdfTaskError('PROCESSING_FAILED', 'thread exited')),
    });
    expect(outcome).toBe('retry_scheduled');
  });

  it('rejects a scanned PDF permanently with UNSUPPORTED_PDF and indexes nothing', async () => {
    const cookie = await signupCookie(ctx.app);
    const doc = await uploadDoc(cookie, scannedPdf(), 'scan.pdf');
    expect(await worker.process(await worker.claimFor(pendingId(doc)))).toBe('failed');
    const after = await getDoc(cookie, doc.id);
    expect(after).toMatchObject({ status: 'failed', activeVersion: null });
    expect(after.pendingVersion).toMatchObject({ status: 'failed', errorCode: 'UNSUPPORTED_PDF' });
    expect(await chunksOf(pendingId(doc))).toEqual([]);
  });

  it('retries a transient provider failure with backoff, then succeeds', async () => {
    const cookie = await signupCookie(ctx.app);
    const doc = await uploadDoc(cookie, policyPdf());
    const versionId = pendingId(doc);
    const { provider } = createFakeEmbeddingProvider({ transientFailures: 1 });

    expect(await worker.process(await worker.claimFor(versionId), { provider })).toBe(
      'retry_scheduled',
    );
    const { rows } = await admin.query<{
      status: string;
      attempts: number;
      delayed: boolean;
      lease: string | null;
    }>(
      `SELECT status, attempts, run_after > now() AS delayed, lease_token AS lease FROM ingestion_jobs WHERE version_id = $1`,
      [versionId],
    );
    expect(rows[0]).toEqual({ status: 'queued', attempts: 1, delayed: true, lease: null });
    expect((await getDoc(cookie, doc.id)).pendingVersion?.status).toBe('queued');

    const second = await worker.claimFor(versionId);
    expect(second.attempts).toBe(2);
    expect(await worker.process(second, { provider })).toBe('published');
    expect((await getDoc(cookie, doc.id)).status).toBe('ready');
  });

  it('fails after the last attempt, then the owner can retry from scratch', async () => {
    const cookie = await signupCookie(ctx.app);
    const doc = await uploadDoc(cookie, policyPdf());
    const versionId = pendingId(doc);
    const { provider } = createFakeEmbeddingProvider({ transientFailures: 99 });
    const config = { maxAttempts: 2 };

    expect(await worker.process(await worker.claimFor(versionId), { provider, config })).toBe(
      'retry_scheduled',
    );
    expect(await worker.process(await worker.claimFor(versionId), { provider, config })).toBe(
      'failed',
    );
    const failed = await getDoc(cookie, doc.id);
    expect(failed).toMatchObject({ status: 'failed' });
    expect(failed.pendingVersion?.errorCode).toBe('PROVIDER_UNAVAILABLE');

    const retried = await authed(ctx.app, cookie).post(`/api/v1/documents/${doc.id}/retry`);
    expect(retried.status).toBe(202);
    expect(documentResponseSchema.parse(retried.body).document.status).toBe('processing');
    const job = await worker.claimFor(versionId);
    expect(job.attempts).toBe(1);
    expect(await worker.process(job)).toBe('published');
  });

  it('does not retry permanent provider errors', async () => {
    const cookie = await signupCookie(ctx.app);
    const doc = await uploadDoc(cookie, policyPdf());
    const { provider } = createFakeEmbeddingProvider({ permanentFailure: true });
    expect(await worker.process(await worker.claimFor(pendingId(doc)), { provider })).toBe(
      'failed',
    );
  });

  it('a job re-claimed past its attempt budget (repeated crashes) is failed, not run again', async () => {
    const cookie = await signupCookie(ctx.app);
    const doc = await uploadDoc(cookie, policyPdf());
    const versionId = pendingId(doc);
    await admin.query('UPDATE ingestion_jobs SET attempts = 3 WHERE version_id = $1', [versionId]);
    const job = await worker.claimFor(versionId);
    expect(job.attempts).toBe(4);
    expect(await worker.process(job)).toBe('failed');
    expect((await getDoc(cookie, doc.id)).pendingVersion?.errorCode).toBe('PROCESSING_FAILED');
  });
});

describe('leases, crashes and duplicate delivery', () => {
  it('reclaims a job whose worker crashed, and fences out the crashed worker', async () => {
    const cookie = await signupCookie(ctx.app);
    const doc = await uploadDoc(cookie, policyPdf());
    const versionId = pendingId(doc);

    const crashed = await worker.claimFor(versionId); // claimed, then the worker "dies"
    // Not claimable while the lease is valid.
    expect(await worker.queue.claim()).toBeNull();
    await admin.query(
      `UPDATE ingestion_jobs SET lease_until = now() - interval '1 second' WHERE version_id = $1`,
      [versionId],
    );

    const recovered = await worker.queue.claim();
    expect(recovered).toMatchObject({ jobId: crashed.jobId, attempts: 2 });
    expect(recovered?.leaseToken).not.toBe(crashed.leaseToken);
    if (!recovered) throw new Error('not reclaimed');
    expect(await worker.process(recovered)).toBe('published');

    // The crashed worker comes back and tries to publish with its old lease: nothing happens.
    expect(await worker.process(crashed)).toBe('stale');
    expect((await chunksOf(versionId)).length).toBe(3);
  });

  it('duplicate delivery of a finished job cannot publish twice or duplicate chunks', async () => {
    const cookie = await signupCookie(ctx.app);
    const doc = await uploadDoc(cookie, policyPdf());
    const versionId = pendingId(doc);
    const job = await worker.claimFor(versionId);
    const [first, second] = await Promise.all([worker.process(job), worker.process(job)]);
    expect([first, second].sort()).toEqual(['published', 'stale']);
    expect((await chunksOf(versionId)).length).toBe(3);
  });

  it('a worker that loses its lease mid-job stops and writes nothing', async () => {
    const cookie = await signupCookie(ctx.app);
    const doc = await uploadDoc(cookie, policyPdf());
    const versionId = pendingId(doc);
    const gate = createGate();
    const { provider } = createFakeEmbeddingProvider({ gate: gate.wait });
    const job = await worker.claimFor(versionId);
    const running = worker.process(job, { provider, config: { heartbeatMs: 25 } });
    await gate.reached;
    // Another claim took over (simulated by rotating the token).
    await admin.query(
      `UPDATE ingestion_jobs SET lease_token = gen_random_uuid() WHERE version_id = $1`,
      [versionId],
    );
    await new Promise((r) => setTimeout(r, 100));
    gate.open();
    expect(await running).toBe('stale');
    expect(await chunksOf(versionId)).toEqual([]);
  });

  it('graceful shutdown releases the job without consuming an attempt', async () => {
    const cookie = await signupCookie(ctx.app);
    const doc = await uploadDoc(cookie, policyPdf());
    const versionId = pendingId(doc);
    const shutdown = new AbortController();
    const gate = createGate();
    const { provider } = createFakeEmbeddingProvider({ gate: gate.wait });
    const running = worker.process(await worker.claimFor(versionId), {
      provider,
      shutdown: shutdown.signal,
    });
    await gate.reached;
    shutdown.abort();
    gate.open();
    expect(await running).toBe('released');
    const { rows } = await admin.query<{ status: string; attempts: number }>(
      'SELECT status, attempts FROM ingestion_jobs WHERE version_id = $1',
      [versionId],
    );
    expect(rows[0]).toEqual({ status: 'queued', attempts: 0 });
  });
});

describe('replacement', () => {
  it('keeps serving the old version while the new one processes, then switches atomically', async () => {
    const cookie = await signupCookie(ctx.app);
    const v1 = await readyDoc(cookie, policyPdf());
    const v1Id = v1.activeVersion?.id ?? '';
    // A conversation that used v1 (selected document + retrieved chunk).
    const { rows: chunk } = await admin.query<{ id: string; owner_id: string }>(
      'SELECT id, owner_id FROM document_chunks WHERE version_id = $1 LIMIT 1',
      [v1Id],
    );
    const owner = chunk[0]?.owner_id ?? '';
    const { rows: conv } = await admin.query<{ id: string }>(
      "INSERT INTO conversations (owner_id, title) VALUES ($1, 'about v1') RETURNING id",
      [owner],
    );
    const conversationId = conv[0]?.id ?? '';
    await admin.query(
      'INSERT INTO conversation_documents (owner_id, conversation_id, document_id) VALUES ($1, $2, $3)',
      [owner, conversationId, v1.id],
    );
    const { rows: msg } = await admin.query<{ id: string }>(
      "INSERT INTO messages (owner_id, conversation_id, role, answer_status, content) VALUES ($1, $2, 'assistant', 'answered', 'old answer') RETURNING id",
      [owner, conversationId],
    );
    await admin.query(
      'INSERT INTO message_sources (owner_id, message_id, version_id, chunk_id) VALUES ($1, $2, $3, $4)',
      [owner, msg[0]?.id, v1Id, chunk[0]?.id],
    );

    const replaced = await upload(
      ctx.app,
      cookie,
      tablePdf(),
      'v2.pdf',
      `/api/v1/documents/${v1.id}/versions`,
    );
    expect(replaced.status).toBe(202);
    const during = documentResponseSchema.parse(replaced.body).document;
    expect(during).toMatchObject({ status: 'replacing' });
    expect(during.activeVersion?.id).toBe(v1Id);
    const preview = await authed(ctx.app, cookie).get(`/api/v1/documents/${v1.id}/preview`);
    expect(preview.headers['x-document-version']).toBe(v1Id);

    expect(await worker.process(await worker.claimFor(pendingId(during)))).toBe('published');
    const after = await getDoc(cookie, v1.id);
    expect(after).toMatchObject({ status: 'ready', pendingVersion: null });
    expect(after.activeVersion).toMatchObject({ id: pendingId(during), versionNo: 2 });

    const { rows: leftovers } = await admin.query<{
      versions: number;
      chunks: number;
      jobs: number;
      conversations: number;
    }>(
      `SELECT (SELECT count(*)::int FROM document_versions WHERE id = $1) AS versions,
              (SELECT count(*)::int FROM document_chunks WHERE version_id = $1) AS chunks,
              (SELECT count(*)::int FROM ingestion_jobs WHERE document_id = $2) AS jobs,
              (SELECT count(*)::int FROM conversations WHERE id = $3) AS conversations`,
      [v1Id, v1.id, conversationId],
    );
    expect(leftovers[0]).toEqual({ versions: 0, chunks: 0, jobs: 0, conversations: 0 });
  });

  it('a failed replacement leaves the previous version active and searchable', async () => {
    const cookie = await signupCookie(ctx.app);
    const v1 = await readyDoc(cookie, policyPdf());
    const replaced = await upload(
      ctx.app,
      cookie,
      scannedPdf(),
      'scan.pdf',
      `/api/v1/documents/${v1.id}/versions`,
    );
    const pending = pendingId(documentResponseSchema.parse(replaced.body).document);
    expect(await worker.process(await worker.claimFor(pending))).toBe('failed');

    const after = await getDoc(cookie, v1.id);
    expect(after.status).toBe('replace_failed');
    expect(after.activeVersion?.id).toBe(v1.activeVersion?.id);
    expect(after.pendingVersion).toMatchObject({ status: 'failed', errorCode: 'UNSUPPORTED_PDF' });
    expect((await chunksOf(v1.activeVersion?.id ?? '')).length).toBe(3);

    // Discarding the failed replacement keeps the active version.
    expect(
      (await authed(ctx.app, cookie).delete(`/api/v1/documents/${v1.id}/pending`)).status,
    ).toBe(204);
    const restored = await getDoc(cookie, v1.id);
    expect(restored).toMatchObject({ status: 'ready', pendingVersion: null });
    expect(restored.activeVersion?.id).toBe(v1.activeVersion?.id);
  });

  it('a replacement discarded while processing is not published', async () => {
    const cookie = await signupCookie(ctx.app);
    const v1 = await readyDoc(cookie, policyPdf());
    const replaced = await upload(
      ctx.app,
      cookie,
      tablePdf(),
      'v2.pdf',
      `/api/v1/documents/${v1.id}/versions`,
    );
    const pending = pendingId(documentResponseSchema.parse(replaced.body).document);
    const gate = createGate();
    const { provider } = createFakeEmbeddingProvider({ gate: gate.wait });
    const running = worker.process(await worker.claimFor(pending), { provider });
    await gate.reached;
    expect(
      (await authed(ctx.app, cookie).delete(`/api/v1/documents/${v1.id}/pending`)).status,
    ).toBe(204);
    gate.open();
    expect(await running).toBe('stale');
    const after = await getDoc(cookie, v1.id);
    expect(after.activeVersion?.id).toBe(v1.activeVersion?.id);
    expect(await chunksOf(pending)).toEqual([]);
  });

  it('discarding the pending version of a never-ready document removes the document', async () => {
    const cookie = await signupCookie(ctx.app);
    const doc = await uploadDoc(cookie, policyPdf());
    expect(
      (await authed(ctx.app, cookie).delete(`/api/v1/documents/${doc.id}/pending`)).status,
    ).toBe(204);
    expect((await authed(ctx.app, cookie).get(`/api/v1/documents/${doc.id}`)).status).toBe(404);
  });
});

describe('hard deletion', () => {
  it('removes document, bytes, versions, chunks, embeddings, jobs and dependent conversations', async () => {
    const cookie = await signupCookie(ctx.app);
    const doc = await readyDoc(cookie, policyPdf());
    const { rows } = await admin.query<{ owner_id: string }>(
      'SELECT owner_id FROM documents WHERE id = $1',
      [doc.id],
    );
    const owner = rows[0]?.owner_id ?? '';
    const { rows: conv } = await admin.query<{ id: string }>(
      "INSERT INTO conversations (owner_id, title) VALUES ($1, 'c') RETURNING id",
      [owner],
    );
    await admin.query(
      'INSERT INTO conversation_documents (owner_id, conversation_id, document_id) VALUES ($1, $2, $3)',
      [owner, conv[0]?.id, doc.id],
    );

    expect((await authed(ctx.app, cookie).delete(`/api/v1/documents/${doc.id}`)).status).toBe(204);
    expect(await remainingRows(admin, doc.id)).toEqual({
      documents: 0,
      versions: 0,
      chunks: 0,
      jobs: 0,
      conversation_links: 0,
    });
    const { rowCount } = await admin.query('SELECT 1 FROM conversations WHERE id = $1', [
      conv[0]?.id,
    ]);
    expect(rowCount).toBe(0);
    expect((await authed(ctx.app, cookie).get(`/api/v1/documents/${doc.id}/preview`)).status).toBe(
      404,
    );
  });

  it('deletion during PDF extraction: the worker cannot resurrect anything', async () => {
    const cookie = await signupCookie(ctx.app);
    const doc = await uploadDoc(cookie, policyPdf());
    const gate = createGate();
    const running = worker.process(await worker.claimFor(pendingId(doc)), {
      extract: async (bytes, signal) => {
        await gate.wait();
        return extractPdfIsolated(
          bytes,
          { maxPages: 50, timeoutMs: 20_000, memoryMb: 256 },
          signal,
        );
      },
    });
    await gate.reached;
    expect((await authed(ctx.app, cookie).delete(`/api/v1/documents/${doc.id}`)).status).toBe(204);
    gate.open();
    expect(await running).toBe('gone');
    expect(await remainingRows(admin, doc.id)).toEqual({
      documents: 0,
      versions: 0,
      chunks: 0,
      jobs: 0,
      conversation_links: 0,
    });
  });

  it('deletion during embedding generation: the worker cannot resurrect anything', async () => {
    const cookie = await signupCookie(ctx.app);
    const doc = await uploadDoc(cookie, policyPdf());
    const gate = createGate();
    const { provider } = createFakeEmbeddingProvider({ gate: gate.wait });
    const running = worker.process(await worker.claimFor(pendingId(doc)), { provider });
    await gate.reached;
    expect((await authed(ctx.app, cookie).delete(`/api/v1/documents/${doc.id}`)).status).toBe(204);
    gate.open();
    expect(await running).toBe('gone');
    expect(await remainingRows(admin, doc.id)).toEqual({
      documents: 0,
      versions: 0,
      chunks: 0,
      jobs: 0,
      conversation_links: 0,
    });
  });
});

describe('database privileges for ingestion', () => {
  it('only the worker can claim, and the queue role cannot read documents', async () => {
    await expect(appPool.query('SELECT * FROM ingestion_claim_job(60)')).rejects.toMatchObject({
      code: '42501',
    });
    const { rows } = await admin.query<Record<string, boolean>>(
      `SELECT has_function_privilege('doclens_worker', 'ingestion_claim_job(integer)', 'EXECUTE') AS worker_claim,
              has_table_privilege('doclens_queue', 'documents', 'SELECT') AS queue_documents,
              has_table_privilege('doclens_queue', 'document_versions', 'SELECT') AS queue_versions,
              has_table_privilege('doclens_queue', 'document_chunks', 'SELECT') AS queue_chunks,
              has_column_privilege('doclens_worker', 'messages', 'content', 'SELECT') AS worker_message_content,
              has_column_privilege('doclens_worker', 'messages', 'conversation_id', 'SELECT') AS worker_message_conversation,
              has_table_privilege('doclens_worker', 'users', 'SELECT') AS worker_users,
              has_table_privilege('doclens_worker', 'documents', 'INSERT') AS worker_insert_documents`,
    );
    expect(rows[0]).toEqual({
      worker_claim: true,
      queue_documents: false,
      queue_versions: false,
      queue_chunks: false,
      worker_message_content: false,
      worker_message_conversation: true,
      worker_users: false,
      worker_insert_documents: false,
    });
  });

  it('the claim function rejects out-of-range leases', async () => {
    await expect(workerPool.query('SELECT * FROM ingestion_claim_job(1)')).rejects.toMatchObject({
      code: '22023',
    });
  });
});
