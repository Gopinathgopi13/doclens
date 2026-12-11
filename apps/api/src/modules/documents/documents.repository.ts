import {
  extractionWarningSchema,
  ingestionErrorCodeSchema,
  type Document,
  type DocumentStatus,
  type DocumentVersion,
} from '@doclens/contracts';
import { z } from 'zod';
import type { OwnerTransaction } from '../../db/owner-context.js';

/*
 * Owner-scoped persistence for documents. Every function takes a transaction opened by
 * withOwner, so RLS confines it to the authenticated owner; ids from requests are only ever
 * looked up inside that scope (a foreign id is simply "not found").
 */

/** Metadata columns only. original_bytes is deliberately absent from every read but preview. */
const versionSelect = {
  id: true,
  versionNo: true,
  filename: true,
  byteSize: true,
  pageCount: true,
  status: true,
  errorCode: true,
  warnings: true,
  createdAt: true,
} as const;

const documentSelect = {
  id: true,
  title: true,
  createdAt: true,
  updatedAt: true,
  activeVersion: { select: versionSelect },
  pendingVersion: { select: versionSelect },
} as const;

type VersionRow = {
  id: string;
  versionNo: number;
  filename: string;
  byteSize: number;
  pageCount: number | null;
  status: DocumentVersion['status'];
  errorCode: string | null;
  warnings: unknown;
  createdAt: Date;
};

type DocumentRow = {
  id: string;
  title: string;
  createdAt: Date;
  updatedAt: Date;
  activeVersion: VersionRow | null;
  pendingVersion: VersionRow | null;
};

const warningsSchema = z.array(extractionWarningSchema).catch([]);

function toVersion(row: VersionRow): DocumentVersion {
  return {
    id: row.id,
    versionNo: row.versionNo,
    filename: row.filename,
    byteSize: row.byteSize,
    pageCount: row.pageCount,
    status: row.status,
    errorCode:
      row.errorCode === null
        ? null
        : ingestionErrorCodeSchema.catch('PROCESSING_FAILED').parse(row.errorCode),
    warnings: warningsSchema.parse(row.warnings),
    createdAt: row.createdAt.toISOString(),
  };
}

function statusOf(row: DocumentRow): DocumentStatus {
  const pending = row.pendingVersion;
  if (!pending) return 'ready';
  const failed = pending.status === 'failed';
  if (row.activeVersion) return failed ? 'replace_failed' : 'replacing';
  return failed ? 'failed' : 'processing';
}

