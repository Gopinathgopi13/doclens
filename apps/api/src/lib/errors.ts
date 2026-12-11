import type { ErrorCode } from '@doclens/contracts';

/**
 * An error whose code and message are safe to show to clients. Anything that is not an
 * AppError is reported as INTERNAL_ERROR so internals never leak through responses.
 */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'AppError';
  }
}
