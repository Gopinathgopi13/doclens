import { parentPort, workerData } from 'node:worker_threads';
import { PdfError } from './errors.js';
import { extractPdf, inspectPdf } from './extract.js';

/**
 * Worker-thread entry: PDF parsing is CPU-bound and processes untrusted input, so it runs off
 * the main event loop with its own heap limit and can be terminated on timeout.
 */
interface Task {
  kind: 'inspect' | 'extract';
  bytes: Uint8Array;
  maxPages: number;
}

const task = workerData as Task;
try {
  const result =
    task.kind === 'inspect'
      ? await inspectPdf(task.bytes, task.maxPages)
      : await extractPdf(task.bytes, task.maxPages);
  parentPort?.postMessage({ ok: true, result });
} catch (error) {
  parentPort?.postMessage(
    error instanceof PdfError
      ? { ok: false, code: error.code, message: error.message }
      : { ok: false, code: 'PROCESSING_FAILED', message: 'The PDF could not be processed.' },
  );
}
