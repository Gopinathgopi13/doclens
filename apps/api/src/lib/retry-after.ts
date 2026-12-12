/** RFC 9110 IMF-fixdate, e.g. "Sun, 06 Nov 1994 08:49:37 GMT". */
const IMF_FIXDATE = /^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/**
 * Parses a Retry-After header (delay-seconds or HTTP-date) into a bounded delay in ms.
 * Absent, empty or invalid values return undefined ("no hint"), so callers fall back to their
 * jittered exponential backoff. (Number(null) and Number('') are 0, which would otherwise
 * silently mean "retry immediately".) Dates in the past mean "now" (0).
 */
export function parseRetryAfterMs(
  value: string | null,
  capMs: number,
  now = Date.now(),
): number | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Math.min(Number(trimmed) * 1000, capMs);
  if (!IMF_FIXDATE.test(trimmed)) return undefined;
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return undefined;
  return Math.min(Math.max(0, at - now), capMs);
}