export function toDocument(row: DocumentRow): Document {
  return {
    id: row.id,
    title: row.title,
    status: statusOf(row),
    activeVersion: row.activeVersion ? toVersion(row.activeVersion) : null,
    pendingVersion: row.pendingVersion ? toVersion(row.pendingVersion) : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function findDocument(tx: OwnerTransaction, id: string): Promise<Document | null> {
  const row = await tx.document.findUnique({ where: { id }, select: documentSelect });
  return row ? toDocument(row) : null;
}

export interface DocumentCursor {
  /** created_at at full (microsecond) precision, UTC ISO-8601 — never via a JS Date. */
  createdAt: string;
  id: string;
}

/**
 * Newest first; keyset pagination on (created_at, id). The keyset query runs in SQL so the
 * cursor keeps PostgreSQL's microsecond precision (a JS Date would truncate to milliseconds
 * and silently skip rows created within the same millisecond).
 */
export async function listDocuments(
  tx: OwnerTransaction,
  limit: number,
  cursor: DocumentCursor | null,
): Promise<{ documents: Document[]; next: DocumentCursor | null }> {
  const keys = cursor
    ? await tx.$queryRaw<{ id: string; created_at: string }[]>`
        SELECT id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
        FROM documents
        WHERE (created_at, id) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)
        ORDER BY created_at DESC, id DESC
        LIMIT ${limit + 1}`
    : await tx.$queryRaw<{ id: string; created_at: string }[]>`
        SELECT id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
        FROM documents
        ORDER BY created_at DESC, id DESC
        LIMIT ${limit + 1}`;
  const pageKeys = keys.slice(0, limit);
  const rows = await tx.document.findMany({
    where: { id: { in: pageKeys.map((k) => k.id) } },
    select: documentSelect,
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  const documents = pageKeys.flatMap((key) => {
    const row = byId.get(key.id);
    return row ? [toDocument(row)] : [];
  });
  const last = pageKeys.at(-1);
  return {
    documents,
    next: keys.length > limit && last ? { createdAt: last.created_at, id: last.id } : null,
  };
}

export interface StorageUsage {
  documentCount: number;
  storedBytes: number;
}

/** Counts every stored PDF, including pending and failed versions. */
export async function storageUsage(tx: OwnerTransaction): Promise<StorageUsage> {
  const rows = await tx.$queryRaw<{ document_count: number; stored_bytes: bigint }[]>`
    SELECT (SELECT count(*) FROM documents)::int AS document_count,
           (SELECT coalesce(sum(byte_size), 0) FROM document_versions WHERE original_bytes IS NOT NULL)::bigint AS stored_bytes`;
  const row = rows[0];
  return { documentCount: row?.document_count ?? 0, storedBytes: Number(row?.stored_bytes ?? 0n) };
}

export interface NewVersion {
  ownerId: string;
  documentId: string;
  filename: string;
  sha256: Buffer;
  bytes: Buffer;
}

/** Inserts a queued version, its ingestion job, and points the document's pending pointer at it. */
export async function insertPendingVersion(
  tx: OwnerTransaction,
  input: NewVersion,
): Promise<string> {
  const [{ next } = { next: 1 }] = await tx.$queryRaw<{ next: number }[]>`
    SELECT coalesce(max(version_no), 0)::int + 1 AS next FROM document_versions WHERE document_id = ${input.documentId}::uuid`;
  const version = await tx.documentVersion.create({
    data: {
      ownerId: input.ownerId,
      documentId: input.documentId,
      versionNo: next,
      filename: input.filename,
      sha256: new Uint8Array(input.sha256),
      mime: 'application/pdf',
      byteSize: input.bytes.byteLength,
      originalBytes: new Uint8Array(input.bytes),
    },
    select: { id: true },
  });
  await tx.ingestionJob.create({
    data: { ownerId: input.ownerId, documentId: input.documentId, versionId: version.id },
    select: { id: true },
  });
  await tx.document.update({
    where: { id: input.documentId },
    data: { pendingVersionId: version.id },
    select: { id: true },
  });
  return version.id;
}

export async function createDocumentRow(
  tx: OwnerTransaction,
  ownerId: string,
  title: string,
): Promise<string> {
  const row = await tx.document.create({ data: { ownerId, title }, select: { id: true } });
  return row.id;
}

export async function versionStatus(
  tx: OwnerTransaction,
  versionId: string,
): Promise<DocumentVersion['status'] | null> {
  const row = await tx.documentVersion.findUnique({
    where: { id: versionId },
    select: { status: true },
  });
  return row?.status ?? null;
}

/** Re-queues a failed pending version's job from scratch. */
export async function requeueVersion(tx: OwnerTransaction, versionId: string): Promise<void> {
  await tx.$executeRaw`
    UPDATE document_versions SET status = 'queued', error_code = NULL WHERE id = ${versionId}::uuid`;
  await tx.$executeRaw`
    UPDATE ingestion_jobs
    SET status = 'queued', attempts = 0, run_after = now(), error_code = NULL,
        lease_token = NULL, lease_until = NULL, updated_at = now()
    WHERE version_id = ${versionId}::uuid`;
}

export async function deleteVersion(
  tx: OwnerTransaction,
  documentId: string,
  versionId: string,
): Promise<void> {
  await tx.$executeRaw`UPDATE documents SET pending_version_id = NULL, updated_at = now() WHERE id = ${documentId}::uuid`;
  // Cascades the version's job and any chunks.
  await tx.$executeRaw`DELETE FROM document_versions WHERE id = ${versionId}::uuid`;
}

export async function deleteDocumentRow(tx: OwnerTransaction, documentId: string): Promise<void> {
  // Cascades every version (bytes), chunk (text, embeddings) and job of the document.
  await tx.$executeRaw`DELETE FROM documents WHERE id = ${documentId}::uuid`;
}

export interface PreviewSource {
  versionId: string;
  filename: string;
  bytes: Buffer;
}

export async function activeVersionBytes(
  tx: OwnerTransaction,
  documentId: string,
): Promise<PreviewSource | null> {
  const rows = await tx.$queryRaw<
    { id: string; filename: string; original_bytes: Uint8Array | null }[]
  >`
    SELECT v.id, v.filename, v.original_bytes
    FROM documents d JOIN document_versions v ON v.id = d.active_version_id
    WHERE d.id = ${documentId}::uuid`;
  const row = rows[0];
  if (!row?.original_bytes) return null;
  return { versionId: row.id, filename: row.filename, bytes: Buffer.from(row.original_bytes) };
}
