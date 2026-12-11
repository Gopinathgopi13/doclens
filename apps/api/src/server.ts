import { once } from 'node:events';
import { createApp } from './app.js';
import { apiEnvSchema, loadEnv } from './config/env.js';
import { checkDatabase, createPool } from './db/pool.js';
import { createPrismaClient } from './db/prisma.js';
import { createLogger } from './infrastructure/logger.js';
import { onShutdown, runMain } from './lib/process.js';
import { createAuthRepository } from './modules/auth/auth.repository.js';
import { createAuthService } from './modules/auth/auth.service.js';
import { sessionCookieConfig } from './modules/auth/session-cookie.js';

runMain('api', async () => {
  const env = loadEnv(apiEnvSchema);
  const logger = createLogger({ level: env.LOG_LEVEL, service: 'api' });
  const pool = createPool(env.DATABASE_URL, logger, 'doclens-api');
  const prisma = createPrismaClient(pool);

  let shuttingDown = false;
  const app = createApp({
    logger,
    checkDatabase: () => checkDatabase(pool),
    isShuttingDown: () => shuttingDown,
    authService: createAuthService({
      repository: createAuthRepository(prisma),
      sessionTtlSeconds: env.SESSION_TTL_HOURS * 3_600,
    }),
    config: {
      webOrigin: env.WEB_ORIGIN,
      trustProxyHops: env.TRUST_PROXY_HOPS,
      sessionCookie: sessionCookieConfig(env.WEB_ORIGIN),
      authRateLimit: {
        windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
        perIp: env.AUTH_RATE_LIMIT_PER_IP,
        loginFailuresPerEmail: env.AUTH_LOGIN_FAILURES_PER_EMAIL,
      },
    },
  });

  const server = app.listen(env.PORT);
  try {
    // Rejects on a listen 'error' (e.g. EADDRINUSE) so runMain reports it as a startup failure.
    await once(server, 'listening');
  } catch (error) {
    await prisma.$disconnect();
    await pool.end();
    throw error;
  }
  logger.info({ port: env.PORT }, 'api listening');

  onShutdown(logger, env.SHUTDOWN_TIMEOUT_MS, async () => {
    shuttingDown = true;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    await prisma.$disconnect();
    await pool.end();
  });
});
