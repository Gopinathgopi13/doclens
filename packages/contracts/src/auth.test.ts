import { describe, expect, it } from 'vitest';
import { loginRequestSchema, signupRequestSchema } from './auth.js';

describe('signupRequestSchema', () => {
  it('normalizes email by trimming and lower-casing', () => {
    const parsed = signupRequestSchema.parse({
      email: '  Alice.Smith+tag@Example.COM ',
      password: 'correct horse battery',
    });
    expect(parsed.email).toBe('alice.smith+tag@example.com');
  });

  it.each([
    ['not-an-email', 'correct horse battery'],
    ['a@b.co', 'short'],
    ['a@b.co', 'x'.repeat(129)],
    [`${'a'.repeat(250)}@b.co`, 'correct horse battery'],
  ])('rejects email %s / password of length %#', (email, password) => {
    expect(signupRequestSchema.safeParse({ email, password }).success).toBe(false);
  });

  it('rejects unknown fields', () => {
    const result = signupRequestSchema.safeParse({
      email: 'a@b.co',
      password: 'correct horse battery',
      isAdmin: true,
    });
    expect(result.success).toBe(false);
  });
});

describe('loginRequestSchema', () => {
  it('accepts short legacy passwords but enforces the maximum', () => {
    expect(loginRequestSchema.safeParse({ email: 'a@b.co', password: 'x' }).success).toBe(true);
    expect(
      loginRequestSchema.safeParse({ email: 'a@b.co', password: 'x'.repeat(129) }).success,
    ).toBe(false);
  });
});
