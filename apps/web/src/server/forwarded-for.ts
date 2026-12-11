import diagnosticsChannel from 'node:diagnostics_channel';
import type { IncomingMessage } from 'node:http';

/**
 * Client-IP integrity for the web edge.
 *
 * Next.js only fills X-Forwarded-For when the header is absent (`??=`), so a browser can
 * send any value and Next keeps it. Like a standard reverse proxy, this appends the real TCP
 * peer address instead. The API trusts exactly the number of hops it is configured for
 * (TRUST_PROXY_HOPS) and therefore reads this appended entry, never client-supplied ones.
 */
export function appendForwardedFor(
  existing: string | string[] | undefined,
  peerAddress: string | undefined,
): string | undefined {
  if (!peerAddress) return Array.isArray(existing) ? existing.join(', ') : existing;
  // Dual-stack sockets report IPv4 clients as ::ffff:a.b.c.d; record the IPv4 form.
  const peer =
    peerAddress.startsWith('::ffff:') && peerAddress.includes('.')
      ? peerAddress.slice(7)
      : peerAddress;
  const prior = (Array.isArray(existing) ? existing.join(', ') : (existing ?? '')).trim();
  return prior ? `${prior}, ${peer}` : peer;
}

let installed = false;

/**
 * Rewrites X-Forwarded-For on every incoming HTTP request before any listener (Next.js) sees
 * it. Uses Node's public `http.server.request.start` diagnostics channel, which is published
 * synchronously just before the server emits 'request'; no monkey-patching involved.
 */
export function installForwardedForAppender(): void {
  if (installed) return;
  installed = true;
  diagnosticsChannel.subscribe('http.server.request.start', (message) => {
    const { request } = message as { request: IncomingMessage };
    const value = appendForwardedFor(
      request.headers['x-forwarded-for'],
      request.socket.remoteAddress,
    );
    if (value !== undefined) request.headers['x-forwarded-for'] = value;
  });
}
