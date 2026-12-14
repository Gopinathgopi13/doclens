import { mkdirSync, writeFileSync } from 'node:fs';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  embeddingEndpoint,
  generationEndpoint,
  loadEnv,
  providerSettingsSchema,
} from '../config/env.js';
import { embeddingProviderFromEnv, generationProviderFromEnv } from '../config/providers.js';
import { poolFor } from '../test/db-helpers.js';
import { createTestWorker, type TestWorker } from '../test/documents-helpers.js';
import { EVAL_CASES, formatResults, runEvalCase, type EvalResult } from '../test/rag-eval.js';
import { buildRagApp } from '../test/rag-helpers.js';

/**
 * LIVE evaluation (opt-in): the same cases against the real embedding and generation providers
 * configured exactly as for the app (any OpenAI-compatible service, possibly a different one for
 * each; see README "AI providers"), using only the synthetic, non-sensitive fixtures. Skipped
 * unless an embedding key, a generation key and GENERATION_MODEL are set.
 * Run: npm run eval:live -w @doclens/api. EVAL_TIMEOUT_MS bounds one model call (default
 * 40000; raise it for slow local models).
 */
const settings = loadEnv(providerSettingsSchema);
const callTimeoutMs = Number(process.env.EVAL_TIMEOUT_MS ?? 40_000);
const embeddings = embeddingProviderFromEnv(settings, {
  timeoutMs: Math.max(30_000, callTimeoutMs),
  maxRetries: 2,
});
const generation = generationProviderFromEnv({
  ...settings,
  GENERATION_TIMEOUT_MS: callTimeoutMs,
  GENERATION_MAX_RETRIES: 1,
});
const hostOf = (url: string) => new URL(url).host;
const results: EvalResult[] = [];

describe.skipIf(!embeddings || !generation)('RAG evaluation (live provider)', () => {
  let appPool: pg.Pool;
  let workerPool: pg.Pool;
  let admin: pg.Pool;
  let ctx: ReturnType<typeof buildRagApp>;
  let worker: TestWorker;

  beforeAll(() => {
    if (!embeddings || !generation) throw new Error('unreachable: suite is skipped');
    appPool = poolFor('app', 8);
    workerPool = poolFor('worker', 6);
    admin = poolFor('migration', 2);
    ctx = buildRagApp(
      appPool,
      // Room for one corrective retry: two generations plus the query embedding.
      { chat: { deadlineMs: 2 * callTimeoutMs + 30_000, concurrency: 4, perUserPerWindow: 1_000 } },
      embeddings,
    );
    ctx.setGeneration(generation);
    worker = createTestWorker(workerPool, admin);
  });

  afterAll(async () => {
    const report = formatResults(
      `Live RAG evaluation (generation ${generation?.model ?? ''} at ${hostOf(generationEndpoint(settings).baseUrl)}, embeddings ${embeddings?.model ?? ''} at ${hostOf(embeddingEndpoint(settings).baseUrl)})`,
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
      const result = await runEvalCase(ctx.app, worker, evalCase, embeddings ?? undefined);
      results.push(result);
      expect(result.failures).toEqual([]);
    },
  );
});
