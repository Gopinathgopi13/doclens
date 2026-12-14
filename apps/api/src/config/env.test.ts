import { describe, expect, it } from 'vitest';
import {
  EnvValidationError,
  apiEnvSchema,
  embeddingEndpoint,
  generationEndpoint,
  loadEnv,
  workerEnvSchema,
} from './env.js';

const SECRET_URL = 'postgres://doclens:super-secret-pw@db:5432/doclens';
const BASE = { DATABASE_URL: SECRET_URL, WEB_ORIGIN: 'http://localhost:3000' };

describe('loadEnv', () => {
  it('applies defaults for optional settings', () => {
    const env = loadEnv(apiEnvSchema, BASE);
    expect(env).toMatchObject({ PORT: 4000, LOG_LEVEL: 'info', NODE_ENV: 'development' });
  });

  it('coerces numeric strings', () => {
    expect(loadEnv(apiEnvSchema, { ...BASE, PORT: '8080' }).PORT).toBe(8080);
  });

  it('reports every invalid key without echoing values', () => {
    const run = () =>
      loadEnv(apiEnvSchema, {
        ...BASE,
        DATABASE_URL: 'mysql://u:super-secret-pw@h/db',
        PORT: '99999',
      });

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
    expect(() => loadEnv(apiEnvSchema, { WEB_ORIGIN: BASE.WEB_ORIGIN })).toThrow(/DATABASE_URL/);
  });

  it('normalizes WEB_ORIGIN to a bare origin', () => {
    const env = loadEnv(apiEnvSchema, { ...BASE, WEB_ORIGIN: 'https://app.example.com/some/path' });
    expect(env.WEB_ORIGIN).toBe('https://app.example.com');
  });

  it('requires https WEB_ORIGIN in production unless it is loopback', () => {
    const prod = { ...BASE, NODE_ENV: 'production' };
    expect(() => loadEnv(apiEnvSchema, { ...prod, WEB_ORIGIN: 'http://app.example.com' })).toThrow(
      /WEB_ORIGIN/,
    );
    expect(loadEnv(apiEnvSchema, { ...prod, WEB_ORIGIN: 'http://127.0.0.1:3000' }).WEB_ORIGIN).toBe(
      'http://127.0.0.1:3000',
    );
  });

  it.each([
    ['http://proxy.example.com/v1', 'false', false],
    ['http://proxy.example.com/v1', 'true', false], // public host: the override cannot enable it
    ['http://203.0.113.5/v1', 'true', false],
    ['http://embedding-stub:8080/v1', 'false', false],
    ['http://embedding-stub:8080/v1', 'true', true], // private service name + explicit override
    ['http://127.0.0.1:8080/v1', 'false', true],
    ['http://host.docker.internal:11434/v1', 'false', false],
    ['http://host.docker.internal:11434/v1', 'true', true], // model server on the Docker host
    ['https://api.openai.com/v1', 'false', true],
  ])('production OPENAI_BASE_URL %s with override=%s accepted=%s', (url, override, accepted) => {
    const env = {
      DATABASE_URL: SECRET_URL,
      NODE_ENV: 'production',
      OPENAI_BASE_URL: url,
      OPENAI_ALLOW_INSECURE_BASE_URL: override,
    };
    if (accepted) expect(loadEnv(workerEnvSchema, env).OPENAI_BASE_URL).toBe(url);
    else expect(() => loadEnv(workerEnvSchema, env)).toThrow(/OPENAI_BASE_URL/);
  });

  it.each(['EMBEDDING_BASE_URL', 'GENERATION_BASE_URL'])(
    'applies the production https rule to %s too',
    (key) => {
      const env = { ...BASE, NODE_ENV: 'production', [key]: 'http://llm.example.com/v1' };
      expect(() => loadEnv(apiEnvSchema, env)).toThrow(new RegExp(key));
      expect(loadEnv(apiEnvSchema, { ...env, [key]: 'https://llm.example.com/v1' })).toMatchObject({
        [key]: 'https://llm.example.com/v1',
      });
    },
  );

  it('uses the shared OPENAI_* settings unless a per-role endpoint is set', () => {
    const shared = loadEnv(apiEnvSchema, { ...BASE, OPENAI_API_KEY: 'shared-key' });
    expect(embeddingEndpoint(shared)).toEqual({
      apiKey: 'shared-key',
      baseUrl: 'https://api.openai.com/v1',
    });
    expect(generationEndpoint(shared)).toEqual(embeddingEndpoint(shared));

    const split = loadEnv(apiEnvSchema, {
      ...BASE,
      OPENAI_API_KEY: '',
      EMBEDDING_API_KEY: 'local',
      EMBEDDING_BASE_URL: 'http://127.0.0.1:11434/v1',
      GENERATION_API_KEY: 'hosted-key',
      GENERATION_BASE_URL: 'https://api.anthropic.com/v1/',
    });
    expect(embeddingEndpoint(split)).toEqual({
      apiKey: 'local',
      baseUrl: 'http://127.0.0.1:11434/v1',
    });
    expect(generationEndpoint(split)).toEqual({
      apiKey: 'hosted-key',
      baseUrl: 'https://api.anthropic.com/v1/',
    });
  });

  it.each([
    ['0', false],
    ['768', true],
    ['1536', true],
    ['3072', true],
    ['16001', false], // beyond pgvector's limit
  ])('EMBEDDING_DIMENSIONS=%s accepted=%s', (value, accepted) => {
    const env = { DATABASE_URL: SECRET_URL, EMBEDDING_DIMENSIONS: value };
    if (accepted) expect(loadEnv(workerEnvSchema, env).EMBEDDING_DIMENSIONS).toBe(Number(value));
    else expect(() => loadEnv(workerEnvSchema, env)).toThrow(/EMBEDDING_DIMENSIONS/);
  });

  it('treats an empty OPENAI_API_KEY as unset', () => {
    expect(
      loadEnv(workerEnvSchema, { DATABASE_URL: SECRET_URL, OPENAI_API_KEY: '' }).OPENAI_API_KEY,
    ).toBeUndefined();
  });
});
