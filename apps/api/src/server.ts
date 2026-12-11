import { once } from 'node:events';
import { createApp } from './app.js';
import { apiEnvSchema, loadEnv } from './config/env.js';
import { checkDatabase, createPool } from './db/pool.js';
import { createLogger } from './infrastructure/logger.js';
import { onShutdown, runMain } from './lib/process.js';

runMain('api', async () => {
  const env = loadEnv(apiEnvSchema);
  const logger = createLogger({ level: env.LOG_LEVEL, service: 'api' });
  const pool = createPool(env.DATABASE_URL, logger, 'doclens-api');

  let shuttingDown = false;
  const app = createApp({
    logger,
    checkDatabase: () => checkDatabase(pool),
    isShuttingDown: () => shuttingDown,
  });

  const server = app.listen(env.PORT);
  try {
    // Rejects on a listen 'error' (e.g. EADDRINUSE) so runMain reports it as a startup failure.
    await once(server, 'listening');
  } catch (error) {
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
    await pool.end();
  });
});
