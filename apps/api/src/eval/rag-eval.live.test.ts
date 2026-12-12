import { mkdirSync, writeFileSync } from 'node:fs';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOpenAIEmbeddingProvider } from '../modules/ingestion/embeddings/openai.js';
import { createOpenAIGenerationProvider } from '../modules/rag/generation/openai.js';
import { poolFor } from '../test/db-helpers.js';
import { createTestWorker, type TestWorker } from '../test/documents-helpers.js';
import { EVAL_CASES, formatResults, runEvalCase, type EvalResult } from '../test/rag-eval.js';
import { buildRagApp } from '../test/rag-helpers.js';

/**
 * LIVE evaluation (opt-in): the same cases against the real OpenAI embedding and generation
 * APIs, using only the synthetic, non-sensitive fixtures. Requires OPENAI_API_KEY and
 * GENERATION_MODEL; skipped otherwise. Run: npm run eval:live -w @doclens/api
 */
const apiKey = process.env.OPENAI_API_KEY;
const model = process.env.GENERATION_MODEL;
const baseUrl = process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1';
const results: EvalResult[] = [];

describe.skipIf(!apiKey || !model)('RAG evaluation (live OpenAI)', () => {
  let appPool: pg.Pool;
  let workerPool: pg.Pool;
  let admin: pg.Pool;
  let ctx: ReturnType<typeof buildRagApp>;
  let worker: TestWorker;
  const embeddings = createOpenAIEmbeddingProvider({
    apiKey: apiKey ?? '',
    baseUrl,
    model: 'text-embedding-3-small',
    dimensions: 1536,
    timeoutMs: 30_000,
    maxRetries: 2,
  });

  beforeAll(() => {
    appPool = poolFor('app', 8);
    workerPool = poolFor('worker', 6);
    admin = poolFor('migration', 2);
    ctx = buildRagApp(
      appPool,
      { chat: { deadlineMs: 90_000, concurrency: 4, perUserPerWindow: 1_000 } },
      embeddings,
    );
    ctx.setGeneration(
      createOpenAIGenerationProvider({
        apiKey: apiKey ?? '',
        baseUrl,
        model: model ?? '',
        timeoutMs: 40_000,
        maxRetries: 1,
        maxOutputTokens: 900,
      }),
    );
    worker = createTestWorker(workerPool, admin);
  });

  afterAll(async () => {
    const report = formatResults(`Live RAG evaluation (${model ?? ''})`, results);
    console.log(`\n${report}\n`);
    mkdirSync('reports', { recursive: true });
    writeFileSync('reports/rag-eval-live.md', `${report}\n`);
    await worker.close();
    await ctx.prisma.$disconnect();
    await Promise.all([appPool.end(), workerPool.end(), admin.end()]);
  });

  it.each(EVAL_CASES.map((c) => [c.id, c] as const))(
    '%s',
    { timeout: 180_000 },
    async (_id, evalCase) => {
      const result = await runEvalCase(ctx.app, worker, evalCase, embeddings);
      results.push(result);
      expect(result.failures).toEqual([]);
    },
  );
});
