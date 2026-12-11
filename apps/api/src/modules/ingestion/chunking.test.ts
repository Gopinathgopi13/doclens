import { encode } from 'gpt-tokenizer/encoding/cl100k_base';
import { describe, expect, it } from 'vitest';
import { chunkDocument, DEFAULT_CHUNKING } from './chunking.js';
import type { ExtractedPage } from './pdf/extract.js';

const sentence = (i: number) =>
  `Clause ${String(i)} states that members must follow rule number ${String(i)} carefully.`;
const longParagraph = (n: number, offset = 0) =>
  Array.from({ length: n }, (_, i) => sentence(i + offset)).join(' ');

const pages: ExtractedPage[] = [
  { pageNumber: 1, blocks: [{ type: 'paragraph', text: longParagraph(120) }] },
  {
    pageNumber: 2,
    blocks: [
      { type: 'paragraph', text: 'Plan comparison table' },
      {
        type: 'table',
        header: ['Plan', 'Deductible'],
        rows: [
          ['Gold', '500'],
          ['Silver', '1500'],
        ],
      },
    ],
  },
  { pageNumber: 3, blocks: [] },
  { pageNumber: 4, blocks: [{ type: 'paragraph', text: 'Short final page.' }] },
];

describe('chunkDocument', () => {
  const chunks = chunkDocument(pages);

  it('is deterministic with sequential ordinals', () => {
    expect(chunkDocument(pages)).toEqual(chunks);
    expect(chunks.map((c) => c.ordinal)).toEqual(chunks.map((_, i) => i));
  });

  it('never crosses page boundaries and skips empty pages', () => {
    expect([...new Set(chunks.map((c) => c.pageNumber))]).toEqual([1, 2, 4]);
    for (const chunk of chunks) expect(chunk.text.trim().length).toBeGreaterThan(0);
  });

  it('targets ~600 tokens, never exceeds the hard cap, and counts tokens exactly', () => {
    const page1 = chunks.filter((c) => c.pageNumber === 1);
    expect(page1.length).toBeGreaterThan(2);
    for (const chunk of chunks) {
      expect(chunk.tokenCount).toBe(encode(chunk.text).length);
      expect(chunk.tokenCount).toBeLessThanOrEqual(DEFAULT_CHUNKING.maxTokens);
    }
    // All but the last chunk of the page are close to the target.
    for (const chunk of page1.slice(0, -1)) expect(chunk.tokenCount).toBeGreaterThan(450);
  });

  it('overlaps consecutive chunks by up to ~100 tokens of whole sentences', () => {
    const page1 = chunks.filter((c) => c.pageNumber === 1);
    for (let i = 1; i < page1.length; i += 1) {
      const previous = page1[i - 1]?.text ?? '';
      const firstSentence = /^.*?\.\s/.exec(page1[i]?.text ?? '')?.[0].trim() ?? '';
      expect(firstSentence.length).toBeGreaterThan(0);
      expect(previous).toContain(firstSentence);
    }
  });

  it('renders table rows with their headers and records table metadata', () => {
    const table = chunks.find((c) => c.pageNumber === 2);
    expect(table?.text).toBe(
      'Plan comparison table\n\nPlan: Gold; Deductible: 500\nPlan: Silver; Deductible: 1500',
    );
    expect(table?.layout).toEqual({
      kinds: ['paragraph', 'table'],
      tableHeaders: [['Plan', 'Deductible']],
    });
  });

  it('splits a single oversized sentence by tokens', () => {
    const giant = 'word '.repeat(3000).trim();
    const result = chunkDocument([{ pageNumber: 1, blocks: [{ type: 'paragraph', text: giant }] }]);
    expect(result.length).toBeGreaterThan(4);
    for (const chunk of result)
      expect(chunk.tokenCount).toBeLessThanOrEqual(DEFAULT_CHUNKING.maxTokens);
  });

  it('treats special-token text from untrusted documents as ordinary text', () => {
    const text = 'Model docs mention <|endoftext|> and <|fim_prefix|> markers literally.';
    const result = chunkDocument([{ pageNumber: 1, blocks: [{ type: 'paragraph', text }] }]);
    expect(result).toHaveLength(1);
    expect(result[0]?.text).toBe(text);
    expect(result[0]?.tokenCount).toBeGreaterThan(10);
  });

  it('strips NUL and lone surrogates from text and table headers before storage', () => {
    const result = chunkDocument([
      {
        pageNumber: 1,
        blocks: [
          { type: 'paragraph', text: 'Broken\u0000font\ud800 mapping text.' },
          { type: 'table', header: ['Na\u0000me', 'Value'], rows: [['A\u0000', '1']] },
        ],
      },
    ]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('\\u0000');
    expect(result[0]?.text).toBe('Brokenfont\ufffd mapping text.\n\nName: A; Value: 1');
    expect(result[0]?.layout.tableHeaders).toEqual([['Name', 'Value']]);
  });
});
