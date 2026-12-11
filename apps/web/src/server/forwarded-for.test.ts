import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { appendForwardedFor, installForwardedForAppender } from './forwarded-for';

describe('appendForwardedFor', () => {
  it('appends the peer address after any client-supplied entries', () => {
    expect(appendForwardedFor('1.2.3.4', '203.0.113.9')).toBe('1.2.3.4, 203.0.113.9');
    expect(appendForwardedFor(undefined, '203.0.113.9')).toBe('203.0.113.9');
    expect(appendForwardedFor(['1.1.1.1', '2.2.2.2'], '203.0.113.9')).toBe(
      '1.1.1.1, 2.2.2.2, 203.0.113.9',
    );
  });

  it('records IPv4-mapped IPv6 peers as IPv4 and keeps real IPv6', () => {
    expect(appendForwardedFor(undefined, '::ffff:172.18.0.4')).toBe('172.18.0.4');
    expect(appendForwardedFor(undefined, '2001:db8::1')).toBe('2001:db8::1');
  });
});

describe('installForwardedForAppender', () => {
  it('makes the real peer the rightmost entry even when the client spoofs the header', async () => {
    installForwardedForAppender();
    const server = http.createServer((req, res) => {
      res.end(req.headers['x-forwarded-for']);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${String(port)}/`, {
        headers: { 'x-forwarded-for': '6.6.6.6' },
      });
      expect(await res.text()).toBe('6.6.6.6, 127.0.0.1');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
