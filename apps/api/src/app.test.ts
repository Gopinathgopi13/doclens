import {
  errorResponseSchema,
  livenessResponseSchema,
  readinessResponseSchema,
} from '@doclens/contracts';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp, type AppDependencies } from './app.js';
import { createLogger } from './infrastructure/logger.js';

function buildApp(overrides: Partial<AppDependencies> = {}) {
  return createApp({
    logger: createLogger({ level: 'silent', service: 'api' }),
    checkDatabase: () => Promise.resolve(true),
    isShuttingDown: () => false,
    ...overrides,
  });
}

describe('GET /api/v1/health/live', () => {
  it('returns ok without touching the database', async () => {
    const checkDatabase = vi.fn(() => Promise.resolve(false));
    const res = await request(buildApp({ checkDatabase })).get('/api/v1/health/live');

    expect(res.status).toBe(200);
    expect(livenessResponseSchema.parse(res.body)).toEqual({ status: 'ok' });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(checkDatabase).not.toHaveBeenCalled();
  });
});

describe('GET /api/v1/health/ready', () => {
  it('returns 200 when the database is reachable', async () => {
    const res = await request(buildApp()).get('/api/v1/health/ready');
    expect(res.status).toBe(200);
    expect(readinessResponseSchema.parse(res.body)).toEqual({
      status: 'ok',
      checks: { database: 'ok' },
    });
  });

  it('returns 503 when the database is unreachable', async () => {
    const res = await request(buildApp({ checkDatabase: () => Promise.resolve(false) })).get(
      '/api/v1/health/ready',
    );
    expect(res.status).toBe(503);
    expect(readinessResponseSchema.parse(res.body).checks.database).toBe('unavailable');
  });

  it('returns 503 while shutting down, even if the database is fine', async () => {
    const res = await request(buildApp({ isShuttingDown: () => true })).get('/api/v1/health/ready');
    expect(res.status).toBe(503);
  });
});

describe('request ids', () => {
  it('echoes a well-formed incoming request id', async () => {
    const res = await request(buildApp())
      .get('/api/v1/health/live')
      .set('x-request-id', 'proxy-abc_1');
    expect(res.headers['x-request-id']).toBe('proxy-abc_1');
  });

  it('replaces a malformed request id', async () => {
    const res = await request(buildApp())
      .get('/api/v1/health/live')
      .set('x-request-id', 'x'.repeat(200));
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('error envelope', () => {
  it('returns NOT_FOUND for unknown routes with the response request id', async () => {
    const res = await request(buildApp()).get('/api/v1/nope');
    expect(res.status).toBe(404);
    const body = errorResponseSchema.parse(res.body);
    expect(body.error.code).toBe('NOT_FOUND');
    expect(body.error.requestId).toBe(res.headers['x-request-id']);
  });

  it('maps malformed JSON to VALIDATION_ERROR', async () => {
    const res = await request(buildApp())
      .post('/api/v1/health/live')
      .set('content-type', 'application/json')
      .send('{"broken":');
    expect(res.status).toBe(400);
    expect(errorResponseSchema.parse(res.body).error.code).toBe('VALIDATION_ERROR');
  });

  it('maps oversized JSON bodies to 413', async () => {
    const res = await request(buildApp())
      .post('/api/v1/health/live')
      .set('content-type', 'application/json')
      .send(JSON.stringify({ data: 'x'.repeat(200 * 1024) }));
    expect(res.status).toBe(413);
  });

  it('does not advertise the framework', async () => {
    const res = await request(buildApp()).get('/api/v1/health/live');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});
