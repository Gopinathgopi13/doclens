import 'server-only';
import { z } from 'zod';

const serverEnvSchema = z.object({
  /** Private-network URL of the Express API. Never exposed to the browser bundle. */
  API_INTERNAL_URL: z.url({ protocol: /^https?$/ }),
  /**
   * Bound on the API's response time once the request body has been forwarded. Must exceed the
   * API's worst case for one answer: CHAT_DEADLINE_MS (60 s) plus the commit transaction's
   * lock wait (up to 30 s), i.e. 90 s by default; 120 s leaves a margin.
   */
  API_PROXY_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(120_000),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

let cached: ServerEnv | undefined;

/**
 * Parsed lazily so `next build` does not require runtime configuration.
 * Error messages list variable names only, never values.
 */
export function getServerEnv(source: NodeJS.ProcessEnv = process.env): ServerEnv {
  if (cached) return cached;
  const result = serverEnvSchema.safeParse(source);
  if (!result.success) {
    const keys = [...new Set(result.error.issues.map((issue) => issue.path.join('.')))];
    throw new Error(`Invalid web server environment: ${keys.join(', ')}`);
  }
  cached = result.data;
  return cached;
}
