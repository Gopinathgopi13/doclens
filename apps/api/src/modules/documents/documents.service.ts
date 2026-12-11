import { createHash } from 'node:crypto';
import type { Document, ListDocumentsResponse } from '@doclens/contracts';
import { withOwner } from '../../db/owner-context.js';
import type { PrismaClient } from '../../db/prisma.js';
import { AppError } from '../../lib/errors.js';
import { PdfError, PdfTaskError } from '../ingestion/pdf/errors.js';
import {
  activeVersionBytes,
  createDocumentRow,
  deleteDocumentRow,
  deleteVersion,
  findDocument,
  insertPendingVersion,
  listDocuments,
  requeueVersion,
  storageUsage,
  versionStatus,
  type DocumentCursor,
  type PreviewSource,
} from './documents.repository.js';
import { deleteDependentConversations, lockDocument, lockOwnerLifecycle } from './lifecycle.js';
import { deriveTitle, sanitizeFilename, type ParsedUpload } from './upload.js';

export interface DocumentLimits {
  maxBytes: number;
  maxPages: number;
  maxDocuments: number;
  maxStoredBytes: number;
}

/** Upload-time PDF validation (runs PDF.js in an isolated thread in production). */
export type InspectPdf = (bytes: Uint8Array) => Promise<{ pageCount: number }>;

export interface DocumentsServiceOptions {
  prisma: PrismaClient;
  limits: DocumentLimits;
  inspectPdf: InspectPdf;
}

const notFound = () => new AppError(404, 'NOT_FOUND', 'Document not found.');
const pendingConflict = () =>
  new AppError(
    409,
    'VERSION_CONFLICT',
    'A new version is already pending. Wait for it, retry it or discard it first.',
  );

/** Opaque keyset cursor: base64url of "<microsecond UTC timestamp>|<uuid>". */
export function encodeCursor(cursor: DocumentCursor): string {
  return Buffer.from(`${cursor.createdAt}|${cursor.id}`).toString('base64url');
}

const CURSOR_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const CURSOR_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function decodeCursor(value: string): DocumentCursor {
  const [createdAt = '', id = ''] = Buffer.from(value, 'base64url').toString('utf8').split('|');
  if (!CURSOR_TIMESTAMP.test(createdAt) || !CURSOR_ID.test(id)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid cursor.');
  }
  return { createdAt, id };
}

