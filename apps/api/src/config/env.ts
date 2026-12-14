import { z } from 'zod';

const postgresUrl = z.url({ protocol: /^postgres(ql)?$/ });
const timeoutMs = (fallback: number) =>
  z.coerce.number().int().min(100).max(120_000).default(fallback);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const int = (min: number, max: number, fallback: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback);
const optionalString = z.preprocess(
  (v) => (v === '' ? undefined : v),
  z.string().min(1).optional(),
);
const optionalHttpUrl = z.preprocess(
  (v) => (v === '' ? undefined : v),
  z.url({ protocol: /^https?$/ }).optional(),
);

/** pgvector's limit for the `vector` type; the column itself has no fixed width. */
export const MAX_EMBEDDING_DIMENSIONS = 16_000;

/** Document limits shared by the API (upload validation) and the worker (page limit). */
const documentLimitsSchema = z.object({
  DOC_MAX_BYTES: int(1_024, 100 * 1024 * 1024, 25 * 1024 * 1024),
  DOC_MAX_PAGES: int(1, 2_000, 300),
  DOC_MAX_PER_ACCOUNT: int(1, 10_000, 20),
  DOC_MAX_ACCOUNT_BYTES: int(1_024, 10 * 1024 * 1024 * 1024, 250 * 1024 * 1024),
  PDF_INSPECT_TIMEOUT_MS: int(1_000, 120_000, 15_000),
  /** Upload-time inspection only opens the document; it needs far less heap than extraction. */
  PDF_INSPECT_MEMORY_MB: int(64, 4_096, 256),
  PDF_INSPECT_CONCURRENCY: int(1, 32, 2),
  /** Uploads buffered/validated at once per API process; more get 503 immediately. */
  DOC_UPLOAD_CONCURRENCY: int(1, 64, 4),
  /** Uploads (new documents and versions) per user per 15 minutes. */
  DOC_UPLOADS_PER_USER: int(1, 10_000, 30),
  /** An upload that sends no bytes for this long is aborted (frees its upload slot). */
  DOC_UPLOAD_IDLE_TIMEOUT_MS: int(1_000, 600_000, 30_000),
  /** Absolute bound on receiving one upload body, however steadily it trickles in. */
  DOC_UPLOAD_DEADLINE_MS: int(5_000, 3_600_000, 300_000),
  PDF_EXTRACT_TIMEOUT_MS: int(1_000, 900_000, 120_000),
  PDF_THREAD_MEMORY_MB: int(64, 4_096, 512),
});

/**
 * Embedding provider settings shared by API and worker. Any service that speaks the OpenAI
 * HTTP protocol works (OpenAI, Gemini, Ollama, vLLM, OpenRouter, ...). EMBEDDING_* settings
 * win; OPENAI_API_KEY / OPENAI_BASE_URL are the shared fallback for both embeddings and
 * generation, so one provider needs only those two.
 */
const providerEnvShape = {
  /** The wire protocol, not the vendor: "openai" means the OpenAI-compatible HTTP API. */
  EMBEDDING_PROVIDER: z.literal('openai').default('openai'),
  /** Shared fallback key. Without any embedding key the worker claims no jobs. */
  OPENAI_API_KEY: optionalString,
  OPENAI_BASE_URL: z.url({ protocol: /^https?$/ }).default('https://api.openai.com/v1'),
  EMBEDDING_API_KEY: optionalString,
  EMBEDDING_BASE_URL: optionalHttpUrl,
  /** Allows plain HTTP to a private service name or host.docker.internal in production. */
  OPENAI_ALLOW_INSECURE_BASE_URL: z.stringbool().default(false),
  EMBEDDING_MODEL: z.string().min(1).default('text-embedding-3-small'),
  /**
   * Length of the vectors the model returns. Changing it, or the model, makes the worker
   * re-embed every stored document in the background (no re-upload).
   */
  EMBEDDING_DIMENSIONS: int(1, MAX_EMBEDDING_DIMENSIONS, 1536),
  /** Send `dimensions` in the request. Turn off for models that reject the parameter. */
  EMBEDDING_SEND_DIMENSIONS: z.stringbool().default(true),
  EMBEDDING_BATCH_SIZE: int(1, 512, 64),
  EMBEDDING_CONCURRENCY: int(1, 8, 2),
  EMBEDDING_TIMEOUT_MS: int(1_000, 120_000, 30_000),
  EMBEDDING_MAX_RETRIES: int(0, 10, 3),
};

/**
 * The bearer key and document text must never travel in cleartext to a remote host. In
 * production, plain HTTP is accepted only for loopback, or, when OPENAI_ALLOW_INSECURE_BASE_URL
 * is explicitly set, for a single-label host name (a private container/service name such as
 * the e2e stub) or host.docker.internal (a model server on the Docker host). A public host name or IP over HTTP is always refused, so the override cannot
 * expose traffic on the internet even if it is set by mistake.
 */
function baseEnvSchemaFor() {
  return z.object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
  });
}
const baseEnvSchema = baseEnvSchemaFor();

const PROVIDER_URL_KEYS = ['OPENAI_BASE_URL', 'EMBEDDING_BASE_URL', 'GENERATION_BASE_URL'] as const;

