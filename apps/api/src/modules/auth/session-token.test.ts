import { describe, expect, it } from 'vitest';
import {
  generateSessionToken,
  hashSessionToken,
  isWellFormedSessionToken,
} from './session-token.js';

describe('session tokens', () => {
  it('are 256-bit base64url strings, unique per call', () => {
    const tokens = new Set(Array.from({ length: 100 }, generateSessionToken));
    expect(tokens.size).toBe(100);
    for (const token of tokens) expect(isWellFormedSessionToken(token)).toBe(true);
  });

  it('hash to a 32-byte digest that differs from the token', () => {
    const token = generateSessionToken();
    const hash = hashSessionToken(token);
    expect(hash).toHaveLength(32);
    expect(hash.toString('base64url')).not.toBe(token);
    expect(hashSessionToken(token).equals(hash)).toBe(true);
  });

  it.each(['', 'short', `${'a'.repeat(43)}=`, 'a'.repeat(44), 'a'.repeat(42) + '!'])(
    'rejects malformed token %#',
    (token) => {
      expect(isWellFormedSessionToken(token)).toBe(false);
    },
  );
});
