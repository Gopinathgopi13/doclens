import type { ErrorCode, ErrorResponse } from '@doclens/contracts';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { z } from 'zod';
import { AppError } from '../lib/errors.js';

/** Errors raised by Express' body parsers carry a `type`; other http-errors only `status`. */
const httpErrorSchema = z.object({ status: z.number().int(), type: z.string().optional() });

const BODY_PARSER_ERRORS: Readonly<Record<string, readonly [number, string]>> = {
  'entity.parse.failed': [400, 'Malformed request body.'],
  'entity.too.large': [413, 'Request body is too large.'],
  'charset.unsupported': [415, 'Unsupported request body encoding.'],
  'encoding.unsupported': [415, 'Unsupported request body encoding.'],
};

const CODE_BY_STATUS: Readonly<Partial<Record<number, ErrorCode>>> = {
  401: 'UNAUTHENTICATED',
  404: 'NOT_FOUND',
  409: 'VERSION_CONFLICT',
  429: 'RATE_LIMITED',
};

export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof z.ZodError) {
    // Zod issue messages describe the rule that failed; they do not echo submitted values.
    const details = error.issues.map((issue) => ({
      path: issue.path.map(String).join('.'),
      message: issue.message,
    }));
    return new AppError(400, 'VALIDATION_ERROR', 'Request validation failed.', {
      cause: error,
      details,
    });
  }
  const httpError = httpErrorSchema.safeParse(error);
  if (httpError.success) {
    const { status, type } = httpError.data;
    const known = type === undefined ? undefined : BODY_PARSER_ERRORS[type];
    if (known) return new AppError(known[0], 'VALIDATION_ERROR', known[1], { cause: error });
    // Other client errors keep their status; the message is generic because third-party
    // error messages are not vetted as safe to expose.
    if (status >= 400 && status < 500) {
      const code = CODE_BY_STATUS[status] ?? 'VALIDATION_ERROR';
      return new AppError(status, code, 'The request could not be processed.', { cause: error });
    }
  }
  return new AppError(500, 'INTERNAL_ERROR', 'An unexpected error occurred.', { cause: error });
}

export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(new AppError(404, 'NOT_FOUND', 'Not found.'));
};

/**
 * Central error mapping. Every failure becomes the documented envelope; stack traces and
 * internal messages are logged server-side (correlated by request id) and never returned.
 */
export const errorHandler: ErrorRequestHandler = (error: unknown, req, res, next) => {
  if (res.headersSent) {
    // Too late to send an envelope; let Express abort the connection.
    next(error);
    return;
  }
  const appError = toAppError(error);
  if (appError.status >= 500) {
    req.log.error({ err: error }, 'request failed');
  }
  // genReqId in app.ts always assigns a string id.
  const requestId = typeof req.id === 'string' ? req.id : 'unknown';
  const body: ErrorResponse = {
    error: {
      code: appError.code,
      message: appError.message,
      requestId,
      ...(appError.details ? { details: appError.details } : {}),
    },
  };
  res.status(appError.status).json(body);
};
