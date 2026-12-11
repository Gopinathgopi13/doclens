import { describe, expect, it } from 'vitest';
import {
  buildPdf,
  hostileTextPdf,
  corruptPdf,
  encryptedPdf,
  manyPagesPdf,
  policyPdf,
  scannedPdf,
  tablePdf,
  textLines,
  twoColumnPdf,
} from '../../../test/pdf-fixtures.js';
import { declaresEncryption, hasPdfSignature } from './checks.js';
import { sanitizeExtractedText } from '../text.js';
import { extractPdf, inspectPdf } from './extract.js';

const paragraphs = (doc: Awaited<ReturnType<typeof extractPdf>>, page: number) =>
  doc.pages[page - 1]?.blocks.flatMap((b) => (b.type === 'paragraph' ? [b.text] : [])) ?? [];

describe('extractPdf', () => {
  it('extracts text page by page with 1-based page numbers and drops page labels', async () => {
    const doc = await extractPdf(policyPdf(), 300);
    expect(doc.pageCount).toBe(3);
    expect(doc.pages.map((p) => p.pageNumber)).toEqual([1, 2, 3]);
    expect(paragraphs(doc, 1)[0]).toBe('Acme Health Policy');
    expect(paragraphs(doc, 2).join(' ')).toContain('annual limit of 50,000 dollars');
    expect(paragraphs(doc, 3).join(' ')).toContain('within 90 days');
    // The printed page numbers "1", "2", "3" in the footer are not content.
    expect(
      doc.pages.flatMap((p) => p.blocks).some((b) => b.type === 'paragraph' && /^\d$/.test(b.text)),
    ).toBe(false);
    expect(doc.warnings).toEqual([]);
  });

  it('reads a two-column page left column first and warns about it', async () => {
    const doc = await extractPdf(twoColumnPdf(), 300);
    const text = paragraphs(doc, 1).join(' ');
    expect(text.indexOf('Left column third')).toBeLessThan(text.indexOf('Right column first'));
    expect(text).toContain('Left column first sentence about deductibles. Left column second');
    expect(doc.warnings.map((w) => w.code)).toContain('MULTI_COLUMN_LAYOUT');
  });

  it('reconstructs table header and row cells', async () => {
    const doc = await extractPdf(tablePdf(), 300);
    const table = doc.pages[0]?.blocks.find((b) => b.type === 'table');
    expect(table).toEqual({
      type: 'table',
      header: ['Plan', 'Deductible', 'Copay', 'Annual limit'],
      rows: [
        ['Bronze', '3000', '40', '20000'],
        ['Silver', '1500', '25', '50000'],
        ['Gold', '500', '10', '100000'],
      ],
    });
    expect(paragraphs(doc, 1)).toEqual([
      'Plan comparison table',
      'Values are in dollars per member per year.',
    ]);
    expect(doc.warnings).toEqual([
      expect.objectContaining({ code: 'TABLE_RECONSTRUCTED', page: 1 }),
    ]);
  });

  it('rejects an image-only (scanned) PDF as unsupported', async () => {
    await expect(extractPdf(scannedPdf(), 300)).rejects.toMatchObject({ code: 'UNSUPPORTED_PDF' });
  });

  it('keeps text pages and flags scanned pages in a mixed document', async () => {
    const pdf = buildPdf([
      { texts: textLines(['A text page with plenty of readable words in it.']) },
      { image: true },
    ]);
    const doc = await extractPdf(pdf, 300);
    expect(doc.warnings).toEqual([expect.objectContaining({ code: 'NO_TEXT_PAGE', page: 2 })]);
    expect(doc.pages[1]?.blocks).toEqual([]);
  });

  it.each([
    ['empty file', Buffer.alloc(0), 'INVALID_PDF'],
    ['wrong signature', Buffer.from('GIF89a not a pdf'), 'INVALID_PDF'],
    ['corrupt structure', corruptPdf(), 'INVALID_PDF'],
    ['encrypted', encryptedPdf(), 'ENCRYPTED_PDF'],
  ])('rejects %s', async (_label, bytes, code) => {
    await expect(extractPdf(bytes, 300)).rejects.toMatchObject({ code });
  });

  it('enforces the page limit before extracting', async () => {
    await expect(inspectPdf(manyPagesPdf(6), 5)).rejects.toMatchObject({ code: 'TOO_MANY_PAGES' });
    await expect(inspectPdf(manyPagesPdf(5), 5)).resolves.toEqual({ pageCount: 5 });
  });
});

describe('byte-level checks', () => {
  it('detects the PDF signature within the first 1024 bytes only', () => {
    expect(hasPdfSignature(Buffer.from('%PDF-1.7'))).toBe(true);
    expect(hasPdfSignature(Buffer.concat([Buffer.alloc(100, 32), Buffer.from('%PDF-1.4')]))).toBe(
      true,
    );
    expect(hasPdfSignature(Buffer.concat([Buffer.alloc(2000, 32), Buffer.from('%PDF-1.4')]))).toBe(
      false,
    );
  });

  it('detects a declared security handler', () => {
    expect(declaresEncryption(encryptedPdf())).toBe(true);
    expect(declaresEncryption(policyPdf())).toBe(false);
  });
});

describe('text sanitation', () => {
  it('extracts a PDF with raw NUL bytes and a literal special token in its text strings', async () => {
    const doc = await extractPdf(hostileTextPdf(), 300);
    const text = paragraphs(doc, 1).join(' ');
    expect(text).not.toContain('\u0000');
    expect(text).toContain('<|endoftext|>');
  });

  it('replaces lone surrogates and strips NUL', () => {
    expect(sanitizeExtractedText('a\u0000b\ud800c')).toBe('ab\ufffdc');
  });
});
