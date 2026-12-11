import { createApp, type AppConfig, type AppDependencies } from '../app.js';
import { createLogger } from '../infrastructure/logger.js';
import { createAuthService } from '../modules/auth/auth.service.js';
import type { DocumentsService } from '../modules/documents/documents.service.js';
import { testConfig } from './app-helpers.js';
import { createFakeAuthRepository } from './fake-auth.js';

const unavailable = () =>
  Promise.reject(new Error('documents service not available in unit tests'));
const unavailableDocumentsService: DocumentsService = {
  list: unavailable,
  get: unavailable,
  create: unavailable,
  replace: unavailable,
  retry: unavailable,
  discardPending: unavailable,
  remove: unavailable,
  preview: unavailable,
};

/** App with an in-memory auth repository: no database needed. */
export function buildUnitApp(
  overrides: Partial<Omit<AppDependencies, 'config'>> = {},
  config: Partial<AppConfig> = {},
) {
  const fake = createFakeAuthRepository();
  const app = createApp({
    logger: createLogger({ level: 'silent', service: 'api' }),
    checkDatabase: () => Promise.resolve(true),
    isShuttingDown: () => false,
    authService: createAuthService({ repository: fake.repository, sessionTtlSeconds: 3_600 }),
    // Document routes are exercised by integration tests against PostgreSQL.
    documentsService: unavailableDocumentsService,
    config: testConfig(config),
    ...overrides,
  });
  return { app, ...fake };
}
