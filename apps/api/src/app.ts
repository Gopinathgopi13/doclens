import { randomUUID } from 'node:crypto';
import { API_BASE_PATH } from '@doclens/contracts';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { serializeError, type Logger } from './infrastructure/logger.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import { healthRouter, type HealthDependencies } from './modules/health/health.routes.js';

export interface AppDependencies extends HealthDependencies {
  logger: Logger;
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const HEALTH_PATH = `${API_BASE_PATH}/health`;

export function createApp(deps: AppDependencies): Express {
  const app = express();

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
  app.use(express.json({ limit: '100kb' }));

  app.use(HEALTH_PATH, healthRouter(deps));
  // Feature modules (auth, documents, conversations) mount here in later phases.

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
