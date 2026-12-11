import { pino, type DestinationStream, type Logger, type LoggerOptions } from 'pino';

export type { Logger };

/**
 * Defense in depth for ad-hoc log calls. Request logging already avoids headers and bodies
 * entirely (see app.ts serializers); these paths catch credentials passed by mistake.
 */
export const REDACT_PATHS = [
  'password',
  'token',
  'cookie',
  'authorization',
  '*.password',
  '*.token',
  '*.cookie',
  '*.authorization',
  'headers.cookie',
  'headers.authorization',
  'headers["set-cookie"]',
  '*.headers.cookie',
  '*.headers.authorization',
  '*.headers["set-cookie"]',
];

export interface SafeSerializedError {
  type: string;
  message: string;
  code?: string;
  stack?: string;
  cause?: SafeSerializedError;
}

/**
 * Error serializer for the `err` key. Pino's default copies every enumerable property, and
 * driver errors carry fields such as pg's `detail`, `where` and `parameters` that can contain
 * row values (e.g. extracted document text). Only name, code, message and stack are kept;
 * application code must therefore never put user content in error messages.
 */
export function serializeError(error: unknown, depth = 0): SafeSerializedError {
  if (!(error instanceof Error)) return { type: typeof error, message: 'Non-error value thrown' };
  const code = (error as { code?: unknown }).code;
  const serialized: SafeSerializedError = { type: error.name, message: error.message };
  if (typeof code === 'string') serialized.code = code;
  if (error.stack !== undefined) serialized.stack = error.stack;
  if (error.cause !== undefined && depth < 3)
    serialized.cause = serializeError(error.cause, depth + 1);
  return serialized;
}

export interface LoggerConfig {
  level: LoggerOptions['level'];
  service: 'api' | 'worker' | 'migrate';
}

export function createLogger(config: LoggerConfig, destination?: DestinationStream): Logger {
  const options: LoggerOptions = {
    level: config.level ?? 'info',
    base: { service: config.service },
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    serializers: { err: serializeError },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }) },
  };
  return destination ? pino(options, destination) : pino(options);
}
