import { z } from 'zod';
import type { EvidenceChunk } from './context.js';

/** Raw structured output, validated before anything is trusted. */
const rawAnswerSchema = z.object({
  status: z.enum(['answered', 'insufficient_evidence']),
  claims: z
    .array(
      z.object({
        text: z.string().max(2_000),
        sources: z
          .array(z.object({ sourceId: z.string().max(20), quote: z.string().max(300) }))
          .max(6),
      }),
    )
    .max(15),
  explanation: z.string().max(1_000),
});

export interface ValidatedCitation {
  number: number;
  chunkId: string;
  versionId: string;
  /** Verbatim excerpt from the stored chunk text (not the model's copy). */
  quote: string;
}

export type ValidatedAnswer =
  | { status: 'answered'; text: string; citations: ValidatedCitation[] }
  | { status: 'insufficient_evidence'; text: string; citations: [] };

export type ValidationResult =
  { ok: true; answer: ValidatedAnswer } | { ok: false; problems: string[] };

export const ABSTENTION_TEXT =
  'The selected documents do not contain enough information to answer this question.';

/** Quotes shorter than this (after normalization) are too unspecific to prove support. */
const MIN_QUOTE_CHARS = 12;

const CHAR_MAP: Record<string, string> = {
  '‘': "'",
  '’': "'",
  '“': '"',
  '”': '"',
  '–': '-',
  '—': '-',
  ' ': ' ',
};

/**
 * Case-, whitespace- and typographic-quote-insensitive form of `text`, plus, for each output
 * character, the index of the source character it came from (to recover the verbatim span).
 */
export function normalizeWithMap(text: string): { normalized: string; map: number[] } {
  let normalized = '';
  const map: number[] = [];
  let lastWasSpace = true;
  // Iterate the original text by code point; NFKC is applied per character so every output
  // character maps back to its position in the *stored* text (ligatures, full-width forms).
  let index = 0;
  for (const original of text) {
    const position = index;
    index += original.length;
    for (const piece of original.normalize('NFKC')) {
      const char = CHAR_MAP[piece] ?? piece;
      if (/\s/.test(char)) {
        if (!lastWasSpace) {
          normalized += ' ';
          map.push(position);
        }
        lastWasSpace = true;
        continue;
      }
      for (const lower of char.toLowerCase()) {
        normalized += lower;
        map.push(position);
      }
      lastWasSpace = false;
    }
  }
  if (normalized.endsWith(' ')) {
    normalized = normalized.slice(0, -1);
    map.pop();
  }
  return { normalized, map };
}

/** Longest stored excerpt (matches the message_citations CHECK constraint). */
const MAX_EXCERPT_CHARS = 1_000;

/** Returns the verbatim span of the stored `chunkText` matching `quote` (normalized), or null. */
export function locateQuote(chunkText: string, quote: string): string | null {
  const needle = normalizeWithMap(quote).normalized;
  const { normalized, map } = normalizeWithMap(chunkText);
  if (needle.length === 0 || needle.length < Math.min(MIN_QUOTE_CHARS, normalized.length))
    return null;
  const at = normalized.indexOf(needle);
  if (at === -1) return null;
  const start = map[at] ?? 0;
  const lastStart = map[at + needle.length - 1] ?? start;
  const lastChar = String.fromCodePoint(chunkText.codePointAt(lastStart) ?? 0);
  const excerpt = chunkText.slice(start, lastStart + lastChar.length);
  return excerpt.length <= MAX_EXCERPT_CHARS ? excerpt : null;
}

const STOPWORDS = new Set(
  'about after also and are been being but can could does each for from had has have here how into its may more most must not only other over such than that the their them then there these they this those through under very was were what when where which while who will with would your'.split(
    ' ',
  ),
);

/** Content words (≥ 4 letters, not stop words) and numbers in a text, normalized. */
function contentTerms(text: string): { words: Set<string>; numbers: Set<string> } {
  const normalized = normalizeWithMap(text).normalized;
  const numbers = new Set(
    (normalized.match(/\d[\d,.]*\d|\d/g) ?? []).map((n) => n.replace(/,/g, '')),
  );
  const words = new Set((normalized.match(/\p{L}{4,}/gu) ?? []).filter((w) => !STOPWORDS.has(w)));
  return { words, numbers };
}

