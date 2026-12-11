/**
 * Exponential backoff with full jitter: a uniformly random delay in [0, min(cap, base·2^n)].
 * Spreads retries of many failing jobs/requests instead of synchronizing them.
 */
export function backoffDelayMs(
  attempt: number,
  baseMs: number,
  capMs: number,
  random = Math.random,
): number {
  const ceiling = Math.min(capMs, baseMs * 2 ** Math.max(0, attempt - 1));
  return Math.floor(random() * ceiling);
}
