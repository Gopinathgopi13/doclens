const DEFAULT_DESTINATION = '/overview';

/**
 * Only same-origin, path-only destinations are allowed after sign-in: "/documents" is fine,
 * "//evil.example", "/\\evil.example", "https://…" and "javascript:…" are not (open redirect).
 * The check runs on the *normalized* result too: URL parsing removes dot segments, so
 * "/.//evil.example" would otherwise become the protocol-relative "//evil.example".
 */
export function safeNext(value: string | null | undefined): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) {
    return DEFAULT_DESTINATION;
  }
  try {
    const url = new URL(value, 'http://doclens.invalid');
    const result = `${url.pathname}${url.search}`;
    if (url.origin !== 'http://doclens.invalid') return DEFAULT_DESTINATION;
    if (!result.startsWith('/') || result.startsWith('//') || result.includes('\\'))
      return DEFAULT_DESTINATION;
    if (url.pathname === '/login' || url.pathname === '/signup') return DEFAULT_DESTINATION;
    return result;
  } catch {
    return DEFAULT_DESTINATION;
  }
}
