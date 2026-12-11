import type { ExtractionWarning } from '@doclens/contracts';
import { getDocument, OPS, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { declaresEncryption, hasPdfSignature } from './checks.js';
import { sanitizeExtractedText } from '../text.js';
import { PdfError } from './errors.js';
import { layoutPage, type Block, type TextItem } from './layout.js';

export interface ExtractedPage {
  /** 1-based, as printed by PDF viewers. */
  pageNumber: number;
  blocks: Block[];
}

export interface ExtractedDocument {
  pageCount: number;
  pages: ExtractedPage[];
  warnings: ExtractionWarning[];
}

/** Below this many characters a page with images is considered possibly scanned. */
const LOW_TEXT_CHARS = 30;

async function openPdf(
  bytes: Uint8Array,
  maxPages: number,
): Promise<{ doc: PDFDocumentProxy; destroy: () => Promise<void> }> {
  if (bytes.byteLength === 0) throw new PdfError('INVALID_PDF', 'The file is empty.');
  if (!hasPdfSignature(bytes)) throw new PdfError('INVALID_PDF', 'The file is not a PDF.');
  if (declaresEncryption(bytes)) {
    throw new PdfError('ENCRYPTED_PDF', 'Encrypted or password-protected PDFs are not supported.');
  }
  const task = getDocument({
    // PDF.js may transfer/detach the buffer it is given; always pass a private copy.
    data: new Uint8Array(bytes),
    // PDF.js 6 never evaluates code from documents (the old isEvalSupported switch is gone);
    // fonts are not rendered at all because only text content is needed.
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: false,
    verbosity: 0,
  });
  let doc: PDFDocumentProxy;
  try {
    doc = await task.promise;
  } catch (error) {
    await task.destroy();
    if ((error as { name?: string }).name === 'PasswordException') {
      throw new PdfError(
        'ENCRYPTED_PDF',
        'Encrypted or password-protected PDFs are not supported.',
      );
    }
    throw new PdfError('INVALID_PDF', 'The PDF is damaged or not a valid PDF file.');
  }
  if (doc.numPages < 1) {
    await task.destroy();
    throw new PdfError('INVALID_PDF', 'The PDF has no pages.');
  }
  if (doc.numPages > maxPages) {
    await task.destroy();
    throw new PdfError(
      'TOO_MANY_PAGES',
      `The PDF has ${String(doc.numPages)} pages; the limit is ${String(maxPages)}.`,
    );
  }
  return { doc, destroy: () => task.destroy() };
}

/** Fast upload-time validation: signature, encryption, structure and page count. */
export async function inspectPdf(
  bytes: Uint8Array,
  maxPages: number,
): Promise<{ pageCount: number }> {
  const { doc, destroy } = await openPdf(bytes, maxPages);
  try {
    return { pageCount: doc.numPages };
  } finally {
    await destroy();
  }
}

function toItems(
  content: Awaited<ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['getTextContent']>>,
): TextItem[] {
  const items: TextItem[] = [];
  for (const raw of content.items) {
    if (!('str' in raw) || raw.str.length === 0) continue;
    const [a = 0, b = 0, c = 0, d = 0, x = 0, y = 0] = raw.transform as number[];
    // Font size from the text matrix; fall back to the reported glyph height.
    const size = Math.hypot(c, d) || Math.hypot(a, b) || raw.height || 10;
    const text = sanitizeExtractedText(raw.str);
    if (text.length > 0) items.push({ text, x, y, width: raw.width, size });
  }
  return items;
}

/**
 * Page-by-page extraction with positions, lines, columns and tables. Pages that fail to parse
 * are reported, not silently skipped; a document without any extractable text is rejected.
 */
export async function extractPdf(bytes: Uint8Array, maxPages: number): Promise<ExtractedDocument> {
  const { doc, destroy } = await openPdf(bytes, maxPages);
  try {
    const pages: ExtractedPage[] = [];
    const warnings: ExtractionWarning[] = [];
    let totalChars = 0;
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      try {
        const page = await doc.getPage(pageNumber);
        const [, , width = 612, height = 792] = page.view;
        const layout = layoutPage(toItems(await page.getTextContent()), width, height);
        totalChars += layout.charCount;
        if (layout.charCount < LOW_TEXT_CHARS) {
          const ops = await page.getOperatorList();
          const hasImages = ops.fnArray.some(
            (fn) =>
              fn === OPS.paintImageXObject ||
              fn === OPS.paintInlineImageXObject ||
              fn === OPS.paintImageMaskXObject,
          );
          if (hasImages) {
            warnings.push(
              layout.charCount === 0
                ? {
                    code: 'NO_TEXT_PAGE',
                    page: pageNumber,
                    message: 'Page appears to be scanned; its content is not searchable.',
                  }
                : {
                    code: 'LOW_TEXT_PAGE',
                    page: pageNumber,
                    message: 'Page has very little text and may be partly scanned.',
                  },
            );
          }
        }
        if (layout.multiColumn) {
          warnings.push({
            code: 'MULTI_COLUMN_LAYOUT',
            page: pageNumber,
            message: 'Reading order was reconstructed from multiple columns.',
          });
        }
        if (layout.tableCount > 0) {
          warnings.push({
            code: 'TABLE_RECONSTRUCTED',
            page: pageNumber,
            message:
              'Table rows were reconstructed from text positions; verify values against the original.',
          });
        }
        pages.push({ pageNumber, blocks: layout.blocks });
        page.cleanup();
      } catch {
        warnings.push({
          code: 'UNREADABLE_PAGE',
          page: pageNumber,
          message: 'Page could not be read; its content is not searchable.',
        });
        pages.push({ pageNumber, blocks: [] });
      }
    }
    if (totalChars < LOW_TEXT_CHARS) {
      throw new PdfError(
        'UNSUPPORTED_PDF',
        'No extractable text found. Scanned or image-only PDFs are not supported.',
      );
    }
    return { pageCount: doc.numPages, pages, warnings };
  } finally {
    await destroy();
  }
}
