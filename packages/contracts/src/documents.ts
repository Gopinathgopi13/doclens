import { z } from 'zod';

/** Why a version could not be ingested. Stored on the version; safe to show to the owner. */
export const ingestionErrorCodeSchema = z.enum([
  'INVALID_PDF',
  'ENCRYPTED_PDF',
  'TOO_MANY_PAGES',
  /** No extractable text (e.g. scanned/image-only). OCR is out of scope. */
  'UNSUPPORTED_PDF',
  'PROCESSING_TIMEOUT',
  'PROVIDER_UNAVAILABLE',
  'PROCESSING_FAILED',
]);
export type IngestionErrorCode = z.infer<typeof ingestionErrorCodeSchema>;

/** Extraction caveats surfaced to the user instead of being hidden. */
export const extractionWarningCodeSchema = z.enum([
  /** Page has images but no text: likely scanned, its content is not indexed. */
  'NO_TEXT_PAGE',
  /** Page has very little text plus images: possibly partially scanned. */
  'LOW_TEXT_PAGE',
  /** Reading order was reconstructed from a multi-column layout. */
  'MULTI_COLUMN_LAYOUT',
  /** Table rows/headers were reconstructed heuristically from text positions. */
  'TABLE_RECONSTRUCTED',
  /** The page could not be parsed; its content is not indexed. */
  'UNREADABLE_PAGE',
]);
export type ExtractionWarningCode = z.infer<typeof extractionWarningCodeSchema>;

export const extractionWarningSchema = z.object({
  code: extractionWarningCodeSchema,
  /** 1-based page number, when the warning is page-specific. */
  page: z.number().int().positive().optional(),
  message: z.string(),
});
export type ExtractionWarning = z.infer<typeof extractionWarningSchema>;

export const versionStatusSchema = z.enum(['queued', 'processing', 'ready', 'failed']);

export const documentVersionSchema = z.object({
  id: z.uuid(),
  versionNo: z.number().int().positive(),
  filename: z.string(),
  byteSize: z.number().int().positive(),
  pageCount: z.number().int().positive().nullable(),
  status: versionStatusSchema,
  errorCode: ingestionErrorCodeSchema.nullable(),
  warnings: z.array(extractionWarningSchema),
  createdAt: z.iso.datetime(),
});
export type DocumentVersion = z.infer<typeof documentVersionSchema>;

/**
 * processing: first version not ready yet; failed: first version failed;
 * ready: active version, nothing pending; replacing: active version still served while a
 * replacement is processed; replace_failed: replacement failed, active version still served.
 */
export const documentStatusSchema = z.enum([
  'processing',
  'failed',
  'ready',
  'replacing',
  'replace_failed',
]);
export type DocumentStatus = z.infer<typeof documentStatusSchema>;

/** Metadata only: never PDF bytes, extracted text or embeddings. */
export const documentSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  status: documentStatusSchema,
  activeVersion: documentVersionSchema.nullable(),
  pendingVersion: documentVersionSchema.nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Document = z.infer<typeof documentSchema>;

export const documentResponseSchema = z.object({ document: documentSchema });
export type DocumentResponse = z.infer<typeof documentResponseSchema>;

export const DOCUMENT_PAGE_SIZE_MAX = 50;

export const listDocumentsQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(DOCUMENT_PAGE_SIZE_MAX).default(20),
  /** Opaque cursor from a previous page's nextCursor. */
  cursor: z.string().max(200).optional(),
});
export type ListDocumentsQuery = z.infer<typeof listDocumentsQuerySchema>;

export const storageUsageSchema = z.object({
  documentCount: z.number().int().nonnegative(),
  documentLimit: z.number().int().positive(),
  storedBytes: z.number().int().nonnegative(),
  storedBytesLimit: z.number().int().positive(),
});

export const listDocumentsResponseSchema = z.object({
  documents: z.array(documentSchema),
  nextCursor: z.string().nullable(),
  usage: storageUsageSchema,
});
export type ListDocumentsResponse = z.infer<typeof listDocumentsResponseSchema>;

/** Optional multipart text field accompanying the `file` part of an upload. */
export const uploadFieldsSchema = z.strictObject({
  title: z.string().trim().min(1).max(255).optional(),
});

export const previewQuerySchema = z.strictObject({
  /** When given, must still be the active version; otherwise 409 (stale citation link). */
  versionId: z.uuid().optional(),
});