export function createDocumentsService({ prisma, limits, inspectPdf }: DocumentsServiceOptions) {
  /** Validates the bytes as a PDF before any database work; never trusts name or MIME type. */
  async function validate(upload: ParsedUpload) {
    if (upload.bytes.byteLength === 0) throw new AppError(422, 'INVALID_PDF', 'The file is empty.');
    try {
      await inspectPdf(upload.bytes);
    } catch (error) {
      if (
        error instanceof PdfError &&
        (error.code === 'ENCRYPTED_PDF' ||
          error.code === 'TOO_MANY_PAGES' ||
          error.code === 'INVALID_PDF')
      ) {
        throw new AppError(422, error.code, error.message);
      }
      if (error instanceof PdfError && error.code === 'PROCESSING_FAILED') {
        throw new AppError(422, 'INVALID_PDF', error.message);
      }
      if (error instanceof PdfTaskError) {
        // Thread failure or timeout: possibly host load rather than the file.
        throw new AppError(
          503,
          'SERVICE_UNAVAILABLE',
          'The PDF could not be validated right now. Please try again.',
        );
      }
      throw new AppError(422, 'INVALID_PDF', 'The PDF could not be validated.');
    }
    return {
      filename: sanitizeFilename(upload.filename),
      sha256: createHash('sha256').update(upload.bytes).digest(),
    };
  }

  /** Quota check under the owner lifecycle lock, so concurrent uploads cannot overshoot. */
  async function assertQuota(
    tx: Parameters<Parameters<typeof withOwner>[2]>[0],
    addBytes: number,
    addDocuments: number,
  ) {
    const usage = await storageUsage(tx);
    if (usage.documentCount + addDocuments > limits.maxDocuments) {
      throw new AppError(
        409,
        'QUOTA_EXCEEDED',
        `You can store at most ${String(limits.maxDocuments)} documents.`,
      );
    }
    if (usage.storedBytes + addBytes > limits.maxStoredBytes) {
      throw new AppError(
        409,
        'QUOTA_EXCEEDED',
        'Your storage quota would be exceeded. Delete documents or discard failed versions first.',
      );
    }
  }

  const uploadTimeout = { timeoutMs: 30_000 };

  return {
    async list(
      ownerId: string,
      limit: number,
      cursor: string | undefined,
    ): Promise<ListDocumentsResponse> {
      const decoded = cursor ? decodeCursor(cursor) : null;
      return withOwner(prisma, ownerId, async (tx) => {
        const page = await listDocuments(tx, limit, decoded);
        const usage = await storageUsage(tx);
        return {
          documents: page.documents,
          nextCursor: page.next ? encodeCursor(page.next) : null,
          usage: {
            documentCount: usage.documentCount,
            documentLimit: limits.maxDocuments,
            storedBytes: usage.storedBytes,
            storedBytesLimit: limits.maxStoredBytes,
          },
        };
      });
    },

    async get(ownerId: string, documentId: string): Promise<Document> {
      const document = await withOwner(prisma, ownerId, (tx) => findDocument(tx, documentId));
      if (!document) throw notFound();
      return document;
    },

    async create(
      ownerId: string,
      upload: ParsedUpload,
      title: string | undefined,
    ): Promise<Document> {
      // Cheap pre-check before the expensive PDF inspection; re-checked under the lock below.
      await withOwner(prisma, ownerId, (tx) => assertQuota(tx, upload.bytes.byteLength, 1));
      const { filename, sha256 } = await validate(upload);
      return withOwner(
        prisma,
        ownerId,
        async (tx) => {
          await lockOwnerLifecycle(tx, ownerId);
          await assertQuota(tx, upload.bytes.byteLength, 1);
          const documentId = await createDocumentRow(tx, ownerId, deriveTitle(title, filename));
          await insertPendingVersion(tx, {
            ownerId,
            documentId,
            filename,
            sha256,
            bytes: upload.bytes,
          });
          const document = await findDocument(tx, documentId);
          if (!document) throw new Error('created document not visible');
          return document;
        },
        uploadTimeout,
      );
    },

    async replace(ownerId: string, documentId: string, upload: ParsedUpload): Promise<Document> {
      // Cheap pre-checks before the expensive PDF inspection; re-checked under the locks below.
      await withOwner(prisma, ownerId, async (tx) => {
        const current = await findDocument(tx, documentId);
        if (!current) throw notFound();
        if (current.pendingVersion) throw pendingConflict();
        await assertQuota(tx, upload.bytes.byteLength, 0);
      });
      const { filename, sha256 } = await validate(upload);
      return withOwner(
        prisma,
        ownerId,
        async (tx) => {
          await lockOwnerLifecycle(tx, ownerId);
          const document = await lockDocument(tx, documentId);
          if (!document) throw notFound();
          if (document.pendingVersionId !== null) throw pendingConflict();
          await assertQuota(tx, upload.bytes.byteLength, 0);
          await insertPendingVersion(tx, {
            ownerId,
            documentId,
            filename,
            sha256,
            bytes: upload.bytes,
          });
          const updated = await findDocument(tx, documentId);
          if (!updated) throw notFound();
          return updated;
        },
        uploadTimeout,
      );
    },

    async retry(ownerId: string, documentId: string): Promise<Document> {
      return withOwner(prisma, ownerId, async (tx) => {
        await lockOwnerLifecycle(tx, ownerId);
        const document = await lockDocument(tx, documentId);
        if (!document) throw notFound();
        const pending = document.pendingVersionId;
        if (pending === null || (await versionStatus(tx, pending)) !== 'failed') {
          throw new AppError(
            409,
            'VERSION_CONFLICT',
            'Only a failed pending version can be retried.',
          );
        }
        await requeueVersion(tx, pending);
        const updated = await findDocument(tx, documentId);
        if (!updated) throw notFound();
        return updated;
      });
    },

    /** Discards the pending version. A document that never became ready is removed entirely. */
    async discardPending(ownerId: string, documentId: string): Promise<void> {
      await withOwner(prisma, ownerId, async (tx) => {
        await lockOwnerLifecycle(tx, ownerId);
        const document = await lockDocument(tx, documentId);
        if (!document) throw notFound();
        if (document.pendingVersionId === null) {
          throw new AppError(409, 'VERSION_CONFLICT', 'There is no pending version to discard.');
        }
        if (document.activeVersionId === null) {
          await deleteDependentConversations(tx, documentId);
          await deleteDocumentRow(tx, documentId);
        } else {
          await deleteVersion(tx, documentId, document.pendingVersionId);
        }
      });
    },

    /**
     * Hard delete from application storage: document, all versions (PDF bytes), chunks (text
     * and embeddings), jobs, and every dependent conversation. Holding the document row lock
     * means an in-flight worker either publishes before this runs (and is then deleted with
     * everything else) or finds the document gone and writes nothing.
     */
    async remove(ownerId: string, documentId: string): Promise<void> {
      await withOwner(prisma, ownerId, async (tx) => {
        await lockOwnerLifecycle(tx, ownerId);
        const document = await lockDocument(tx, documentId);
        if (!document) throw notFound();
        await deleteDependentConversations(tx, documentId);
        await deleteDocumentRow(tx, documentId);
      });
    },

    async preview(
      ownerId: string,
      documentId: string,
      expectedVersionId: string | undefined,
    ): Promise<PreviewSource> {
      const source = await withOwner(prisma, ownerId, async (tx) => {
        const exists = await findDocument(tx, documentId);
        if (!exists) throw notFound();
        return activeVersionBytes(tx, documentId);
      });
      if (!source)
        throw new AppError(409, 'VERSION_CONFLICT', 'This document has no ready version yet.');
      if (expectedVersionId !== undefined && expectedVersionId !== source.versionId) {
        throw new AppError(409, 'VERSION_CONFLICT', 'This version is no longer active.');
      }
      return source;
    },
  };
}

export type DocumentsService = ReturnType<typeof createDocumentsService>;
