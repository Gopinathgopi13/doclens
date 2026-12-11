import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  documentResponseSchema,
  errorResponseSchema,
  listDocumentsResponseSchema,
} from '@doclens/contracts';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildIntegrationApp, TEST_LIMITS, WEB_ORIGIN } from '../../test/app-helpers.js';
import { poolFor } from '../../test/db-helpers.js';
import { authed, signupCookie, upload } from '../../test/documents-helpers.js';
import {
  corruptPdf,
  encryptedPdf,
  manyPagesPdf,
  policyPdf,
  tablePdf,
} from '../../test/pdf-fixtures.js';
import { inspectPdfIsolated } from '../ingestion/pdf/run-pdf-task.js';

let appPool: pg.Pool;
let admin: pg.Pool;
let ctx: ReturnType<typeof buildIntegrationApp>;

beforeAll(() => {
  appPool = poolFor('app', 8);
  admin = poolFor('migration', 2);
  ctx = buildIntegrationApp(appPool);
});

afterAll(async () => {
  await ctx.prisma.$disconnect();
  await Promise.all([appPool.end(), admin.end()]);
});

const errorCode = (res: request.Response) => errorResponseSchema.parse(res.body).error.code;

describe('upload', () => {
  it('accepts a valid PDF with 202 and stores document, pending version and job atomically', async () => {
    const cookie = await signupCookie(ctx.app);
    const bytes = policyPdf();
    const res = await upload(ctx.app, cookie, bytes, '../Acme Policy.pdf');

    expect(res.status).toBe(202);
    const { document } = documentResponseSchema.parse(res.body);
    expect(document).toMatchObject({
      title: 'Acme Policy',
      status: 'processing',
      activeVersion: null,
    });
    expect(document.pendingVersion).toMatchObject({
      versionNo: 1,
      filename: 'Acme Policy.pdf',
      byteSize: bytes.length,
      status: 'queued',
      pageCount: null,
    });
    expect(res.headers['cache-control']).toBe('no-store');

    const { rows } = await admin.query<{
      sha: string;
      size: number;
      job_status: string;
      same: boolean;
    }>(
      `SELECT encode(v.sha256, 'hex') AS sha, octet_length(v.original_bytes) AS size, j.status AS job_status,
              v.original_bytes = $2 AS same
       FROM document_versions v JOIN ingestion_jobs j ON j.version_id = v.id WHERE v.document_id = $1`,
      [document.id, bytes],
    );
    expect(rows[0]).toMatchObject({ size: bytes.length, job_status: 'queued', same: true });
    expect(rows[0]?.sha).toMatch(/^[0-9a-f]{64}$/);
  });

  it('lists and fetches metadata only: never bytes, text or embeddings', async () => {
    const cookie = await signupCookie(ctx.app);
    const created = documentResponseSchema.parse(
      (await upload(ctx.app, cookie, tablePdf(), 'table.pdf')).body,
    ).document;
    const list = await authed(ctx.app, cookie).get('/api/v1/documents');
    expect(list.status).toBe(200);
    const body = listDocumentsResponseSchema.parse(list.body);
    expect(body.documents.map((d) => d.id)).toEqual([created.id]);
    expect(body.usage).toMatchObject({ documentCount: 1, documentLimit: TEST_LIMITS.maxDocuments });
    expect(body.usage.storedBytes).toBe(tablePdf().length);
    expect(JSON.stringify(list.body)).not.toMatch(/originalBytes|original_bytes|embedding|JVBER/);

    const one = await authed(ctx.app, cookie).get(`/api/v1/documents/${created.id}`);
    expect(documentResponseSchema.parse(one.body).document.id).toBe(created.id);
  });

  it('paginates with an opaque cursor and bounds the page size', async () => {
    const cookie = await signupCookie(ctx.app);
    for (let i = 0; i < 3; i += 1) await upload(ctx.app, cookie, policyPdf(), `p${String(i)}.pdf`);
    const first = listDocumentsResponseSchema.parse(
      (await authed(ctx.app, cookie).get('/api/v1/documents?limit=2')).body,
    );
    expect(first.documents).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    const second = listDocumentsResponseSchema.parse(
      (
        await authed(ctx.app, cookie).get(
          `/api/v1/documents?limit=2&cursor=${first.nextCursor ?? ''}`,
        )
      ).body,
    );
    expect(second.documents).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.documents, ...second.documents].map((d) => d.id)).size).toBe(3);
    expect((await authed(ctx.app, cookie).get('/api/v1/documents?limit=500')).status).toBe(400);
    expect((await authed(ctx.app, cookie).get('/api/v1/documents?cursor=garbage')).status).toBe(
      400,
    );
  });

  it.each([
    ['a non-PDF signature', Buffer.from('GIF89a this is an image, not a pdf'), 'INVALID_PDF'],
    ['a corrupt PDF', corruptPdf(), 'INVALID_PDF'],
    ['an encrypted PDF', encryptedPdf(), 'ENCRYPTED_PDF'],
    ['an empty file', Buffer.alloc(0), 'INVALID_PDF'],
    ['too many pages', manyPagesPdf(TEST_LIMITS.maxPages + 1), 'TOO_MANY_PAGES'],
  ])('rejects %s with 422 and stores nothing', async (_label, bytes, code) => {
    const cookie = await signupCookie(ctx.app);
    const res = await upload(ctx.app, cookie, bytes, 'evil.pdf');
    expect(res.status).toBe(422);
    expect(errorCode(res)).toBe(code);
    const list = listDocumentsResponseSchema.parse(
      (await authed(ctx.app, cookie).get('/api/v1/documents')).body,
    );
    expect(list.documents).toHaveLength(0);
  });

  it('rejects an oversized upload with 413 based on Content-Length', async () => {
    const cookie = await signupCookie(ctx.app);
    const big = Buffer.concat([
      Buffer.from('%PDF-1.7\n'),
      Buffer.alloc(TEST_LIMITS.maxBytes + 200_000, 0x20),
    ]);
    const res = await upload(ctx.app, cookie, big);
    expect(res.status).toBe(413);
    expect(errorCode(res)).toBe('FILE_TOO_LARGE');
  });

  it('bounds chunked uploads while streaming and still delivers the 413 to a client that keeps sending', async () => {
    const cookie = await signupCookie(ctx.app);
    const server = http.createServer(ctx.app).listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const boundary = 'doclensboundary';
      const status = await new Promise<number>((resolve, reject) => {
        const req = http.request({
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/api/v1/documents',
          headers: {
            origin: WEB_ORIGIN,
            cookie,
            'content-type': `multipart/form-data; boundary=${boundary}`,
            'transfer-encoding': 'chunked',
          },
        });
        req.on('response', (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        // The server keeps reading (discarding) after answering 413, so the client should see
        // no socket error. (The proxy-path race this protects against only reproduced through
        // the real web container: see tests/e2e/oversize-check.sh.)
        req.on('error', reject);
        req.write(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="big.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.7\n`,
        );
        const chunk = Buffer.alloc(64 * 1024, 0x20);
        let sent = 0;
        const pump = () => {
          while (sent < TEST_LIMITS.maxBytes * 2) {
            sent += chunk.length;
            if (!req.write(chunk)) {
              req.once('drain', pump);
              return;
            }
          }
          req.end(`\r\n--${boundary}--\r\n`);
        };
        pump();
      });
      expect(status).toBe(413);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('requires exactly one file part named "file" and multipart encoding', async () => {
    const cookie = await signupCookie(ctx.app);
    const none = await authed(ctx.app, cookie).post('/api/v1/documents').field('title', 'x');
    expect(none.status).toBe(400);
    const two = await authed(ctx.app, cookie)
      .post('/api/v1/documents')
      .attach('file', policyPdf(), 'a.pdf')
      .attach('file', policyPdf(), 'b.pdf');
    expect(two.status).toBe(400);
    const wrongField = await authed(ctx.app, cookie)
      .post('/api/v1/documents')
      .attach('document', policyPdf(), 'a.pdf');
    expect(wrongField.status).toBe(400);
    const json = await authed(ctx.app, cookie).post('/api/v1/documents').send({ file: 'x' });
    expect(json.status).toBe(415);
    expect(errorCode(json)).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('authenticates and checks Origin before reading the upload', async () => {
    const anonymous = await request(ctx.app)
      .post('/api/v1/documents')
      .set('Origin', WEB_ORIGIN)
      .attach('file', policyPdf(), 'a.pdf');
    expect(anonymous.status).toBe(401);
    const cookie = await signupCookie(ctx.app);
    const crossSite = await request(ctx.app)
      .post('/api/v1/documents')
      .set('Origin', 'https://evil.example')
      .set('Cookie', cookie)
      .attach('file', policyPdf(), 'a.pdf');
    expect(crossSite.status).toBe(403);
  });
});

describe('quotas under concurrency', () => {
  it('never admits more documents than the per-account limit', async () => {
    const limited = buildIntegrationApp(appPool, {}, { ...TEST_LIMITS, maxDocuments: 3 });
    const cookie = await signupCookie(limited.app);
    const results = await Promise.all(
      Array.from({ length: 7 }, (_, i) =>
        upload(limited.app, cookie, policyPdf(), `c${String(i)}.pdf`),
      ),
    );
    expect(results.filter((r) => r.status === 202)).toHaveLength(3);
    expect(
      results.filter((r) => r.status === 409).every((r) => errorCode(r) === 'QUOTA_EXCEEDED'),
    ).toBe(true);
    expect(results.filter((r) => r.status === 409)).toHaveLength(4);
    await limited.prisma.$disconnect();
  });

  it('never exceeds the stored-bytes limit, counting pending versions', async () => {
    const size = policyPdf().length;
    const limited = buildIntegrationApp(
      appPool,
      {},
      { ...TEST_LIMITS, maxStoredBytes: size * 2 + 10 },
    );
    const cookie = await signupCookie(limited.app);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => upload(limited.app, cookie, policyPdf())),
    );
    expect(results.filter((r) => r.status === 202)).toHaveLength(2);
    const list = listDocumentsResponseSchema.parse(
      (await authed(limited.app, cookie).get('/api/v1/documents')).body,
    );
    expect(list.usage.storedBytes).toBe(size * 2);
    await limited.prisma.$disconnect();
  });
});

describe('replacement requests', () => {
  it('allows only one pending version per document under concurrent replacement', async () => {
    const cookie = await signupCookie(ctx.app);
    const created = documentResponseSchema.parse(
      (await upload(ctx.app, cookie, policyPdf())).body,
    ).document;
    // The first version is still pending, so a replacement must be refused...
    const blocked = await upload(
      ctx.app,
      cookie,
      tablePdf(),
      'v2.pdf',
      `/api/v1/documents/${created.id}/versions`,
    );
    expect(blocked.status).toBe(409);
    expect(errorCode(blocked)).toBe('VERSION_CONFLICT');

    // ...and once nothing is pending, exactly one of two concurrent replacements wins.
    await admin.query(
      `WITH v AS (SELECT pending_version_id AS id FROM documents WHERE id = $1)
       UPDATE document_versions SET status = 'ready', page_count = 3, embedding_model = 'm', embedding_dimensions = 1536
       WHERE id = (SELECT id FROM v)`,
      [created.id],
    );
    await admin.query(
      'UPDATE documents SET active_version_id = pending_version_id, pending_version_id = NULL WHERE id = $1',
      [created.id],
    );
    await admin.query('DELETE FROM ingestion_jobs WHERE document_id = $1', [created.id]);
    const [a, b] = await Promise.all([
      upload(ctx.app, cookie, tablePdf(), 'a.pdf', `/api/v1/documents/${created.id}/versions`),
      upload(ctx.app, cookie, tablePdf(), 'b.pdf', `/api/v1/documents/${created.id}/versions`),
    ]);
    expect([a.status, b.status].sort()).toEqual([202, 409]);
    const doc = documentResponseSchema.parse(
      (await authed(ctx.app, cookie).get(`/api/v1/documents/${created.id}`)).body,
    ).document;
    expect(doc.status).toBe('replacing');
    expect(doc.pendingVersion?.versionNo).toBe(2);
    expect(doc.activeVersion?.versionNo).toBe(1);
  });
});

describe('cross-user isolation', () => {
  it('another user gets 404 on every document endpoint and changes nothing', async () => {
    const owner = await signupCookie(ctx.app);
    const intruder = await signupCookie(ctx.app);
    const doc = documentResponseSchema.parse(
      (await upload(ctx.app, owner, policyPdf())).body,
    ).document;
    const as = authed(ctx.app, intruder);

    const list = listDocumentsResponseSchema.parse((await as.get('/api/v1/documents')).body);
    expect(list.documents).toHaveLength(0);
    for (const res of [
      await as.get(`/api/v1/documents/${doc.id}`),
      await as.get(`/api/v1/documents/${doc.id}/preview`),
      await upload(ctx.app, intruder, tablePdf(), 'x.pdf', `/api/v1/documents/${doc.id}/versions`),
      await as.post(`/api/v1/documents/${doc.id}/retry`),
      await as.delete(`/api/v1/documents/${doc.id}/pending`),
      await as.delete(`/api/v1/documents/${doc.id}`),
    ]) {
      expect(res.status).toBe(404);
      expect(errorCode(res)).toBe('NOT_FOUND');
    }
    const still = await authed(ctx.app, owner).get(`/api/v1/documents/${doc.id}`);
    expect(documentResponseSchema.parse(still.body).document.pendingVersion?.id).toBe(
      doc.pendingVersion?.id,
    );
  });

  it('malformed ids are 404, not 400 or 500', async () => {
    const cookie = await signupCookie(ctx.app);
    expect((await authed(ctx.app, cookie).get('/api/v1/documents/not-a-uuid')).status).toBe(404);
  });
});

describe('upload admission control', () => {
  const countingInspect = () => {
    const calls = { count: 0 };
    return {
      calls,
      inspect: (bytes: Uint8Array) => {
        calls.count += 1;
        return inspectPdfIsolated(bytes, { maxPages: 20, timeoutMs: 15_000, memoryMb: 256 });
      },
    };
  };

  it('rejects over-quota uploads before running the PDF inspection', async () => {
    const counter = countingInspect();
    const limited = buildIntegrationApp(
      appPool,
      {},
      { ...TEST_LIMITS, maxDocuments: 1 },
      counter.inspect,
    );
    const cookie = await signupCookie(limited.app);
    expect((await upload(limited.app, cookie, policyPdf())).status).toBe(202);
    expect(counter.calls.count).toBe(1);
    const second = await upload(limited.app, cookie, policyPdf());
    expect(second.status).toBe(409);
    expect(errorCode(second)).toBe('QUOTA_EXCEEDED');
    expect(counter.calls.count).toBe(1);
    await limited.prisma.$disconnect();
  });

  it('rejects a replacement while a version is pending before running the PDF inspection', async () => {
    const counter = countingInspect();
    const app = buildIntegrationApp(appPool, {}, TEST_LIMITS, counter.inspect);
    const cookie = await signupCookie(app.app);
    const doc = documentResponseSchema.parse(
      (await upload(app.app, cookie, policyPdf())).body,
    ).document;
    const res = await upload(
      app.app,
      cookie,
      policyPdf(),
      'v2.pdf',
      `/api/v1/documents/${doc.id}/versions`,
    );
    expect(res.status).toBe(409);
    expect(counter.calls.count).toBe(1);
    await app.prisma.$disconnect();
  });

  it('rate limits uploads per user', async () => {
    const app = buildIntegrationApp(appPool, { uploadsPerUserPerWindow: 2 });
    const cookie = await signupCookie(app.app);
    expect((await upload(app.app, cookie, policyPdf())).status).toBe(202);
    expect((await upload(app.app, cookie, policyPdf())).status).toBe(202);
    const third = await upload(app.app, cookie, policyPdf());
    expect(third.status).toBe(429);
    expect(errorCode(third)).toBe('RATE_LIMITED');
    // Another user is unaffected.
    const other = await signupCookie(app.app);
    expect((await upload(app.app, other, policyPdf())).status).toBe(202);
    await app.prisma.$disconnect();
  });

  it('refuses uploads beyond the per-process concurrency cap with 503', async () => {
    let releaseInspect: () => void = () => undefined;
    const blocked = new Promise<void>((resolve) => (releaseInspect = resolve));
    let entered: () => void = () => undefined;
    const inInspect = new Promise<void>((resolve) => (entered = resolve));
    const app = buildIntegrationApp(appPool, { uploadConcurrency: 1 }, TEST_LIMITS, async () => {
      entered();
      await blocked;
      return { pageCount: 3 };
    });
    const cookie = await signupCookie(app.app);
    const first = upload(app.app, cookie, policyPdf()).then((r) => r);
    await inInspect;
    const second = await upload(app.app, cookie, policyPdf());
    expect(second.status).toBe(503);
    expect(errorCode(second)).toBe('SERVICE_UNAVAILABLE');
    releaseInspect();
    expect((await first).status).toBe(202);
    // The slot is released after the response.
    expect((await upload(app.app, cookie, policyPdf())).status).toBe(202);
    await app.prisma.$disconnect();
  });
});

describe('pagination precision', () => {
  it('does not skip documents created within the same millisecond', async () => {
    const cookie = await signupCookie(ctx.app);
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      ids.push(
        documentResponseSchema.parse(
          (await upload(ctx.app, cookie, policyPdf(), `m${String(i)}.pdf`)).body,
        ).document.id,
      );
    }
    // Same millisecond, different microseconds.
    await admin.query(
      `UPDATE documents SET created_at = '2026-01-01T00:00:00.123000Z'::timestamptz + (ord * interval '1 microsecond' * 100)
       FROM unnest($1::uuid[]) WITH ORDINALITY AS t(doc_id, ord) WHERE documents.id = t.doc_id`,
      [ids],
    );
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor ? `?limit=1&cursor=${cursor}` : '?limit=1';
      const page = listDocumentsResponseSchema.parse(
        (await authed(ctx.app, cookie).get(`/api/v1/documents${query}`)).body,
      );
      seen.push(...page.documents.map((d) => d.id));
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(seen.sort()).toEqual([...ids].sort());
  });
});

describe('upload deadlines and slot release', () => {
  const boundary = 'doclensboundary';
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="slow.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.7\n`;

  async function serve(app: ReturnType<typeof buildIntegrationApp>['app']) {
    const server = http.createServer(app).listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    return {
      port,
      close: async () => {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      },
    };
  }

  function startUpload(port: number, cookie: string) {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method: 'POST',
      path: '/api/v1/documents',
      headers: {
        origin: WEB_ORIGIN,
        cookie,
        'content-type': `multipart/form-data; boundary=${boundary}`,
        'transfer-encoding': 'chunked',
      },
    });
    const status = new Promise<number>((resolve, reject) => {
      req.on('response', (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on('error', reject);
    });
    status.catch(() => undefined);
    req.write(head);
    return { req, status };
  }

  it('aborts a stalled upload with 408 and frees its upload slot', async () => {
    const app = buildIntegrationApp(appPool, { uploadConcurrency: 1, uploadIdleTimeoutMs: 300 });
    const cookie = await signupCookie(app.app);
    const server = await serve(app.app);
    try {
      const stalled = startUpload(server.port, cookie); // sends a few bytes, then nothing
      expect(await stalled.status).toBe(408);
      expect((await upload(app.app, cookie, policyPdf())).status).toBe(202);
    } finally {
      await server.close();
      await app.prisma.$disconnect();
    }
  });

  it('enforces an absolute deadline on a steadily trickling upload', async () => {
    const app = buildIntegrationApp(appPool, {
      uploadIdleTimeoutMs: 10_000,
      uploadDeadlineMs: 600,
    });
    const cookie = await signupCookie(app.app);
    const server = await serve(app.app);
    try {
      const trickle = startUpload(server.port, cookie);
      const timer = setInterval(() => {
        if (!trickle.req.destroyed) trickle.req.write(Buffer.alloc(512, 0x20));
      }, 50);
      try {
        expect(await trickle.status).toBe(408);
      } finally {
        clearInterval(timer);
      }
    } finally {
      await server.close();
      await app.prisma.$disconnect();
    }
  });

  it('releases the upload slot when the client disconnects mid-upload', async () => {
    const app = buildIntegrationApp(appPool, { uploadConcurrency: 1 });
    const cookie = await signupCookie(app.app);
    const server = await serve(app.app);
    try {
      const aborted = startUpload(server.port, cookie);
      await new Promise((r) => setTimeout(r, 100));
      aborted.req.destroy();
      await new Promise((r) => setTimeout(r, 100));
      expect((await upload(app.app, cookie, policyPdf())).status).toBe(202);
    } finally {
      await server.close();
      await app.prisma.$disconnect();
    }
  });

  it('releases the upload slot after a rejected upload', async () => {
    const app = buildIntegrationApp(appPool, { uploadConcurrency: 1 });
    const cookie = await signupCookie(app.app);
    expect((await upload(app.app, cookie, corruptPdf())).status).toBe(422);
    expect((await upload(app.app, cookie, policyPdf())).status).toBe(202);
    await app.prisma.$disconnect();
  });
});
