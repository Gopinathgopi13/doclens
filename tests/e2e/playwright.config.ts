import { defineConfig, devices } from '@playwright/test';

/**
 * Browser end-to-end tests against a running stack (CI: compose.yaml + compose.e2e.yaml, which
 * uses the deterministic test-only OpenAI stub). BASE_URL must use the same origin as
 * WEB_ORIGIN (default http://localhost:3000): the API rejects unsafe requests from any other
 * Origin. Live-provider checks are separate (npm run eval:live -w @doclens/api).
 *
 * Projects: desktop 1440 px runs the full suite; tablet 1024 px and mobile 390 px run the
 * responsive specs. `screenshots.spec.ts` only runs with CAPTURE_SCREENSHOTS=1.
 */
const capture = process.env.CAPTURE_SCREENSHOTS === '1';

export default defineConfig({
  testDir: './browser',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: process.env.BASE_URL ?? 'http://localhost:3000',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
      testIgnore: capture ? /responsive/ : [/responsive/, /screenshots/],
    },
    {
      name: 'tablet',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1024, height: 768 } },
      testMatch: capture ? /responsive|screenshots/ : /responsive/,
    },
    {
      name: 'mobile',
      use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } },
      testMatch: capture ? /responsive|screenshots/ : /responsive/,
    },
  ],
});
