import { describe, expect, it } from 'vitest';
import { contentDisposition } from './documents.routes.js';

describe('contentDisposition', () => {
  it('percent-encodes characters that are not RFC 5987 attr-chars', () => {
    expect(contentDisposition("Bob's policy (2)*.pdf")).toBe(
      `inline; filename="Bob's policy (2)*.pdf"; filename*=UTF-8''Bob%27s%20policy%20%282%29%2A.pdf`,
    );
  });

  it('keeps an ASCII fallback for non-ASCII names', () => {
    expect(contentDisposition('Prämie.pdf')).toBe(
      `inline; filename="Pr_mie.pdf"; filename*=UTF-8''Pr%C3%A4mie.pdf`,
    );
  });
});
