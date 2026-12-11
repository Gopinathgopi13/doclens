import { describe, expect, it } from 'vitest';
import { corruptPdf, policyPdf } from '../../../test/pdf-fixtures.js';
import { extractPdfIsolated, inspectPdfIsolated } from './run-pdf-task.js';

const limits = { maxPages: 300, timeoutMs: 20_000, memoryMb: 256 };

// Each test starts a thread that loads PDF.js (and, from sources, the tsx loader); a cold start
// after a fresh install can exceed Vitest's 5 s default.
describe('isolated PDF processing (worker thread)', { timeout: 30_000 }, () => {
  it('extracts in a separate thread', async () => {
    const doc = await extractPdfIsolated(policyPdf(), limits);
    expect(doc.pageCount).toBe(3);
    expect(await inspectPdfIsolated(policyPdf(), limits)).toEqual({ pageCount: 3 });
  });

  it('propagates document errors from the thread', async () => {
    await expect(extractPdfIsolated(corruptPdf(), limits)).rejects.toMatchObject({
      code: 'INVALID_PDF',
    });
  });

  it('terminates the thread on timeout', async () => {
    await expect(
      extractPdfIsolated(policyPdf(), { ...limits, timeoutMs: 1 }),
    ).rejects.toMatchObject({
      code: 'PROCESSING_TIMEOUT',
    });
  });

  it('terminates the thread when cancelled', async () => {
    const controller = new AbortController();
    const running = extractPdfIsolated(policyPdf(), limits, controller.signal);
    controller.abort(new Error('cancelled'));
    await expect(running).rejects.toThrow('cancelled');
  });

  it('treats exhausting the thread heap as a permanent document error, not a retryable one', async () => {
    // A large structureless "PDF": PDF.js tries to reconstruct the xref and exceeds the cap.
    const bytes = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(20_000_000)]);
    await expect(inspectPdfIsolated(bytes, { ...limits, memoryMb: 64 })).rejects.toMatchObject({
      name: 'PdfError',
      code: 'PROCESSING_FAILED',
    });
  });
});
