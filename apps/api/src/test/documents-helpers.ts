import type { Express } from 'express';
import type pg from 'pg';
import request from 'supertest';
import { createPrismaClient, type PrismaClient } from '../db/prisma.js';
import { createLogger } from '../infrastructure/logger.js';
import type { EmbeddingProvider } from '../modules/ingestion/embeddings/provider.js';
import { extractPdfIsolated } from '../modules/ingestion/pdf/run-pdf-task.js';
import type { ExtractedDocument } from '../modules/ingestion/pdf/extract.js';
import {
  processJob,
  type JobOutcome,
  type ProcessorConfig,
} from '../modules/ingestion/processor.js';
import { createJobQueue, type ClaimedJob, type JobQueue } from '../modules/ingestion/queue.js';
import { WEB_ORIGIN } from './app-helpers.js';
import { uniqueEmail } from './db-helpers.js';
import { createFakeEmbeddingProvider } from './fake-embeddings.js';

const PASSWORD = 'correct horse battery staple';

/** Signs up a fresh user and returns the Cookie header value for its session. */
export async function signupCookie(app: Express): Promise<string> {
  const res = await request(app)
    .post('/api/v1/auth/signup')
    .set('Origin', WEB_ORIGIN)
    .send({ email: uniqueEmail('docs'), password: PASSWORD });
  const cookie = ([] as string[]).concat(res.headers['set-cookie'] ?? [])[0]?.split(';')[0];
  if (res.status !== 201 || !cookie) throw new Error(`signup failed: ${String(res.status)}`);
  return cookie;
}

export function upload(
  app: Express,
  cookie: string,
  bytes: Buffer,
  filename = 'policy.pdf',
  path = '/api/v1/documents',
) {
  return request(app)
    .post(path)
    .set('Origin', WEB_ORIGIN)
    .set('Cookie', cookie)
    .attach('file', bytes, { filename, contentType: 'application/pdf' });
}

export const authed = (app: Express, cookie: string) => ({
  get: (path: string) => request(app).get(path).set('Cookie', cookie),
  post: (path: string) => request(app).post(path).set('Origin', WEB_ORIGIN).set('Cookie', cookie),
  delete: (path: string) =>
    request(app).delete(path).set('Origin', WEB_ORIGIN).set('Cookie', cookie),
});

export const TEST_PROCESSOR_CONFIG: ProcessorConfig = {
  maxAttempts: 3,
  heartbeatMs: 60_000,
  jobTimeoutMs: 60_000,
  backoffBaseMs: 60_000,
  backoffCapMs: 120_000,
  embeddingBatchSize: 16,
  embeddingConcurrency: 2,
};

export interface TestWorker {
  prisma: PrismaClient;
  queue: JobQueue;
  /** Makes only this version's job due, so jobs left by other tests are not claimed. */
  claimFor(versionId: string): Promise<ClaimedJob>;
  process(
    job: ClaimedJob,
    overrides?: {
      provider?: EmbeddingProvider;
      extract?: (bytes: Uint8Array, signal: AbortSignal) => Promise<ExtractedDocument>;
      config?: Partial<ProcessorConfig>;
      shutdown?: AbortSignal;
    },
  ): Promise<JobOutcome>;
  close(): Promise<void>;
}

export function createTestWorker(
  workerPool: pg.Pool,
  admin: pg.Pool,
  leaseSeconds = 60,
): TestWorker {
  const prisma = createPrismaClient(workerPool);
  const queue = createJobQueue(prisma, { leaseSeconds });
  return {
    prisma,
    queue,
    async claimFor(versionId) {
      await admin.query(
        `UPDATE ingestion_jobs SET run_after = now() + interval '1 day' WHERE version_id <> $1 AND status = 'queued'`,
        [versionId],
      );
      await admin.query(
        `UPDATE ingestion_jobs SET lease_until = now() + interval '1 day' WHERE version_id <> $1 AND status = 'running'`,
        [versionId],
      );
      await admin.query(
        `UPDATE ingestion_jobs SET run_after = now() WHERE version_id = $1 AND status = 'queued'`,
        [versionId],
      );
      const job = await queue.claim();
      if (!job || job.versionId !== versionId) throw new Error('expected job was not claimed');
      return job;
    },
    process(job, overrides = {}) {
      return processJob(
        job,
        {
          queue,
          provider: overrides.provider ?? createFakeEmbeddingProvider().provider,
          extract:
            overrides.extract ??
            ((bytes, signal) =>
              extractPdfIsolated(
                bytes,
                { maxPages: 50, timeoutMs: 20_000, memoryMb: 256 },
                signal,
              )),
          config: { ...TEST_PROCESSOR_CONFIG, ...overrides.config },
          logger: createLogger({ level: 'silent', service: 'worker' }),
        },
        overrides.shutdown ?? new AbortController().signal,
      );
    },
    close: () => prisma.$disconnect(),
  };
}

/** Rows that still reference a document, across every table that stores its data. */
export async function remainingRows(
  admin: pg.Pool,
  documentId: string,
): Promise<Record<string, number>> {
  const { rows } = await admin.query<Record<string, number>>(
    `SELECT
       (SELECT count(*)::int FROM documents WHERE id = $1) AS documents,
       (SELECT count(*)::int FROM document_versions WHERE document_id = $1) AS versions,
       (SELECT count(*)::int FROM document_chunks WHERE document_id = $1) AS chunks,
       (SELECT count(*)::int FROM ingestion_jobs WHERE document_id = $1) AS jobs,
       (SELECT count(*)::int FROM conversation_documents WHERE document_id = $1) AS conversation_links`,
    [documentId],
  );
  return rows[0] ?? {};
}
