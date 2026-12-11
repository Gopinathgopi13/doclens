import { z } from 'zod';

const postgresUrl = z.url({ protocol: /^postgres(ql)?$/ });
const timeoutMs = (fallback: number) =>
  z.coerce.number().int().min(100).max(120_000).default(fallback);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const baseEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export const apiEnvSchema = baseEnvSchema
  .extend({
    PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
    /** Restricted runtime role (doclens_app). Never the migration/superuser role. */
    DATABASE_URL: postgresUrl,
    SHUTDOWN_TIMEOUT_MS: timeoutMs(10_000),
    /**
     * Browser origin of the web app (scheme://host[:port]). Unsafe requests must carry exactly
     * this Origin. Its scheme also decides whether session cookies are Secure.
     */
    WEB_ORIGIN: z.url({ protocol: /^https?$/ }).transform((value) => new URL(value).origin),
    /**
     * Number of proxies in front of the API that append to X-Forwarded-For. 1 in Compose (the
     * web proxy); add one per extra reverse proxy. 0 means the API is reached directly.
     */
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
    SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(168),
    AUTH_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1_000).max(86_400_000).default(900_000),
    /** Signup + login attempts per client IP per window. */
    AUTH_RATE_LIMIT_PER_IP: z.coerce.number().int().min(1).max(10_000).default(30),
    /** Failed logins per email address per window (successful logins are not counted). */
    AUTH_LOGIN_FAILURES_PER_EMAIL: z.coerce.number().int().min(1).max(1_000).default(10),
  })
  .superRefine((env, ctx) => {
    const origin = new URL(env.WEB_ORIGIN);
    // Session cookies are only Secure over HTTPS; refuse plain HTTP in production except on
    // loopback (local Compose), where browsers treat the origin as trustworthy anyway.
    if (
      env.NODE_ENV === 'production' &&
      origin.protocol !== 'https:' &&
      !LOOPBACK_HOSTS.has(origin.hostname)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['WEB_ORIGIN'],
        message: 'must use https in production',
      });
    }
  });

export const workerEnvSchema = baseEnvSchema.extend({
  /** Restricted worker role (doclens_worker). */
  DATABASE_URL: postgresUrl,
  WORKER_HEARTBEAT_INTERVAL_MS: timeoutMs(15_000),
  SHUTDOWN_TIMEOUT_MS: timeoutMs(10_000),
});

/** Printable ASCII only: SASLprep is then the identity, so client-side SCRAM verifiers match. */
const runtimeRolePassword = z
  .string()
  .min(16)
  .max(128)
  .regex(/^[\x21-\x7e]+$/, 'must be printable ASCII without spaces');

/**
 * Migrations run as the privileged owner role. The same process then sets the login
 * passwords of the restricted runtime roles created by the migrations (docs/03).
 */
export const migrateEnvSchema = baseEnvSchema.extend({
  MIGRATION_DATABASE_URL: postgresUrl,
  APP_DB_PASSWORD: runtimeRolePassword,
  WORKER_DB_PASSWORD: runtimeRolePassword,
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
