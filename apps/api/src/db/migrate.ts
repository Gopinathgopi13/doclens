import { loadEnv, migrateEnvSchema } from '../config/env.js';
import { createLogger } from '../infrastructure/logger.js';
import { runMain } from '../lib/process.js';
import { runMigrations } from './migrator.js';

runMain('migrate', async () => {
  const env = loadEnv(migrateEnvSchema);
  const logger = createLogger({ level: env.LOG_LEVEL, service: 'migrate' });
  logger.info('applying migrations');
  await runMigrations(env.MIGRATION_DATABASE_URL);
  logger.info('migrations complete');
});
