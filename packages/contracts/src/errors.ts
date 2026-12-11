import { z } from 'zod';

/**
 * Stable machine-readable error codes. Clients branch on `code`, never on `message`.
 * Codes from docs/04 plus the additions listed in its amendments section.
 */
export const errorCodeSchema = z.enum([
  'VALIDATION_ERROR',
  'UNAUTHENTICATED',
  'INVALID_CREDENTIALS',
  'EMAIL_ALREADY_REGISTERED',
  'FORBIDDEN',
  'NOT_FOUND',
  'VERSION_CONFLICT',
  'FILE_TOO_LARGE',
  'UNSUPPORTED_PDF',
  'RATE_LIMITED',
  'PROVIDER_UNAVAILABLE',
  'SERVICE_UNAVAILABLE',
  'INTERNAL_ERROR',
]);
export type ErrorCode = z.infer<typeof errorCodeSchema>;

/** Every non-2xx JSON response uses this envelope. It never carries stack traces or secrets. */
export const errorResponseSchema = z.object({
  error: z.object({
    code: errorCodeSchema,
    message: z.string(),
    requestId: z.string(),
    /** Field-level problems, only for VALIDATION_ERROR. Never echoes submitted values. */
    details: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  }),
});
export type ErrorResponse = z.infer<typeof errorResponseSchema>;
