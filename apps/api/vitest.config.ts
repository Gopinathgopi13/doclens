import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@doclens/contracts': fileURLToPath(
        new URL('../../packages/contracts/src/index.ts', import.meta.url),
      ),
    },
  },
  test: {
    environment: 'node',
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['src/**/*.test.ts'],
          exclude: ['src/**/*.integration.test.ts', 'src/**/*.live.test.ts'],
        },
      },
      {
        extends: true,
        test: {
          // Real PostgreSQL + pgvector, connecting as the restricted runtime roles.
          name: 'integration',
          include: ['src/**/*.integration.test.ts'],
          globalSetup: ['src/test/integration-global-setup.ts'],
          // Files share one freshly migrated database.
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 120_000,
        },
      },
      {
        extends: true,
        test: {
          // Opt-in live provider evaluation (needs OPENAI_API_KEY and GENERATION_MODEL).
          name: 'eval-live',
          include: ['src/**/*.live.test.ts'],
          globalSetup: ['src/test/integration-global-setup.ts'],
          fileParallelism: false,
          testTimeout: 180_000,
          hookTimeout: 120_000,
        },
      },
    ],
  },
});
