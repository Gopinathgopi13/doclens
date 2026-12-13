import type {
  Document,
  DocumentStatus,
  ExtractionWarning,
  IngestionErrorCode,
} from '@doclens/contracts';

export const STATUS_LABEL: Record<DocumentStatus, string> = {
  processing: 'Processing',
  ready: 'Ready',
  failed: 'Failed',
  replacing: 'Replacing',
  replace_failed: 'Replacement failed',
};

/** Plain-language reasons for ingestion failures, each with what to do next. */
export const ERROR_TEXT: Record<IngestionErrorCode, string> = {
  INVALID_PDF: 'This file isn’t a readable PDF. Export it again as PDF and upload the new file.',
  ENCRYPTED_PDF: 'This PDF is password-protected. Remove the protection and upload it again.',
  TOO_MANY_PAGES: 'This PDF has more pages than DocLens accepts. Split it and upload the parts.',
  UNSUPPORTED_PDF: 'No selectable text was found. Scanned or image-only PDFs aren’t supported yet.',
  PROCESSING_TIMEOUT: 'Processing took too long. Try again, or split the PDF into smaller files.',
  PROVIDER_UNAVAILABLE: 'The indexing service was unavailable. Try again in a few minutes.',
  PROCESSING_FAILED: 'Processing failed. Try again; if it keeps failing, re-export the PDF.',
};

export const WARNING_TEXT: Record<ExtractionWarning['code'], string> = {
  NO_TEXT_PAGE: 'looks scanned, so its content can’t be searched',
  LOW_TEXT_PAGE: 'has very little text and may be partly scanned',
  MULTI_COLUMN_LAYOUT: 'has columns; reading order was reconstructed',
  TABLE_RECONSTRUCTED: 'has a table rebuilt from text positions; check values against the original',
  UNREADABLE_PAGE: 'couldn’t be read, so its content can’t be searched',
};

export function warningSentence(warning: ExtractionWarning): string {
  return warning.page
    ? `Page ${String(warning.page)} ${WARNING_TEXT[warning.code]}.`
    : `${WARNING_TEXT[warning.code]}.`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${String(Math.max(1, Math.round(bytes / 1024)))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const formatDate = (iso: string) => dateFormat.format(new Date(iso));

/** Documents still changing: keep polling while any of these exist. */
export const isInFlight = (doc: Document) =>
  doc.pendingVersion !== null && doc.pendingVersion.status !== 'failed';

export const visibleVersion = (doc: Document) => doc.activeVersion ?? doc.pendingVersion;

/** Initial processing (no active version yet) vs replacement processing (one keeps serving). */
export type Phase =
  | { kind: 'initial-processing' }
  | { kind: 'initial-failed'; reason: string }
  | { kind: 'ready' }
  | { kind: 'replacing'; activeNo: number; pendingNo: number }
  | { kind: 'replace-failed'; activeNo: number; pendingNo: number; reason: string };

export function documentPhase(doc: Document): Phase {
  const active = doc.activeVersion;
  const pending = doc.pendingVersion;
  const reason = (code: IngestionErrorCode | null) =>
    code ? ERROR_TEXT[code] : ERROR_TEXT.PROCESSING_FAILED;
  if (!active) {
    return pending?.status === 'failed'
      ? { kind: 'initial-failed', reason: reason(pending.errorCode) }
      : { kind: 'initial-processing' };
  }
  if (!pending) return { kind: 'ready' };
  return pending.status === 'failed'
    ? {
        kind: 'replace-failed',
        activeNo: active.versionNo,
        pendingNo: pending.versionNo,
        reason: reason(pending.errorCode),
      }
    : { kind: 'replacing', activeNo: active.versionNo, pendingNo: pending.versionNo };
}

/** Only documents with an active (fully processed) version can be asked about. */
export const isAnswerable = (doc: Document) => doc.activeVersion !== null;

/**
 * Adaptive polling while any version is queued or processing: every 2 s for the first minute
 * of a version's life, then every 6 s. Returns false (no polling) once nothing is in flight.
 * TanStack Query also stops polling when the tab is hidden or the component unmounts.
 */
export function pollInterval(documents: readonly Document[], now = Date.now()): number | false {
  const inFlight = documents.filter(isInFlight);
  if (inFlight.length === 0) return false;
  const youngest = Math.max(
    ...inFlight.map((d) => Date.parse(d.pendingVersion?.createdAt ?? d.updatedAt)),
  );
  return now - youngest < 60_000 ? 2_000 : 6_000;
}