function checkProviderUrl(
  env: {
    NODE_ENV: string;
    OPENAI_ALLOW_INSECURE_BASE_URL: boolean;
  } & Partial<Record<(typeof PROVIDER_URL_KEYS)[number], string | undefined>>,
  ctx: z.RefinementCtx,
): void {
  if (env.NODE_ENV !== 'production') return;
  for (const key of PROVIDER_URL_KEYS) {
    const value = env[key];
    if (!value) continue;
    const url = new URL(value);
    if (url.protocol === 'https:' || LOOPBACK_HOSTS.has(url.hostname)) continue;
    // A single-label container/service name, or Docker's name for the host machine (a model
    // server such as Ollama running next to Compose). Neither resolves on the public internet.
    const privateServiceName =
      (/^[a-z0-9-]+$/i.test(url.hostname) && !/^\d+$/.test(url.hostname)) ||
      url.hostname === 'host.docker.internal';
    if (!(env.OPENAI_ALLOW_INSECURE_BASE_URL && privateServiceName)) {
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message:
          'must use https in production (plain HTTP only for loopback or an allowed private service name)',
      });
    }
  }
}

/** Generation settings (API only; also read by the live evaluation). */
const generationEnvShape = {
  GENERATION_API_KEY: optionalString,
  GENERATION_BASE_URL: optionalHttpUrl,
  /** Required for question answering; without it (or a key) asking returns 503. */
  GENERATION_MODEL: optionalString,
  GENERATION_TIMEOUT_MS: int(1_000, 120_000, 25_000),
  GENERATION_MAX_RETRIES: int(0, 3, 1),
  GENERATION_MAX_OUTPUT_TOKENS: int(100, 4_000, 900),
  /** Name of the output-limit field: some compatible servers only know the older max_tokens. */
  GENERATION_MAX_TOKENS_FIELD: z
    .enum(['max_completion_tokens', 'max_tokens'])
    .default('max_completion_tokens'),
  /** 0 by default; "omit" for models that only accept their default temperature. */
  GENERATION_TEMPERATURE: z.union([z.literal('omit'), z.coerce.number().min(0).max(2)]).default(0),
};

/** Provider settings alone, for tooling that has no database settings (the live evaluation). */
export const providerSettingsSchema = baseEnvSchemaFor()
  .extend(providerEnvShape)
  .extend(generationEnvShape)
  .superRefine(checkProviderUrl);

interface EndpointEnv {
  OPENAI_API_KEY?: string | undefined;
  OPENAI_BASE_URL: string;
}

export interface ProviderEndpoint {
  apiKey: string | undefined;
  baseUrl: string;
}

/** Embedding endpoint: EMBEDDING_* settings, else the shared OPENAI_* fallback. */
export function embeddingEndpoint(
  env: EndpointEnv & {
    EMBEDDING_API_KEY?: string | undefined;
    EMBEDDING_BASE_URL?: string | undefined;
  },
): ProviderEndpoint {
  return {
    apiKey: env.EMBEDDING_API_KEY ?? env.OPENAI_API_KEY,
    baseUrl: env.EMBEDDING_BASE_URL ?? env.OPENAI_BASE_URL,
  };
}

/** Generation endpoint: GENERATION_* settings, else the shared OPENAI_* fallback. */
export function generationEndpoint(
  env: EndpointEnv & {
    GENERATION_API_KEY?: string | undefined;
    GENERATION_BASE_URL?: string | undefined;
  },
): ProviderEndpoint {
  return {
    apiKey: env.GENERATION_API_KEY ?? env.OPENAI_API_KEY,
    baseUrl: env.GENERATION_BASE_URL ?? env.OPENAI_BASE_URL,
  };
}

export const apiEnvSchema = baseEnvSchema
  .extend(documentLimitsSchema.shape)
  .extend(providerEnvShape)
  .extend(generationEnvShape)
  .extend({
    QUERY_EMBEDDING_TIMEOUT_MS: int(1_000, 60_000, 10_000),
    /** Hard bound on producing one answer; the web proxy timeout must exceed it. */
    CHAT_DEADLINE_MS: int(5_000, 300_000, 60_000),
    CHAT_CONCURRENCY: int(1, 64, 4),
    /** Questions per user per 15 minutes. */
    CHAT_REQUESTS_PER_USER: int(1, 10_000, 60),
    /** Earlier user questions (never answers) passed to the model to interpret follow-ups. */
    CHAT_HISTORY_QUESTIONS: int(0, 20, 4),
    RAG_CANDIDATES_PER_LIST: int(1, 100, 20),
    RAG_MAX_EVIDENCE_CHUNKS: int(1, 20, 8),
    RAG_MAX_EVIDENCE_TOKENS: int(500, 30_000, 6_000),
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
  })
  .superRefine(checkProviderUrl);

export const workerEnvSchema = baseEnvSchema
  .extend(documentLimitsSchema.shape)
  .extend({
    /** Restricted worker role (doclens_worker). */
    DATABASE_URL: postgresUrl,
    SHUTDOWN_TIMEOUT_MS: timeoutMs(30_000),
    WORKER_CONCURRENCY: int(1, 16, 2),
    WORKER_POLL_INTERVAL_MS: int(100, 60_000, 2_000),
    JOB_LEASE_SECONDS: int(10, 3_600, 60),
    JOB_MAX_ATTEMPTS: int(1, 20, 5),
    JOB_TIMEOUT_MS: int(10_000, 3_600_000, 600_000),
    JOB_BACKOFF_BASE_MS: int(100, 600_000, 5_000),
    JOB_BACKOFF_CAP_MS: int(1_000, 3_600_000, 300_000),
    /** How often an idle worker looks for documents to re-embed after a model change. */
    REEMBED_SWEEP_INTERVAL_MS: int(1_000, 3_600_000, 60_000),
    ...providerEnvShape,
  })
  .superRefine(checkProviderUrl);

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
