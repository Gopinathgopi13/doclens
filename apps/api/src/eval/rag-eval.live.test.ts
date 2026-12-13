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
 * LIVE evaluation (opt-in): the same cases against a real embedding and generation provider
 * (OpenAI by default, or any OpenAI-compatible endpoint via OPENAI_BASE_URL, e.g. a local
 * Ollama), using only the synthetic, non-sensitive fixtures. Requires OPENAI_API_KEY and
 * GENERATION_MODEL; skipped otherwise. Run: npm run eval:live -w @doclens/api
 * Optional, same names as the app: EMBEDDING_MODEL, GENERATION_TEMPERATURE ("omit" or a number),
 * GENERATION_MAX_OUTPUT_TOKENS; EVAL_TIMEOUT_MS bounds one model call (slow local models).
 */
const apiKey = process.env.OPENAI_API_KEY;
const model = process.env.GENERATION_MODEL;
const baseUrl = process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1';
const embeddingModel = process.env.EMBEDDING_MODEL ?? 'text-embedding-3-small';
const temperatureSetting = process.env.GENERATION_TEMPERATURE ?? '0';
const temperature = temperatureSetting === 'omit' ? undefined : Number(temperatureSetting);
const maxOutputTokens = Number(process.env.GENERATION_MAX_OUTPUT_TOKENS ?? 900);
const callTimeoutMs = Number(process.env.EVAL_TIMEOUT_MS ?? 40_000);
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
    model: embeddingModel,
    dimensions: 1536,
    timeoutMs: Math.max(30_000, callTimeoutMs),
    maxRetries: 2,
  });

  beforeAll(() => {
    appPool = poolFor('app', 8);
    workerPool = poolFor('worker', 6);
    admin = poolFor('migration', 2);
    ctx = buildRagApp(
      appPool,
      // Room for one corrective retry: two generations plus the query embedding.
      { chat: { deadlineMs: 2 * callTimeoutMs + 30_000, concurrency: 4, perUserPerWindow: 1_000 } },
      embeddings,
    );
    ctx.setGeneration(
      createOpenAIGenerationProvider({
        apiKey: apiKey ?? '',
        baseUrl,
        model: model ?? '',
        timeoutMs: callTimeoutMs,
        maxRetries: 1,
        maxOutputTokens,
        ...(temperature === undefined ? {} : { temperature }),
      }),
    );
    worker = createTestWorker(workerPool, admin);
  });

  afterAll(async () => {
    const report = formatResults(
      `Live RAG evaluation (generation ${model ?? ''}, embeddings ${embeddingModel}, ${new URL(baseUrl).host})`,
      results,
    );
    console.log(`\n${report}\n`);
    mkdirSync('reports', { recursive: true });
    writeFileSync('reports/rag-eval-live.md', `${report}\n`);
    await worker.close();
    await ctx.prisma.$disconnect();
    await Promise.all([appPool.end(), workerPool.end(), admin.end()]);
  });

  it.each(EVAL_CASES.map((c) => [c.id, c] as const))(
    '%s',
    { timeout: Math.max(180_000, 5 * callTimeoutMs) },
    async (_id, evalCase) => {
      const result = await runEvalCase(ctx.app, worker, evalCase, embeddings);
      results.push(result);
      expect(result.failures).toEqual([]);
    },
  );
});
