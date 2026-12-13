import { randomUUID } from 'node:crypto';
import { API_BASE_PATH } from '@doclens/contracts';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { serializeError, type Logger } from './infrastructure/logger.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import { requireAllowedOrigin } from './middleware/origin-check.js';
import { authRouter } from './modules/auth/auth.routes.js';
import {
  conversationsRouter,
  type ChatLimits,
} from './modules/conversations/conversations.routes.js';
import type { ConversationsService } from './modules/conversations/conversations.service.js';
import { documentsRouter } from './modules/documents/documents.routes.js';
import type { DocumentsService } from './modules/documents/documents.service.js';
import type { AuthService } from './modules/auth/auth.service.js';
import type { AuthRateLimitConfig } from './modules/auth/rate-limit.js';
import type { SessionCookieConfig } from './modules/auth/session-cookie.js';
import { healthRouter, type HealthDependencies } from './modules/health/health.routes.js';

export interface AppConfig {
  webOrigin: string;
  /** Proxies in front of the API that append X-Forwarded-For (see env TRUST_PROXY_HOPS). */
  trustProxyHops: number;
  sessionCookie: SessionCookieConfig;
  authRateLimit: AuthRateLimitConfig;
  maxUploadBytes: number;
  uploadIdleTimeoutMs: number;
  uploadDeadlineMs: number;
  uploadConcurrency: number;
  uploadsPerUserPerWindow: number;
  /**
   * False when no embedding provider is configured (no OPENAI_API_KEY). The worker shares this
   * configuration, so new uploads, replacements and retries could never be processed: they are
   * refused with 503 instead of staying "processing" forever. Reading and deleting still work.
   */
  ingestionAvailable: boolean;
  chat: ChatLimits;
}

export interface AppDependencies extends HealthDependencies {
  logger: Logger;
  authService: AuthService;
  documentsService: DocumentsService;
  conversationsService: ConversationsService;
  config: AppConfig;
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const HEALTH_PATH = `${API_BASE_PATH}/health`;

export function createApp(deps: AppDependencies): Express {
  const { config } = deps;
  const app = express();
  // req.ip = the address `trustProxyHops` entries from the right of X-Forwarded-For. Entries
  // further left are client-controlled and ignored. Never `true`, which trusts any value.
  app.set('trust proxy', config.trustProxyHops);

  app.use(
    pinoHttp({
      logger: deps.logger,
      // Accept the proxy's correlation id when well-formed; otherwise mint one.
      genReqId(req, res) {
        const incoming = req.headers['x-request-id'];
        const id =
          typeof incoming === 'string' && REQUEST_ID_PATTERN.test(incoming)
            ? incoming
            : randomUUID();
        res.setHeader('x-request-id', id);
        return id;
      },
      // Log routing metadata only: no headers (cookies), bodies or query strings.
      serializers: {
        req: (req: { id: unknown; method: string; url: string }) => ({
          id: req.id,
          method: req.method,
          path: req.url.split('?')[0],
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
        err: serializeError,
      },
      autoLogging: { ignore: (req) => req.url.startsWith(HEALTH_PATH) },
      customLogLevel: (_req, res, err) =>
        err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
    }),
  );
  app.use(helmet());
  // Every API response is per-user or live state: never cache it anywhere.
  app.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  // Before body parsing, so cross-origin writes are rejected without reading the body.
  app.use(requireAllowedOrigin(config.webOrigin));
  app.use(express.json({ limit: '100kb' }));

  app.use(HEALTH_PATH, healthRouter(deps));
  app.use(
    `${API_BASE_PATH}/auth`,
    authRouter({
      service: deps.authService,
      cookie: config.sessionCookie,
      rateLimit: config.authRateLimit,
    }),
  );

  app.use(
    `${API_BASE_PATH}/documents`,
    documentsRouter({
      service: deps.documentsService,
      auth: deps.authService,
      cookie: config.sessionCookie,
      maxUploadBytes: config.maxUploadBytes,
      uploadIdleTimeoutMs: config.uploadIdleTimeoutMs,
      uploadDeadlineMs: config.uploadDeadlineMs,
      uploadConcurrency: config.uploadConcurrency,
      uploadsPerUserPerWindow: config.uploadsPerUserPerWindow,
      ingestionAvailable: config.ingestionAvailable,
    }),
  );

  app.use(
    `${API_BASE_PATH}/conversations`,
    conversationsRouter({
      service: deps.conversationsService,
      auth: deps.authService,
      cookie: config.sessionCookie,
      chat: config.chat,
    }),
  );

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
