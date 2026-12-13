import {
  listDocumentsQuerySchema,
  previewQuerySchema,
  uploadFieldsSchema,
  type DocumentResponse,
} from '@doclens/contracts';
import { Router, type Request, type RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { createSemaphore } from '../../lib/semaphore.js';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { authenticatedUser, requireAuth } from '../auth/auth.middleware.js';
import type { AuthService } from '../auth/auth.service.js';
import type { SessionCookieConfig } from '../auth/session-cookie.js';
import type { DocumentsService } from './documents.service.js';
import { parsePdfUpload } from './upload.js';

export interface DocumentsRouterOptions {
  service: DocumentsService;
  auth: AuthService;
  cookie: SessionCookieConfig;
  maxUploadBytes: number;
  uploadIdleTimeoutMs: number;
  uploadDeadlineMs: number;
  uploadConcurrency: number;
  uploadsPerUserPerWindow: number;
  /** False when no embedding provider is configured; see AppConfig.ingestionAvailable. */
  ingestionAvailable: boolean;
}

const UPLOAD_WINDOW_MS = 15 * 60 * 1000;

/**
 * Admission control for uploads, applied after authentication and before the body is read:
 * a per-user rate limit, and a per-process cap on uploads being buffered and validated at
 * once (excess requests get 503 instead of queueing 25 MiB bodies in memory).
 */
function uploadGuards(concurrency: number, perUser: number): RequestHandler[] {
  const slots = createSemaphore(concurrency);
  const perUserLimit = rateLimit({
    windowMs: UPLOAD_WINDOW_MS,
    limit: perUser,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `user:${authenticatedUser(req).id}`,
    handler: (_req, res, next) => {
      res.set('Retry-After', String(UPLOAD_WINDOW_MS / 1000));
      next(new AppError(429, 'RATE_LIMITED', 'Too many uploads. Please try again later.'));
    },
  });
  const slot: RequestHandler = (_req, res, next) => {
    const release = slots.tryAcquire();
    if (!release) {
      res.set('Retry-After', '5');
      next(
        new AppError(
          503,
          'SERVICE_UNAVAILABLE',
          'Too many uploads in progress. Please try again shortly.',
        ),
      );
      return;
    }
    res.on('close', release);
    next();
  };
  return [perUserLimit, slot];
}

const idSchema = z.uuid();

/** Malformed ids are indistinguishable from foreign or missing ones: 404. */
function documentId(req: Request): string {
  const parsed = idSchema.safeParse(req.params.id);
  if (!parsed.success) throw new AppError(404, 'NOT_FOUND', 'Document not found.');
  return parsed.data;
}

/** RFC 6266 inline disposition with an ASCII fallback and a UTF-8 filename*. */
export function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  // encodeURIComponent leaves ' ( ) * unescaped; they are not RFC 5987 attr-chars.
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `inline; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export function documentsRouter({
  service,
  auth,
  cookie,
  maxUploadBytes,
  uploadIdleTimeoutMs,
  uploadDeadlineMs,
  uploadConcurrency,
  uploadsPerUserPerWindow,
  ingestionAvailable,
}: DocumentsRouterOptions): Router {
  const router = Router();
  const uploadLimits = {
    maxBytes: maxUploadBytes,
    idleTimeoutMs: uploadIdleTimeoutMs,
    deadlineMs: uploadDeadlineMs,
  };
  // Refuses work the worker cannot do, before quotas are spent or any body is read.
  const requireIngestion: RequestHandler = (_req, _res, next) => {
    if (ingestionAvailable) {
      next();
      return;
    }
    next(
      new AppError(
        503,
        'PROVIDER_UNAVAILABLE',
        'Document processing is not configured on this server (no AI provider key is set), so new PDFs cannot be processed. Existing documents can still be opened and deleted.',
      ),
    );
  };
  const guards = [requireIngestion, ...uploadGuards(uploadConcurrency, uploadsPerUserPerWindow)];
  // Authentication happens before any route reads (potentially large) request bodies.
  router.use(requireAuth(auth, cookie));

  router.get('/', async (req, res) => {
    const query = listDocumentsQuerySchema.parse(req.query);
    res.json(await service.list(authenticatedUser(req).id, query.limit, query.cursor));
  });

  router.post('/', ...guards, async (req, res) => {
    const upload = await parsePdfUpload(req, res, uploadLimits);
    const fields = uploadFieldsSchema.parse(upload.fields);
    const document = await service.create(authenticatedUser(req).id, upload, fields.title);
    res.status(202).json({ document } satisfies DocumentResponse);
  });

  router.get('/:id', async (req, res) => {
    const document = await service.get(authenticatedUser(req).id, documentId(req));
    res.json({ document } satisfies DocumentResponse);
  });

  router.get('/:id/preview', async (req, res) => {
    const { versionId } = previewQuerySchema.parse(req.query);
    const source = await service.preview(authenticatedUser(req).id, documentId(req), versionId);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Length': String(source.bytes.byteLength),
      'Content-Disposition': contentDisposition(source.filename),
      'X-Document-Version': source.versionId,
    });
    res.end(source.bytes);
  });

  router.post('/:id/versions', ...guards, async (req, res) => {
    const id = documentId(req);
    // Unknown or foreign documents are rejected before the upload body is read.
    await service.get(authenticatedUser(req).id, id);
    const upload = await parsePdfUpload(req, res, uploadLimits);
    uploadFieldsSchema.parse(upload.fields);
    const document = await service.replace(authenticatedUser(req).id, id, upload);
    res.status(202).json({ document } satisfies DocumentResponse);
  });

  router.post('/:id/retry', requireIngestion, async (req, res) => {
    const document = await service.retry(authenticatedUser(req).id, documentId(req));
    res.status(202).json({ document } satisfies DocumentResponse);
  });

  router.delete('/:id/pending', async (req, res) => {
    await service.discardPending(authenticatedUser(req).id, documentId(req));
    res.status(204).end();
  });

  router.delete('/:id', async (req, res) => {
    await service.remove(authenticatedUser(req).id, documentId(req));
    res.status(204).end();
  });

  return router;
}
