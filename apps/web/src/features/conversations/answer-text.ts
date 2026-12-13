/** Splits server-validated answer text into plain text and [n] citation markers. */
export type AnswerPart = { kind: 'text'; text: string } | { kind: 'cite'; number: number };

export function splitCitations(text: string, available: ReadonlySet<number>): AnswerPart[] {
  const parts: AnswerPart[] = [];
  let last = 0;
  for (const match of text.matchAll(/\[(\d{1,3})\]/g)) {
    const number = Number(match[1]);
    // Only markers that correspond to a server-provided citation become links.
    if (!available.has(number)) continue;
    const at = match.index;
    if (at > last) parts.push({ kind: 'text', text: text.slice(last, at) });
    parts.push({ kind: 'cite', number });
    last = at + match[0].length;
  }
  if (last < text.length) parts.push({ kind: 'text', text: text.slice(last) });
  return parts;
}

/** A block of answer text: a paragraph or a bullet list (from "- " / "• " / "1. " lines). */
export type AnswerBlock =
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; ordered: boolean; start: number; items: string[] };

const BULLET = /^\s*(?:[-*•]|\d{1,2}[.)])\s+/;

/**
 * Splits answer text into paragraphs and lists for readable layout. This is structure only:
 * every block is still rendered as plain text, so no markup in the answer is ever interpreted.
 */
export function answerBlocks(text: string): AnswerBlock[] {
  const blocks: AnswerBlock[] = [];
  for (const chunk of text.split(/\n\s*\n/)) {
    const lines = chunk.split('\n').filter((l) => l.trim() !== '');
    if (lines.length === 0) continue;
    let paragraph: string[] = [];
    const state: { list: { ordered: boolean; start: number; items: string[] } | null } = {
      list: null,
    };
    const flushParagraph = () => {
      if (paragraph.length > 0) blocks.push({ kind: 'paragraph', text: paragraph.join(' ') });
      paragraph = [];
    };
    const flushList = () => {
      if (state.list) blocks.push({ kind: 'list', ...state.list });
      state.list = null;
    };
    for (const line of lines) {
      const bullet = BULLET.exec(line);
      if (bullet) {
        flushParagraph();
        const ordered = /\d/.test(bullet[0]);
        if (state.list?.ordered !== ordered) flushList();
        state.list ??= {
          ordered,
          start: ordered ? Number.parseInt(bullet[0].trim(), 10) || 1 : 1,
          items: [],
        };
        state.list.items.push(line.slice(bullet[0].length).trim());
      } else {
        flushList();
        paragraph.push(line.trim());
      }
    }
    flushParagraph();
    flushList();
  }
  return blocks;
}

/** Plain-text copy of an answer with its sources, for the clipboard. */
export function answerForClipboard(
  text: string,
  citations: readonly { number: number; filename: string; page: number }[],
): string {
  if (citations.length === 0) return text;
  const sources = citations.map(
    (c) => `[${String(c.number)}] ${c.filename}, page ${String(c.page)}`,
  );
  return `${text}\n\nSources:\n${sources.join('\n')}`;
}