/**
 * Cheap lexical support check between a claim and its validated quotes: every number in the
 * claim must appear in a quote, and the claim must share at least one content word with them.
 * It blocks claims unrelated to their citations (e.g. an injected "HACKED" citing any real
 * sentence) and numeric fabrication. It is not an entailment check: a claim can still misstate
 * quoted content using the same words.
 */
function supportedByQuotes(claim: string, quotes: string[]): boolean {
  const claimTerms = contentTerms(claim);
  const quoteTerms = contentTerms(quotes.join(' '));
  for (const n of claimTerms.numbers) if (!quoteTerms.numbers.has(n)) return false;
  if (claimTerms.words.size === 0) return claimTerms.numbers.size > 0;
  for (const w of claimTerms.words) if (quoteTerms.words.has(w)) return true;
  return false;
}

/** Model text must not smuggle its own citation markers or control characters. */
function cleanClaimText(text: string): string {
  // Repeat until stable: one pass over "[[2]1]" would leave a forged "[1]" behind.
  let stripped = text;
  for (let previous = ''; previous !== stripped;) {
    previous = stripped;
    stripped = stripped.replace(/\[(?:\d+|S\d+)\]/gi, '');
  }
  return stripped
    .replace(/./gsu, (c) => ((c.codePointAt(0) ?? 0) < 0x20 && c !== '\n' ? ' ' : c))
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .trim();
}

/**
 * Validates provenance: every claim cites at least one supplied source and every quote occurs
 * in that source. All-or-nothing: one unsupported claim rejects the whole answer, so no
 * partially fabricated answer is ever returned. This proves the quotes exist, not that the
 * claim follows from them (no semantic entailment check).
 */
export function validateAnswer(raw: unknown, evidence: readonly EvidenceChunk[]): ValidationResult {
  const parsed = rawAnswerSchema.safeParse(raw);
  if (!parsed.success)
    return { ok: false, problems: ['The answer does not match the required JSON structure.'] };
  const answer = parsed.data;
  if (answer.status === 'insufficient_evidence') {
    // The model's free-text explanation is never shown: it has no provenance and a prompt-
    // injected model could use it to deliver arbitrary text. The abstention text is fixed.
    return {
      ok: true,
      answer: { status: 'insufficient_evidence', text: ABSTENTION_TEXT, citations: [] },
    };
  }
  if (answer.claims.length === 0)
    return { ok: false, problems: ['status is "answered" but there are no claims.'] };

  const bySource = new Map(evidence.map((e) => [e.sourceId, e]));
  const problems: string[] = [];
  const citations: ValidatedCitation[] = [];
  const numberFor = new Map<string, number>();
  const sentences: string[] = [];

  answer.claims.forEach((claim, c) => {
    const text = cleanClaimText(claim.text);
    if (!text) problems.push(`Claim ${String(c + 1)} is empty.`);
    if (claim.sources.length === 0) problems.push(`Claim ${String(c + 1)} cites no source.`);
    const markers: number[] = [];
    const quotes: string[] = [];
    claim.sources.forEach((source) => {
      const chunk = bySource.get(source.sourceId);
      if (!chunk) {
        problems.push(`Claim ${String(c + 1)} cites an unknown source id.`);
        return;
      }
      const verbatim = locateQuote(chunk.text, source.quote);
      if (verbatim === null) {
        problems.push(`Claim ${String(c + 1)}: the quote was not found in ${source.sourceId}.`);
        return;
      }
      quotes.push(verbatim);
      const key = `${chunk.chunkId}\u0000${normalizeWithMap(verbatim).normalized}`;
      let number = numberFor.get(key);
      if (number === undefined) {
        number = citations.length + 1;
        numberFor.set(key, number);
        citations.push({
          number,
          chunkId: chunk.chunkId,
          versionId: chunk.versionId,
          quote: verbatim,
        });
      }
      if (!markers.includes(number)) markers.push(number);
    });
    if (
      quotes.length > 0 &&
      quotes.length === claim.sources.length &&
      !supportedByQuotes(text, quotes)
    ) {
      problems.push(
        `Claim ${String(c + 1)} is not supported by the words or numbers of its quotes.`,
      );
    }
    sentences.push(`${text} ${markers.map((n) => `[${String(n)}]`).join('')}`.trim());
  });

  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, answer: { status: 'answered', text: sentences.join(' '), citations } };
}
