import { Worker } from 'node:worker_threads';
import { PdfError, PdfTaskError, type PdfErrorCode } from './errors.js';
import type { ExtractedDocument } from './extract.js';

export interface PdfTaskLimits {
  maxPages: number;
  timeoutMs: number;
  /** V8 old-generation heap cap for the parsing thread. */
  memoryMb: number;
}

// Running from TypeScript sources (tests, tsx dev) the thread needs the tsx loader; the
// compiled build runs plain JavaScript.
const fromSource = import.meta.url.endsWith('.ts');
const THREAD_URL = new URL(`./pdf-thread.${fromSource ? 'ts' : 'js'}`, import.meta.url);

type ThreadMessage =
  { ok: true; result: unknown } | { ok: false; code: PdfErrorCode; message: string };

function runTask<T>(
  kind: 'inspect' | 'extract',
  bytes: Uint8Array,
  limits: PdfTaskLimits,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason as Error);
      return;
    }
    const worker = new Worker(THREAD_URL, {
      workerData: { kind, bytes, maxPages: limits.maxPages },
      execArgv: fromSource ? ['--import', 'tsx'] : [],
      resourceLimits: { maxOldGenerationSizeMb: limits.memoryMb, maxYoungGenerationSizeMb: 32 },
    });
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn();
      void worker.terminate();
    };
    // Cancellation (lease lost, shutdown, job deadline) terminates the parsing thread.
    const onAbort = () => {
      finish(() => {
        reject(signal?.reason as Error);
      });
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      finish(() => {
        reject(new PdfTaskError('PROCESSING_TIMEOUT', 'The PDF took too long to process.'));
      });
    }, limits.timeoutMs);
    worker.once('message', (message: ThreadMessage) => {
      finish(() => {
        if (message.ok) resolve(message.result as T);
        else reject(new PdfError(message.code, message.message));
      });
    });
    worker.once('error', (error: Error & { code?: string }) => {
      finish(() => {
        // Hitting this thread's own fixed heap cap is caused by the document (host memory
        // pressure would take down the whole process instead): permanent. Anything else
        // (thread could not start, crashed) may be transient.
        reject(
          error.code === 'ERR_WORKER_OUT_OF_MEMORY'
            ? new PdfError('PROCESSING_FAILED', 'The PDF is too complex to process.')
            : new PdfTaskError('PROCESSING_FAILED', 'The PDF processing thread failed.'),
        );
      });
    });
    worker.once('exit', () => {
      finish(() => {
        reject(
          new PdfTaskError('PROCESSING_FAILED', 'The PDF processing thread exited unexpectedly.'),
        );
      });
    });
  });
}

export const inspectPdfIsolated = (bytes: Uint8Array, limits: PdfTaskLimits) =>
  runTask<{ pageCount: number }>('inspect', bytes, limits);

export const extractPdfIsolated = (
  bytes: Uint8Array,
  limits: PdfTaskLimits,
  signal?: AbortSignal,
) => runTask<ExtractedDocument>('extract', bytes, limits, signal);
