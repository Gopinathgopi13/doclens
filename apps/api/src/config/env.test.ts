import { describe, expect, it } from 'vitest';
import { EnvValidationError, apiEnvSchema, loadEnv } from './env.js';

const SECRET_URL = 'postgres://doclens:super-secret-pw@db:5432/doclens';

describe('loadEnv', () => {
  it('applies defaults for optional settings', () => {
    const env = loadEnv(apiEnvSchema, { DATABASE_URL: SECRET_URL });
    expect(env).toMatchObject({ PORT: 4000, LOG_LEVEL: 'info', NODE_ENV: 'development' });
  });

  it('coerces numeric strings', () => {
    expect(loadEnv(apiEnvSchema, { DATABASE_URL: SECRET_URL, PORT: '8080' }).PORT).toBe(8080);
  });

  it('reports every invalid key without echoing values', () => {
    const run = () =>
      loadEnv(apiEnvSchema, { DATABASE_URL: 'mysql://u:super-secret-pw@h/db', PORT: '99999' });

    expect(run).toThrow(EnvValidationError);
    try {
      run();
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain('DATABASE_URL');
      expect(message).toContain('PORT');
      expect(message).not.toContain('super-secret-pw');
    }
  });

  it('rejects a missing database URL', () => {
    expect(() => loadEnv(apiEnvSchema, {})).toThrow(/DATABASE_URL/);
  });
});
