import { NextResponse, type NextRequest } from 'next/server';

const WORKSPACE = /^\/(overview|documents|conversations)(\/|$)/;
const SESSION_COOKIES = ['__Host-doclens_session', 'doclens_session'];

/**
 * 1. Per-request nonce-based Content Security Policy for pages (docs/06). Next.js reads the
 *    nonce from the CSP request header and applies it to its own scripts; 'strict-dynamic' lets
 *    those scripts load the app's chunks, while injected markup cannot run script. Styles allow
 *    inline attributes (progress bars, next/font). The PDF.js worker is a same-origin file
 *    (worker-src 'self'); PDF bytes are fetched same-origin and never framed or embedded.
 * 2. A request for a workspace page without any session cookie is redirected to sign-in
 *    before rendering. This is a convenience only: the API authenticates every request, and an
 *    expired or forged cookie is handled by the client on the first 401.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (WORKSPACE.test(pathname) && !SESSION_COOKIES.some((name) => request.cookies.has(name))) {
    const login = new URL('/login', request.url);
    login.searchParams.set('next', `${pathname}${search}`);
    return NextResponse.redirect(login);
  }

  const nonce = btoa(crypto.randomUUID());
  const dev = process.env.NODE_ENV === 'development';
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('content-security-policy', csp);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('content-security-policy', csp);
  // Pages render user-specific state on the client only, but never let shared caches keep them.
  response.headers.set('cache-control', 'private, no-store');
  return response;
}

export const config = {
  matcher: [
    {
      source: '/((?!api/|_next/static|_next/image|favicon.ico|pdf.worker.min.mjs).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
