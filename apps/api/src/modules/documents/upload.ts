import busboy from 'busboy';
import type { Request, Response } from 'express';
import { AppError } from '../../lib/errors.js';

export interface ParsedUpload {
  /** As sent by the client; sanitize before storing or displaying. */
  filename: string;
  bytes: Buffer;
  fields: Record<string, string>;
}

/** Room for multipart boundaries and part headers on top of the file itself. */
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

/**
 * Streams a multipart/form-data body holding exactly one file part named "file" into memory,
 * aborting as soon as it exceeds `maxBytes`. The cap is enforced while parsing, so requests
 * without Content-Length (chunked) cannot bypass it. Callers must authenticate (and the global
 * Origin check must pass) before calling this, so no body is read for rejected requests.
 */
export interface UploadLimits {
  maxBytes: number;
  /** Abort when no body bytes arrive for this long. */
  idleTimeoutMs: number;
  /** Abort when the whole body has not arrived within this time. */
  deadlineMs: number;
}

export function parsePdfUpload(
  req: Request,
  res: Response,
  { maxBytes, idleTimeoutMs, deadlineMs }: UploadLimits,
): Promise<ParsedUpload> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (fn: () => void) => {
      if (!settled) {
        settled = true;
        fn();
      }
    };
    // Slow or stalled clients must not hold an upload slot (and buffered bytes) indefinitely.
    let idleTimer: NodeJS.Timeout | undefined;
    const clearTimers = () => {
      clearTimeout(idleTimer);
      clearTimeout(deadlineTimer);
      req.off('data', resetIdle);
    };
    const timedOut = (message: string) => () => {
      // A stalled client will not drain the body: answer, then drop the connection.
      settle(() => {
        clearTimers();
        req.unpipe();
        res.setHeader('Connection', 'close');
        res.once('finish', () => req.destroy());
        reject(new AppError(408, 'REQUEST_TIMEOUT', message));
      });
    };
    const deadlineTimer = setTimeout(
      timedOut('The upload took too long. Please try again.'),
      deadlineMs,
    );
    function resetIdle() {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(timedOut('The upload stalled. Please try again.'), idleTimeoutMs);
    }

    const fail = (error: AppError) => {
      clearTimers();
      // Stop parsing and discard (never buffer) the rest of the body while the error response
      // is sent. Closing the connection mid-upload (or sending "Connection: close") makes the
      // upstream fetch in the web proxy fail, so the client would see a generic 502 instead of
      // the 413/4xx. Draining is bounded; beyond the cap the socket is destroyed.
      req.unpipe();
      const drainCap = 4 * maxBytes + MULTIPART_OVERHEAD_BYTES;
      let drained = 0;
      req.on('data', (chunk: Buffer) => {
        drained += chunk.length;
        if (drained > drainCap) req.destroy();
      });
      req.resume();
      reject(error);
    };

    if (!req.is('multipart/form-data')) {
      fail(new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Upload the PDF as multipart/form-data.'));
      return;
    }
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes + MULTIPART_OVERHEAD_BYTES) {
      fail(tooLarge(maxBytes));
      return;
    }

    let parser: busboy.Busboy;
    try {
      parser = busboy({
        headers: req.headers,
        defParamCharset: 'utf8',
        limits: {
          files: 1,
          fileSize: maxBytes,
          fields: 4,
          fieldSize: 1024,
          parts: 6,
          headerPairs: 20,
        },
      });
    } catch {
      fail(new AppError(400, 'VALIDATION_ERROR', 'Malformed multipart request.'));
      return;
    }

    const failOnce = (error: AppError) => {
      settle(() => {
        fail(error);
      });
    };

    const chunks: Buffer[] = [];
    let received = 0;
    let filename: string | undefined;
    let fileSeen = false;
    const fields: Record<string, string> = {};

    parser.on('file', (name, stream, info) => {
      if (name !== 'file' || fileSeen) {
        stream.resume();
        failOnce(
          new AppError(400, 'VALIDATION_ERROR', 'Upload exactly one PDF in the "file" field.'),
        );
        return;
      }
      fileSeen = true;
      filename = info.filename;
      stream.on('data', (chunk: Buffer) => {
        received += chunk.length;
        chunks.push(chunk);
      });
      stream.on('limit', () => {
        failOnce(tooLarge(maxBytes));
      });
    });
    parser.on('field', (name, value, info) => {
      if (info.valueTruncated || info.nameTruncated) {
        failOnce(
          new AppError(400, 'VALIDATION_ERROR', `Field "${name.slice(0, 32)}" is too long.`),
        );
        return;
      }
      fields[name] = value;
    });
    parser.on('filesLimit', () => {
      failOnce(
        new AppError(400, 'VALIDATION_ERROR', 'Upload exactly one PDF in the "file" field.'),
      );
    });
    parser.on('partsLimit', () => {
      failOnce(new AppError(400, 'VALIDATION_ERROR', 'Too many form parts.'));
    });
    parser.on('fieldsLimit', () => {
      failOnce(new AppError(400, 'VALIDATION_ERROR', 'Too many form fields.'));
    });
    parser.on('error', () => {
      failOnce(new AppError(400, 'VALIDATION_ERROR', 'Malformed multipart request.'));
    });
    parser.on('close', () => {
      settle(() => {
        if (!fileSeen) {
          fail(
            new AppError(400, 'VALIDATION_ERROR', 'A PDF file is required in the "file" field.'),
          );
          return;
        }
        clearTimers();
        resolve({ filename: filename ?? '', bytes: Buffer.concat(chunks, received), fields });
      });
    });
    req.on('aborted', () => {
      failOnce(new AppError(400, 'VALIDATION_ERROR', 'Upload was interrupted.'));
    });
    resetIdle();
    req.on('data', resetIdle);
    req.pipe(parser);
  });
}

function tooLarge(maxBytes: number): AppError {
  return new AppError(
    413,
    'FILE_TOO_LARGE',
    `PDFs can be at most ${String(Math.floor(maxBytes / (1024 * 1024)))} MB.`,
  );
}

/** C0/C1 controls, zero-width characters, bidi embeddings/overrides/isolates and the BOM. */
function isUnsafeChar(char: string): boolean {
  const cp = char.codePointAt(0) ?? 0;
  return (
    cp < 0x20 ||
    (cp >= 0x7f && cp <= 0x9f) ||
    (cp >= 0x200b && cp <= 0x200f) ||
    (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2066 && cp <= 0x2069) ||
    cp === 0xfeff
  );
}

const stripUnsafe = (value: string) =>
  value.replace(/./gsu, (char) => (isUnsafeChar(char) ? '' : char));

/**
 * Display-safe filename: last path component only, no control or bidi-override characters,
 * no characters reserved on common filesystems, at most 255 characters, ending in .pdf.
 */
export function sanitizeFilename(raw: string): string {
  const base = raw.normalize('NFC').split(/[\\/]/).pop() ?? '';
  let name = stripUnsafe(base)
    .replace(/[<>:"|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+/, '')
    .trim();
  if (!name) name = 'document.pdf';
  if (!/\.pdf$/i.test(name)) name = `${name}.pdf`;
  if (name.length > 255) name = `${name.slice(0, 251)}.pdf`;
  return name;
}

/** Title from an explicit field or the filename without its extension. */
export function deriveTitle(title: string | undefined, filename: string): string {
  const source = title ?? filename.replace(/\.pdf$/i, '');
  const cleaned = stripUnsafe(source.normalize('NFC')).replace(/\s+/g, ' ').trim();
  return (cleaned || 'Untitled document').slice(0, 255);
}
