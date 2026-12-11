import { describe, expect, it } from 'vitest';
import { scramSha256Verifier } from './provision-roles.js';

describe('scramSha256Verifier', () => {
  it('matches an independently computed verifier', () => {
    // Inputs from RFC 7677 §3 (password "pencil", its salt, 4096 iterations). The expected
    // verifier was computed independently with Python hashlib/hmac.
    const verifier = scramSha256Verifier(
      'pencil',
      Buffer.from('W22ZaJ0SNY7soEsUEjb6gQ==', 'base64'),
    );
    expect(verifier).toBe(
      'SCRAM-SHA-256$4096:W22ZaJ0SNY7soEsUEjb6gQ==$WG5d8oPm3OtcPnkdi4Uo7BkeZkBFzpcXkuLmtbsT4qY=:wfPLwcE6nTWhTAmQ7tl2KeoiWGPlZqQxSrmfPwDl2dU=',
    );
  });

  it('never contains the plaintext password', () => {
    expect(scramSha256Verifier('super-secret-password-123')).not.toContain('super-secret');
  });
});
