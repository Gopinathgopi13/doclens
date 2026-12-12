import { documentResponseSchema, type Document } from '@doclens/contracts';
import type { Express } from 'express';
import type pg from 'pg';
import request from 'supertest';
import type { EmbeddingProvider } from '../modules/ingestion/embeddings/provider.js';
import type { RagDeps } from '../modules/rag/answer.js';
import type { GenerationProvider } from '../modules/rag/generation/provider.js';
import { buildIntegrationApp, WEB_ORIGIN } from './app-helpers.js';
import { createTestWorker, upload, type TestWorker } from './documents-helpers.js';
import { createFakeEmbeddingProvider } from './fake-embeddings.js';
import { extractiveAnswer, scriptedGeneration } from './fake-generation.js';

/**
 * An integration app whose generation provider can be swapped per test. Embeddings use the
 * test-only deterministic provider (same model name the test worker records), so retrieval
 * relies on full-text search for relevance; semantic ranking is effectively arbitrary here.
 */
export function buildRagApp(
  appPool: pg.Pool,
  overrides: Parameters<typeof buildIntegrationApp>[1] = {},
  embeddings: EmbeddingProvider = createFakeEmbeddingProvider().provider,
) {
  const holder: { generation: GenerationProvider } = {
    generation: scriptedGeneration(extractiveAnswer).provider,
  };
  const ctx = buildIntegrationApp(appPool, overrides, undefined, undefined, (prisma): RagDeps => ({
    prisma,
    embeddings,
    generation: {
      model: 'swappable',
      generate: (messages, signal) => holder.generation.generate(messages, signal),
    },
    config: { candidatesPerList: 20, maxEvidenceChunks: 8, maxEvidenceTokens: 6_000 },
  }));
  return { ...ctx, setGeneration: (g: GenerationProvider) => (holder.generation = g) };
}

export async function readyDocument(
  app: Express,
  worker: TestWorker,
  cookie: string,
  bytes: Buffer,
  filename = 'policy.pdf',
): Promise<Document> {
  const res = await upload(app, cookie, bytes, filename);
  const doc = documentResponseSchema.parse(res.body).document;
  const pending = doc.pendingVersion?.id;
  if (!pending) throw new Error('no pending version');
  const outcome = await worker.process(await worker.claimFor(pending));
  if (outcome !== 'published') throw new Error(`ingestion ${outcome}`);
  return doc;
}

export async function newConversation(app: Express, cookie: string): Promise<string> {
  const res = await request(app)
    .post('/api/v1/conversations')
    .set('Origin', WEB_ORIGIN)
    .set('Cookie', cookie)
    .send({});
  return (res.body as { conversation: { id: string } }).conversation.id;
}

export function ask(
  app: Express,
  cookie: string,
  conversationId: string,
  question: string,
  documentIds: string[],
  idempotencyKey?: string,
) {
  const req = request(app)
    .post(`/api/v1/conversations/${conversationId}/messages`)
    .set('Origin', WEB_ORIGIN)
    .set('Cookie', cookie);
  return (idempotencyKey ? req.set('Idempotency-Key', idempotencyKey) : req).send({
    question,
    documentIds,
  });
}

export { createTestWorker };
