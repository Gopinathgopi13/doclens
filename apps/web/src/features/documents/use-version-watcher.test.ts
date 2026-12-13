import { describe, expect, it } from 'vitest';
import { dependentsChanged } from './use-version-watcher';

describe('dependentsChanged', () => {
  it('detects a document whose active version changed', () => {
    expect(dependentsChanged(new Map([['d', 'v1']]), new Map([['d', 'v2']]))).toBe(true);
  });
  it('ignores first publication, unchanged versions and newly seen documents', () => {
    expect(dependentsChanged(new Map([['d', null]]), new Map([['d', 'v1']]))).toBe(false);
    expect(dependentsChanged(new Map([['d', 'v1']]), new Map([['d', 'v1']]))).toBe(false);
    expect(dependentsChanged(new Map(), new Map([['e', 'v1']]))).toBe(false);
  });
});

describe('dependentsChanged on a complete list', () => {
  it('detects a document deleted elsewhere, but not from a partial page', () => {
    const before = new Map([
      ['d', 'v1'],
      ['e', 'v1'],
    ]);
    const after = new Map([['e', 'v1']]);
    expect(dependentsChanged(before, after, true)).toBe(true);
    expect(dependentsChanged(before, after, false)).toBe(false);
  });
});
