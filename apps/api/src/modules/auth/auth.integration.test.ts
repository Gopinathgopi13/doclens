import { authUserResponseSchema, errorResponseSchema } from '@doclens/contracts';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildIntegrationApp, WEB_ORIGIN } from '../../test/app-helpers.js';
import { poolFor, uniqueEmail } from '../../test/db-helpers.js';
import { hashSessionToken } from './session-token.js';

const PASSWORD = 'correct horse battery staple';
const COOKIE = 'doclens_session';

let appPool: pg.Pool;
let admin: pg.Pool;
let ctx: ReturnType<typeof buildIntegrationApp>;

beforeAll(() => {
  appPool = poolFor('app');
  admin = poolFor('migration', 2);
  ctx = buildIntegrationApp(appPool);
});

afterAll(async () => {
  await ctx.prisma.$disconnect();
  await appPool.end();
  await admin.end();
});

/** Extracts the raw session token from a Set-Cookie response header. */
function sessionToken(res: request.Response): string {
  const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
  const cookie = cookies.find((c) => c.startsWith(`${COOKIE}=`));
  if (!cookie) throw new Error('no session cookie set');
  return decodeURIComponent(cookie.split(';')[0]?.split('=')[1] ?? '');
}

const post = (path: string, body: unknown) =>
  request(ctx.app)
    .post(`/api/v1/auth${path}`)
    .set('Origin', WEB_ORIGIN)
    .send(body as object);

const me = (token?: string) => {
  const req = request(ctx.app).get('/api/v1/auth/me');
  return token === undefined ? req : req.set('Cookie', `${COOKIE}=${token}`);
};

async function signup(email = uniqueEmail()) {
  const res = await post('/signup', { email, password: PASSWORD });
  expect(res.status).toBe(201);
  return { email, token: sessionToken(res), res };
}

