import type { IngestionErrorCode } from '@doclens/contracts';

export type PdfErrorCode = Extract<
  IngestionErrorCode,
  | 'INVALID_PDF'
  | 'ENCRYPTED_PDF'
  | 'TOO_MANY_PAGES'
  | 'UNSUPPORTED_PDF'
  | 'PROCESSING_TIMEOUT'
  | 'PROCESSING_FAILED'
>;

/** A problem with the document itself. Retrying the same bytes cannot succeed. */
export class PdfError extends Error {
  constructor(
    readonly code: PdfErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PdfError';
  }
}

/**
 * The parsing thread failed for reasons that may not be the document's fault (could not start,
 * ran out of memory, or exceeded the time limit on a busy host). Retried with backoff; the
 * code is recorded if attempts run out.
 */
export class PdfTaskError extends Error {
  constructor(
    readonly code: 'PROCESSING_TIMEOUT' | 'PROCESSING_FAILED',
    message: string,
  ) {
    super(message);
    this.name = 'PdfTaskError';
  }
}
