import { describe, expect, it } from 'vitest';
import { normalizeQuestion } from './query.js';

describe('normalizeQuestion', () => {
  it('keeps special-token text, strips NUL and lone surrogates, collapses whitespace', () => {
    expect(normalizeQuestion('  What is <|endoftext|>\u0000 here\ud800?\n ')).toBe(
      'What is <|endoftext|> here�?',
    );
  });

  it('rejects empty and over-long questions', () => {
    expect(() => normalizeQuestion(' \u0000 ')).toThrow(/Enter a question/);
    expect(() => normalizeQuestion('token '.repeat(700))).toThrow(/too long/);
  });
});