describe('signup', () => {
  it('creates the user, normalizes the email and sets a hardened session cookie', async () => {
    const email = uniqueEmail('Alice');
    const res = await post('/signup', { email: `  ${email.toUpperCase()} `, password: PASSWORD });

    expect(res.status).toBe(201);
    const body = authUserResponseSchema.parse(res.body);
    expect(body.user.email).toBe(email.toLowerCase());
    const cookie = ([] as string[]).concat(res.headers['set-cookie'] ?? []).join(';');
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).not.toMatch(/Secure/); // http origin in tests; https origins get Secure
    expect(res.headers['cache-control']).toBe('no-store');
    expect(JSON.stringify(res.body)).not.toMatch(/argon2|password|token/i);
  });

  it('stores only a hash of the session token and an Argon2id password hash', async () => {
    const { email, token } = await signup();
    const { rows } = await admin.query<{ password_hash: string; token_hash: Buffer }>(
      `SELECT u.password_hash, s.token_hash FROM users u JOIN sessions s ON s.user_id = u.id
       WHERE u.email = $1`,
      [email],
    );
    expect(rows[0]?.password_hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(rows[0]?.token_hash.equals(hashSessionToken(token))).toBe(true);
    expect(rows[0]?.token_hash.toString('utf8')).not.toContain(token);
  });

  it('rejects a duplicate email with 409 regardless of case', async () => {
    const { email } = await signup();
    const res = await post('/signup', { email: email.toUpperCase(), password: PASSWORD });
    expect(res.status).toBe(409);
    expect(errorResponseSchema.parse(res.body).error.code).toBe('EMAIL_ALREADY_REGISTERED');
  });

  it('registers exactly one account under concurrent signups for one email', async () => {
    const email = uniqueEmail('race');
    const results = await Promise.all(
      Array.from({ length: 8 }, () => post('/signup', { email, password: PASSWORD })),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(7);
    const { rows } = await admin.query('SELECT 1 FROM users WHERE email = $1', [email]);
    expect(rows).toHaveLength(1);
  });

  it.each([
    [{ email: 'not-an-email', password: PASSWORD }, 'email'],
    [{ email: uniqueEmail(), password: 'short' }, 'password'],
    [{ email: uniqueEmail(), password: 'x'.repeat(129) }, 'password'],
    [{ email: uniqueEmail(), password: PASSWORD, role: 'admin' }, ''],
  ])('rejects invalid input %# with field details', async (body, field) => {
    const res = await post('/signup', body);
    expect(res.status).toBe(400);
    const error = errorResponseSchema.parse(res.body).error;
    expect(error.code).toBe('VALIDATION_ERROR');
    if (field) expect(error.details?.map((d) => d.path)).toContain(field);
    expect(JSON.stringify(res.body)).not.toContain(PASSWORD);
  });
});

describe('login', () => {
  it('issues a new session for valid credentials', async () => {
    const { email } = await signup();
    const res = await post('/login', { email: email.toUpperCase(), password: PASSWORD });
    expect(res.status).toBe(200);
    expect(authUserResponseSchema.parse(res.body).user.email).toBe(email);
    expect((await me(sessionToken(res))).status).toBe(200);
  });

  it('returns the same generic 401 for a wrong password and an unknown email', async () => {
    const { email } = await signup();
    const wrong = await post('/login', { email, password: `${PASSWORD}!` });
    const unknown = await post('/login', { email: uniqueEmail('ghost'), password: PASSWORD });

    for (const res of [wrong, unknown]) {
      expect(res.status).toBe(401);
      expect(res.headers['set-cookie']).toBeUndefined();
    }
    const a = errorResponseSchema.parse(wrong.body).error;
    const b = errorResponseSchema.parse(unknown.body).error;
    expect([a.code, a.message]).toEqual([b.code, b.message]);
    expect(a.code).toBe('INVALID_CREDENTIALS');
  });

  it('prevents session fixation: a presented session is revoked and never reused', async () => {
    const { email, token: before } = await signup();
    const res = await request(ctx.app)
      .post('/api/v1/auth/login')
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', `${COOKIE}=${before}`)
      .send({ email, password: PASSWORD });

    const after = sessionToken(res);
    expect(after).not.toBe(before);
    expect((await me(before)).status).toBe(401);
    expect((await me(after)).status).toBe(200);
  });
});

describe('sessions', () => {
  it('returns the current user for a valid session and 401 without one', async () => {
    const { email, token } = await signup();
    const ok = await me(token);
    expect(ok.status).toBe(200);
    expect(authUserResponseSchema.parse(ok.body).user.email).toBe(email);
    expect(ok.headers['cache-control']).toBe('no-store');

    const anonymous = await me();
    expect(anonymous.status).toBe(401);
    expect(errorResponseSchema.parse(anonymous.body).error.code).toBe('UNAUTHENTICATED');
  });

  it.each(['garbage', 'a'.repeat(43) + '=', "' OR 1=1 --", 'A'.repeat(43)])(
    'rejects malformed or unknown token %#',
    async (token) => {
      expect((await me(encodeURIComponent(token))).status).toBe(401);
    },
  );

  it('rejects an expired session', async () => {
    const { token } = await signup();
    await admin.query(
      "UPDATE sessions SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 second' WHERE token_hash = $1",
      [hashSessionToken(token)],
    );
    expect((await me(token)).status).toBe(401);
  });

  it('rejects a revoked (deleted) session and tells the browser to drop the cookie', async () => {
    const { token } = await signup();
    await admin.query('DELETE FROM sessions WHERE token_hash = $1', [hashSessionToken(token)]);
    const res = await me(token);
    expect(res.status).toBe(401);
    const cleared = ([] as string[]).concat(res.headers['set-cookie'] ?? []).join(';');
    expect(cleared).toMatch(new RegExp(`${COOKIE}=;`));
  });

  it('does not send Set-Cookie on 401 when no cookie was presented', async () => {
    expect((await me()).headers['set-cookie']).toBeUndefined();
  });

  it('purges expired sessions of other users when anyone logs in', async () => {
    const { token: stale } = await signup();
    await admin.query(
      "UPDATE sessions SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 second' WHERE token_hash = $1",
      [hashSessionToken(stale)],
    );
    const { email } = await signup();
    await post('/login', { email, password: PASSWORD });
    const { rowCount } = await admin.query('SELECT 1 FROM sessions WHERE token_hash = $1', [
      hashSessionToken(stale),
    ]);
    expect(rowCount).toBe(0);
  });

  it('logout revokes the session server-side and clears the cookie', async () => {
    const { token } = await signup();
    const res = await request(ctx.app)
      .post('/api/v1/auth/logout')
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', `${COOKIE}=${token}`);

    expect(res.status).toBe(204);
    const cleared = ([] as string[]).concat(res.headers['set-cookie'] ?? []).join(';');
    expect(cleared).toMatch(new RegExp(`${COOKIE}=;`));
    expect(cleared).toMatch(/Expires=Thu, 01 Jan 1970/);
    // Replaying the old cookie must not work.
    expect((await me(token)).status).toBe(401);
  });

  it('logout without a session is a harmless 204', async () => {
    const res = await request(ctx.app).post('/api/v1/auth/logout').set('Origin', WEB_ORIGIN);
    expect(res.status).toBe(204);
  });
});

describe('CSRF origin validation', () => {
  it.each([
    ['missing', undefined],
    ['foreign', 'https://evil.example'],
    ['lookalike', 'http://localhost:3000.evil.example'],
  ])('rejects signup, login and logout with a %s Origin', async (_label, origin) => {
    for (const path of ['/signup', '/login', '/logout']) {
      const req = request(ctx.app).post(`/api/v1/auth${path}`);
      const res = await (origin ? req.set('Origin', origin) : req).send({
        email: uniqueEmail(),
        password: PASSWORD,
      });
      expect(res.status).toBe(403);
      expect(errorResponseSchema.parse(res.body).error.code).toBe('FORBIDDEN');
    }
  });

  it('does not create an account when the origin check fails', async () => {
    const email = uniqueEmail('csrf');
    await request(ctx.app)
      .post('/api/v1/auth/signup')
      .set('Origin', 'https://evil.example')
      .send({ email, password: PASSWORD });
    const { rows } = await admin.query('SELECT 1 FROM users WHERE email = $1', [email]);
    expect(rows).toHaveLength(0);
  });
});

describe('logging', () => {
  it('never writes passwords, tokens or hashes to logs', async () => {
    const { email, token } = await signup();
    await post('/login', { email, password: PASSWORD });
    await post('/login', { email, password: 'wrong password here' });
    await me(token);
    const logs = ctx.logLines.join('\n');
    expect(logs.length).toBeGreaterThan(0);
    for (const secret of [PASSWORD, 'wrong password here', token, '$argon2id$']) {
      expect(logs).not.toContain(secret);
    }
  });
});
