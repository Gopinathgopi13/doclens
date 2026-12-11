import { z } from 'zod';

const postgresUrl = z.url({ protocol: /^postgres(ql)?$/ });
const timeoutMs = (fallback: number) =>
  z.coerce.number().int().min(100).max(120_000).default(fallback);

const baseEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export const apiEnvSchema = baseEnvSchema.extend({
  PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
  DATABASE_URL: postgresUrl,
  SHUTDOWN_TIMEOUT_MS: timeoutMs(10_000),
});

export const workerEnvSchema = baseEnvSchema.extend({
  DATABASE_URL: postgresUrl,
  WORKER_HEARTBEAT_INTERVAL_MS: timeoutMs(15_000),
  SHUTDOWN_TIMEOUT_MS: timeoutMs(10_000),
});

/**
 * Migrations use their own connection string so that schema ownership can stay with a
 * privileged role while the API and worker run as restricted roles (docs/03, Phase 3).
 */
export const migrateEnvSchema = baseEnvSchema.extend({
  MIGRATION_DATABASE_URL: postgresUrl,
});

export type ApiEnv = z.infer<typeof apiEnvSchema>;
export type WorkerEnv = z.infer<typeof workerEnvSchema>;
export type MigrateEnv = z.infer<typeof migrateEnvSchema>;

export class EnvValidationError extends Error {
  constructor(readonly invalidKeys: readonly string[]) {
    super(`Invalid environment configuration: ${invalidKeys.join(', ')}`);
    this.name = 'EnvValidationError';
  }
}

/**
 * Validates configuration once at process start. The error names offending variables but
 * never echoes their values, which may be secrets such as database passwords.
 */
export function loadEnv<T extends z.ZodType>(
  schema: T,
  source: NodeJS.ProcessEnv = process.env,
): z.infer<T> {
  const result = schema.safeParse(source);
  if (!result.success) {
    const keys = [...new Set(result.error.issues.map((issue) => issue.path.join('.')))];
    throw new EnvValidationError(keys);
  }
  return result.data;
}
