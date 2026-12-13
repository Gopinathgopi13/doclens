import { describe, expect, it } from 'vitest';
import { safeNext } from './safe-redirect';

describe('safeNext', () => {
  it.each([
    ['/documents', '/documents'],
    ['/conversations/abc?x=1', '/conversations/abc?x=1'],
    [null, '/overview'],
    ['', '/overview'],
    ['https://evil.example/', '/overview'],
    ['//evil.example', '/overview'],
    ['/\\evil.example', '/overview'],
    ['javascript:alert(1)', '/overview'],
    ['/login', '/overview'],
    ['/.//evil.example', '/overview'],
    ['/..//evil.example', '/overview'],
    ['/%2e//evil.example', '/overview'],
    ['/a/..//evil.example', '/overview'],
    ['/documents\\x', '/overview'],
    ['/%2F%2Fevil.example', '/%2F%2Fevil.example'],
  ])('%j → %j', (input, expected) => {
    expect(safeNext(input)).toBe(expected);
  });
});
