import { describe, expect, it } from 'vitest';
import { errorResponseSchema, readinessResponseSchema } from './index.js';

describe('errorResponseSchema', () => {
  it('accepts the documented envelope', () => {
    const body = { error: { code: 'NOT_FOUND', message: 'Not found', requestId: 'r1' } };
    expect(errorResponseSchema.parse(body)).toEqual(body);
  });

  it('rejects unknown error codes', () => {
    const body = { error: { code: 'TEAPOT', message: 'x', requestId: 'r1' } };
    expect(errorResponseSchema.safeParse(body).success).toBe(false);
  });
});

describe('readinessResponseSchema', () => {
  it('rejects statuses outside ok/unavailable', () => {
    const body = { status: 'degraded', checks: { database: 'ok' } };
    expect(readinessResponseSchema.safeParse(body).success).toBe(false);
  });
});
