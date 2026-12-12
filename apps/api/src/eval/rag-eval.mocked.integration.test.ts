import { mkdirSync, writeFileSync } from 'node:fs';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { poolFor } from '../test/db-helpers.js';
import { createTestWorker, type TestWorker } from '../test/documents-helpers.js';
import { EVAL_CASES, formatResults, runEvalCase, type EvalResult } from '../test/rag-eval.js';
import { buildRagApp } from '../test/rag-helpers.js';

/**
 * MOCKED evaluation: real PDFs, extraction, chunking, PostgreSQL retrieval (full-text + vector
 * with deterministic test embeddings), prompt construction, citation validation and storage,
 * but the model is the naive extractive heuristic from test/fake-generation.ts. It measures
 * the pipeline, not answer quality. Live results come only from rag-eval.live.test.ts.
 */
let appPool: pg.Pool;
let workerPool: pg.Pool;
let admin: pg.Pool;
let ctx: ReturnType<typeof buildRagApp>;
let worker: TestWorker;
const results: EvalResult[] = [];

beforeAll(() => {
  appPool = poolFor('app', 8);
  workerPool = poolFor('worker', 6);
  admin = poolFor('migration', 2);
  ctx = buildRagApp(appPool);
  worker = createTestWorker(workerPool, admin);
});

afterAll(async () => {
  const report = formatResults('Mocked RAG evaluation (heuristic stand-in model)', results);
  console.log(`\n${report}\n`);
  mkdirSync('reports', { recursive: true });
  writeFileSync('reports/rag-eval-mocked.md', `${report}\n`);
  await worker.close();
  await ctx.prisma.$disconnect();
  await Promise.all([appPool.end(), workerPool.end(), admin.end()]);
});

describe('RAG evaluation (mocked model)', () => {
  it.each(EVAL_CASES.map((c) => [c.id, c] as const))('%s', async (_id, evalCase) => {
    const result = await runEvalCase(ctx.app, worker, evalCase);
    results.push(result);
    expect(result.failures).toEqual([]);
  });
});
