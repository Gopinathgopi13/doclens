import { decode, encode as encodeWithOptions } from 'gpt-tokenizer/encoding/cl100k_base';
import type { ExtractedPage } from './pdf/extract.js';
import { sanitizeExtractedText } from './text.js';

/**
 * Token-aware chunking with cl100k_base, the tokenizer of text-embedding-3-*.
 *
 * - Chunks never cross pages, so every chunk has exactly one 1-based page number.
 * - Units are paragraphs, sentences (for long paragraphs) and table rows; a table row is
 *   rendered with its header names ("Plan: Gold; Deductible: 500") so each row is
 *   self-describing even when separated from the header.
 * - Units are packed greedily up to the target; the next chunk starts with up to `overlap`
 *   tokens taken from the end of the previous chunk.
 * - Output is a pure function of the input: same document, same chunks and ordinals.
 */
/**
 * Document text is untrusted: strings such as "<|endoftext|>" must be counted as ordinary text
 * (as the embeddings API does), not rejected or treated as control tokens.
 */
const PLAIN_TEXT = { disallowedSpecial: new Set<string>() };
const encode = (text: string) => encodeWithOptions(text, PLAIN_TEXT);

export interface ChunkingOptions {
  targetTokens: number;
  overlapTokens: number;
  /** Hard cap per chunk, well below the embedding model's input limit (8191). */
  maxTokens: number;
}

export const DEFAULT_CHUNKING: ChunkingOptions = {
  targetTokens: 600,
  overlapTokens: 100,
  maxTokens: 800,
};

export interface Chunk {
  ordinal: number;
  pageNumber: number;
  text: string;
  tokenCount: number;
  /** Source metadata kept for citations. */
  layout: { kinds: ('paragraph' | 'table')[]; tableHeaders: string[][] };
}

interface Unit {
  text: string;
  tokens: number;
  kind: 'paragraph' | 'table';
  header?: string[];
}

const countTokens = (text: string) => encode(text).length;

const sentenceSegmenter = new Intl.Segmenter('en', { granularity: 'sentence' });

/** Splits text that exceeds `max` tokens at sentence boundaries, then by token windows. */
function splitOversized(text: string, max: number): string[] {
  if (countTokens(text) <= max) return [text];
  const pieces: string[] = [];
  let current = '';
  for (const { segment } of sentenceSegmenter.segment(text)) {
    const candidate = current + segment;
    if (countTokens(candidate) <= max) {
      current = candidate;
      continue;
    }
    if (current.trim()) pieces.push(current.trim());
    if (countTokens(segment) <= max) {
      current = segment;
    } else {
      const tokens = encode(segment);
      for (let i = 0; i < tokens.length; i += max)
        pieces.push(decode(tokens.slice(i, i + max)).trim());
      current = '';
    }
  }
  if (current.trim()) pieces.push(current.trim());
  return pieces.filter((p) => p.length > 0);
}

function unitsForPage(page: ExtractedPage, max: number): Unit[] {
  const units: Unit[] = [];
  for (const block of page.blocks) {
    // Defense in depth at the storage boundary, whatever produced the blocks.
    if (block.type === 'paragraph') {
      for (const text of splitOversized(sanitizeExtractedText(block.text), max)) {
        units.push({ text, tokens: countTokens(text), kind: 'paragraph' });
      }
    } else {
      const header = block.header.map(sanitizeExtractedText);
      for (const row of block.rows.map((cells) => cells.map(sanitizeExtractedText))) {
        const text = row
          .map((cell, i) => `${header[i] ?? `Column ${String(i + 1)}`}: ${cell}`)
          .join('; ');
        for (const piece of splitOversized(text, max)) {
          units.push({
            text: piece,
            tokens: countTokens(piece),
            kind: 'table',
            header,
          });
        }
      }
    }
  }
  return units.filter((u) => u.text.trim().length > 0);
}

const joinUnits = (units: Unit[]) =>
  units.reduce((acc, unit, i) => {
    if (i === 0) return unit.text;
    const prev = units[i - 1];
    return acc + (prev?.kind === 'table' && unit.kind === 'table' ? '\n' : '\n\n') + unit.text;
  }, '');

/** The tail of a chunk used as the next chunk's opening context. */
function overlapUnits(units: Unit[], overlap: number): Unit[] {
  if (overlap <= 0) return [];
  const tail: Unit[] = [];
  let tokens = 0;
  for (let i = units.length - 1; i >= 0; i -= 1) {
    const unit = units[i];
    if (!unit) break;
    if (tokens + unit.tokens > overlap) {
      if (tail.length === 0) {
        // A single long unit: carry over only its last `overlap` tokens.
        const text = decode(encode(unit.text).slice(-overlap)).trim();
        if (text) tail.unshift({ ...unit, text, tokens: countTokens(text) });
      }
      break;
    }
    tail.unshift(unit);
    tokens += unit.tokens;
  }
  return tail;
}

export function chunkDocument(
  pages: ExtractedPage[],
  options: ChunkingOptions = DEFAULT_CHUNKING,
): Chunk[] {
  const chunks: Chunk[] = [];
  const emit = (pageNumber: number, units: Unit[]) => {
    const text = joinUnits(units).trim();
    if (!text) return;
    const tokenCount = countTokens(text);
    if (tokenCount > options.maxTokens) throw new Error('Chunk exceeds the maximum token count');
    const headers = units.filter((u) => u.header).map((u) => u.header as string[]);
    chunks.push({
      ordinal: chunks.length,
      pageNumber,
      text,
      tokenCount,
      layout: {
        kinds: [...new Set(units.map((u) => u.kind))],
        tableHeaders: headers.filter(
          (h, i) => headers.findIndex((x) => x.join('\u0000') === h.join('\u0000')) === i,
        ),
      },
    });
  };

  for (const page of pages) {
    const units = unitsForPage(page, options.targetTokens);
    let current: Unit[] = [];
    let currentTokens = 0;
    let hasNew = false; // current holds at least one unit not already emitted
    for (const unit of units) {
      if (hasNew && currentTokens + unit.tokens > options.targetTokens) {
        emit(page.pageNumber, current);
        current = overlapUnits(current, options.overlapTokens);
        currentTokens = current.reduce((n, u) => n + u.tokens, 0);
        // Keep overlap from pushing a chunk past the hard cap.
        while (current.length > 0 && currentTokens + unit.tokens > options.maxTokens) {
          const dropped = current.shift();
          currentTokens -= dropped?.tokens ?? 0;
        }
      }
      current.push(unit);
      currentTokens += unit.tokens;
      hasNew = true;
    }
    if (hasNew) emit(page.pageNumber, current);
  }
  return chunks;
}
