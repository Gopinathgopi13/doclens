import type { ErrorCode, ErrorResponse } from '@doclens/contracts';

export type ErrorDetails = NonNullable<ErrorResponse['error']['details']>;

/**
 * An error whose code and message are safe to show to clients. Anything that is not an
 * AppError is reported as INTERNAL_ERROR so internals never leak through responses.
 */
export class AppError extends Error {
  readonly details: ErrorDetails | undefined;

  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    options?: ErrorOptions & { details?: ErrorDetails },
  ) {
    super(message, options);
    this.name = 'AppError';
    this.details = options?.details;
  }
}
