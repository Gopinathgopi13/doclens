import { errorResponseSchema } from '@doclens/contracts';
import express from 'express';
import { pinoHttp } from 'pino-http';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createLogger } from '../infrastructure/logger.js';
import { AppError } from '../lib/errors.js';
import { errorHandler } from './error-handler.js';

function appThrowing(error: unknown) {
  const app = express();
  app.use(pinoHttp({ logger: createLogger({ level: 'silent', service: 'api' }) }));
  app.get('/boom', () => {
    throw error;
  });
  app.get('/async-boom', async () => {
    await Promise.resolve();
    throw error;
  });
  app.use(errorHandler);
  return app;
}

describe('errorHandler', () => {
  it('passes AppError code, status and message through', async () => {
    const res = await request(appThrowing(new AppError(409, 'VERSION_CONFLICT', 'Stale.'))).get(
      '/boom',
    );
    expect(res.status).toBe(409);
    expect(errorResponseSchema.parse(res.body).error).toMatchObject({
      code: 'VERSION_CONFLICT',
      message: 'Stale.',
    });
  });

  it('maps Zod errors to VALIDATION_ERROR', async () => {
    const zodError = z.object({ a: z.string() }).safeParse({}).error;
    const res = await request(appThrowing(zodError)).get('/boom');
    expect(res.status).toBe(400);
    expect(errorResponseSchema.parse(res.body).error.code).toBe('VALIDATION_ERROR');
  });

  it('hides internal details of unexpected errors, including from async handlers', async () => {
    const internal = new Error('connection to db-internal:5432 failed password=hunter2');
    for (const path of ['/boom', '/async-boom']) {
      const res = await request(appThrowing(internal)).get(path);
      expect(res.status).toBe(500);
      const body = errorResponseSchema.parse(res.body);
      expect(body.error.code).toBe('INTERNAL_ERROR');
      expect(JSON.stringify(res.body)).not.toMatch(/hunter2|db-internal|at /);
    }
  });

  it('keeps the status of non-body-parser http errors instead of calling them malformed', async () => {
    const unauthorized = Object.assign(new Error('internal auth detail'), {
      status: 401,
      expose: true,
    });
    const res = await request(appThrowing(unauthorized)).get('/boom');
    expect(res.status).toBe(401);
    const body = errorResponseSchema.parse(res.body);
    expect(body.error.code).toBe('UNAUTHENTICATED');
    expect(body.error.message).not.toContain('internal auth detail');
  });

  it('maps an unsupported body charset to 415', async () => {
    const charsetError = Object.assign(new Error('unsupported charset "UTF-7"'), {
      status: 415,
      type: 'charset.unsupported',
    });
    const res = await request(appThrowing(charsetError)).get('/boom');
    expect(res.status).toBe(415);
    expect(errorResponseSchema.parse(res.body).error.code).toBe('VALIDATION_ERROR');
  });
});
