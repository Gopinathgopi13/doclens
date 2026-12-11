import { errorResponseSchema } from '@doclens/contracts';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { WEB_ORIGIN } from '../test/app-helpers.js';
import { buildUnitApp } from '../test/unit-app.js';

describe('origin check (CSRF)', () => {
  const { app } = buildUnitApp();

  it.each(['post', 'put', 'patch', 'delete'] as const)(
    'rejects %s without an allowed Origin before routing',
    async (method) => {
      const res = await request(app)
        [method]('/api/v1/anything')
        .set('Origin', 'https://evil.example');
      expect(res.status).toBe(403);
      expect(errorResponseSchema.parse(res.body).error.code).toBe('FORBIDDEN');
    },
  );

  it('allows safe methods without Origin', async () => {
    expect((await request(app).get('/api/v1/health/live')).status).toBe(200);
  });

  it('lets an allowed Origin through to routing', async () => {
    const res = await request(app).post('/api/v1/anything').set('Origin', WEB_ORIGIN);
    expect(res.status).toBe(404);
  });

  it('rejects the literal "null" origin (sandboxed frames, file://)', async () => {
    const res = await request(app).post('/api/v1/auth/logout').set('Origin', 'null');
    expect(res.status).toBe(403);
  });
});
