import { errorResponseSchema } from '@doclens/contracts';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { WEB_ORIGIN } from '../../test/app-helpers.js';
import { buildUnitApp } from '../../test/unit-app.js';

const PASSWORD = 'correct horse battery staple';

function appWithLimits(perIp: number, loginFailuresPerEmail: number, trustProxyHops = 0) {
  return buildUnitApp(
    {},
    {
      trustProxyHops,
      authRateLimit: { windowMs: 60_000, perIp, loginFailuresPerEmail },
    },
  ).app;
}

const login = (app: ReturnType<typeof appWithLimits>, email: string, xff?: string) => {
  const req = request(app).post('/api/v1/auth/login').set('Origin', WEB_ORIGIN);
  return (xff ? req.set('X-Forwarded-For', xff) : req).send({ email, password: PASSWORD });
};

describe('authentication rate limiting', () => {
  it('limits signup/login attempts per client IP with a 429 envelope and Retry-After', async () => {
    const app = appWithLimits(3, 100);
    for (let i = 0; i < 3; i += 1) {
      expect((await login(app, `user${String(i)}@example.test`)).status).toBe(401);
    }
    const limited = await login(app, 'another@example.test');
    expect(limited.status).toBe(429);
    expect(errorResponseSchema.parse(limited.body).error.code).toBe('RATE_LIMITED');
    // Time left in the window, not the window length.
    const retryAfter = Number(limited.headers['retry-after']);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(60);

    const signup = await request(app)
      .post('/api/v1/auth/signup')
      .set('Origin', WEB_ORIGIN)
      .send({ email: 'new@example.test', password: PASSWORD });
    expect(signup.status).toBe(429);
  });

  it('limits failed logins per email and client IP', async () => {
    const app = appWithLimits(100, 2, 1);
    const attacker = '198.51.100.66';
    expect((await login(app, 'victim@example.test', attacker)).status).toBe(401);
    expect((await login(app, 'VICTIM@example.test', attacker)).status).toBe(401);
    expect((await login(app, 'victim@example.test', attacker)).status).toBe(429);
    // The same IP can still try other accounts until the per-IP limit applies.
    expect((await login(app, 'other@example.test', attacker)).status).toBe(401);
  });

  it('does not let an attacker lock the account owner out from another IP', async () => {
    const { app } = buildUnitApp(
      {},
      {
        trustProxyHops: 1,
        authRateLimit: { windowMs: 60_000, perIp: 100, loginFailuresPerEmail: 2 },
      },
    );
    await request(app)
      .post('/api/v1/auth/signup')
      .set('Origin', WEB_ORIGIN)
      .set('X-Forwarded-For', '192.0.2.10')
      .send({ email: 'victim@example.test', password: PASSWORD });
    for (let i = 0; i < 5; i += 1) {
      await request(app)
        .post('/api/v1/auth/login')
        .set('Origin', WEB_ORIGIN)
        .set('X-Forwarded-For', '198.51.100.66')
        .send({ email: 'victim@example.test', password: 'wrong password!!' });
    }
    expect((await login(app, 'victim@example.test', '192.0.2.10')).status).toBe(200);
  });

  it('does not count successful logins against the per-email limit', async () => {
    const { app } = buildUnitApp(
      {},
      {
        authRateLimit: { windowMs: 60_000, perIp: 100, loginFailuresPerEmail: 1 },
      },
    );
    await request(app)
      .post('/api/v1/auth/signup')
      .set('Origin', WEB_ORIGIN)
      .send({ email: 'ok@example.test', password: PASSWORD });
    for (let i = 0; i < 3; i += 1) {
      expect((await login(app, 'ok@example.test')).status).toBe(200);
    }
  });

  it('ignores spoofed X-Forwarded-For entries beyond the trusted proxy hop', async () => {
    // Behind one trusted proxy, only the rightmost entry (appended by that proxy) counts.
    const app = appWithLimits(2, 100, 1);
    const spoofed = (n: number) => `10.0.0.${String(n)}, 203.0.113.7`;
    expect((await login(app, 'a@example.test', spoofed(1))).status).toBe(401);
    expect((await login(app, 'b@example.test', spoofed(2))).status).toBe(401);
    expect((await login(app, 'c@example.test', spoofed(3))).status).toBe(429);
  });

  it('ignores X-Forwarded-For entirely when no proxy is trusted', async () => {
    const app = appWithLimits(1, 100, 0);
    expect((await login(app, 'a@example.test', '203.0.113.1')).status).toBe(401);
    expect((await login(app, 'b@example.test', '203.0.113.2')).status).toBe(429);
  });
});
