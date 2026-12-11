/**
 * Deterministic page layout reconstruction from positioned text items (PDF.js coordinates:
 * origin bottom-left, y grows upwards). Pure functions, no PDF.js dependency, so every
 * heuristic is unit-testable.
 *
 * Pipeline per page: items → lines (y clustering) → segments (large horizontal gaps) →
 * tables (aligned multi-cell rows) → columns (consistent gutter) → paragraphs.
 * The heuristics are intentionally conservative: when a layout is ambiguous the text is kept
 * in plain top-to-bottom order and a warning is raised rather than guessing structure.
 */

export interface TextItem {
  text: string;
  x: number;
  y: number;
  width: number;
  /** Font size in user-space units. */
  size: number;
}

export type Block =
  { type: 'paragraph'; text: string } | { type: 'table'; header: string[]; rows: string[][] };

export interface PageLayout {
  blocks: Block[];
  multiColumn: boolean;
  tableCount: number;
  charCount: number;
}

interface Segment {
  text: string;
  x: number;
  end: number;
}

interface Line {
  y: number;
  size: number;
  segments: Segment[];
}

const median = (values: number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  // Lower median: with two values it picks the smaller (e.g. regular line spacing over a gap).
  return sorted[Math.floor((sorted.length - 1) / 2)] ?? 0;
};

/** Groups items into lines by baseline and splits each line where gaps suggest cells/columns. */
export function buildLines(items: TextItem[]): Line[] {
  const visible = items.filter((item) => item.text.trim().length > 0);
  const sorted = [...visible].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: TextItem[][] = [];
  for (const item of sorted) {
    const current = rows.at(-1);
    const reference = current?.[0];
    if (reference && Math.abs(reference.y - item.y) <= 0.5 * Math.max(reference.size, item.size)) {
      current.push(item);
    } else {
      rows.push([item]);
    }
  }
  return rows.map((row) => {
    const ordered = [...row].sort((a, b) => a.x - b.x);
    const size = median(ordered.map((i) => i.size)) || 10;
    const segments: Segment[] = [];
    for (const item of ordered) {
      const last = segments.at(-1);
      const gap = last ? item.x - last.end : Infinity;
      if (last && gap <= Math.max(1.5 * size, 8)) {
        last.text += gap > 0.15 * size ? ` ${item.text.trim()}` : item.text.trim();
        last.end = Math.max(last.end, item.x + item.width);
      } else {
        segments.push({ text: item.text.trim(), x: item.x, end: item.x + item.width });
      }
    }
    return { y: ordered[0]?.y ?? 0, size, segments };
  });
}

const ALIGN_TOLERANCE = 6;

function alignedWith(anchors: number[], line: Line): boolean {
  return (
    line.segments.length === anchors.length &&
    line.segments.every((s, i) => Math.abs(s.x - (anchors[i] ?? Infinity)) <= ALIGN_TOLERANCE)
  );
}

/**
 * A table is a run of at least three consecutive lines (header + two rows) with the same
 * number (≥3) of segments starting at the same x positions. Two-cell rows are not treated as
 * tables because they are indistinguishable from two-column prose.
 */
function findTables(lines: Line[]): { start: number; end: number }[] {
  const runs: { start: number; end: number }[] = [];
  let i = 0;
  while (i < lines.length) {
    const first = lines[i];
    if (!first || first.segments.length < 3) {
      i += 1;
      continue;
    }
    const anchors = first.segments.map((s) => s.x);
    let j = i + 1;
    while (j < lines.length && alignedWith(anchors, lines[j] as Line)) j += 1;
    if (j - i >= 3) {
      runs.push({ start: i, end: j });
      i = j;
    } else {
      i += 1;
    }
  }
  return runs;
}

/**
 * Detects a two-column page: most two-segment lines share a gutter (left segment ends before
 * it, right segment starts after it). Returns the gutter x or null.
 */
function findGutter(lines: Line[], pageWidth: number): number | null {
  const pairs = lines.filter((l) => l.segments.length === 2);
  if (pairs.length < 3 || pairs.length < 0.5 * lines.length) return null;
  const gutter = median(
    pairs.map((l) => ((l.segments[0]?.end ?? 0) + (l.segments[1]?.x ?? 0)) / 2),
  );
  const consistent = pairs.filter(
    (l) => (l.segments[0]?.end ?? Infinity) < gutter && (l.segments[1]?.x ?? -Infinity) > gutter,
  );
  if (consistent.length < 0.8 * pairs.length) return null;
  if (gutter < 0.25 * pageWidth || gutter > 0.75 * pageWidth) return null;
  return gutter;
}

interface FlowLine {
  y: number;
  size: number;
  text: string;
}

/** Joins consecutive lines into paragraphs; breaks on larger gaps or font size changes. */
function toParagraphs(flow: FlowLine[]): Block[] {
  if (flow.length === 0) return [];
  const gaps = flow
    .slice(1)
    .map((line, i) => (flow[i]?.y ?? 0) - line.y)
    .filter((g) => g > 0);
  const spacing = median(gaps) || (flow[0]?.size ?? 10) * 1.2;
  const blocks: Block[] = [];
  let current: string[] = [];
  flow.forEach((line, i) => {
    const prev = flow[i - 1];
    const breakHere =
      prev !== undefined &&
      (prev.y - line.y > 1.6 * spacing || Math.abs(prev.size - line.size) > 0.2 * prev.size);
    if (breakHere && current.length > 0) {
      blocks.push({ type: 'paragraph', text: joinLines(current) });
      current = [];
    }
    current.push(line.text);
  });
  if (current.length > 0) blocks.push({ type: 'paragraph', text: joinLines(current) });
  return blocks;
}

function joinLines(lines: string[]): string {
  return lines.reduce((acc, line) => {
    if (acc === '') return line;
    // De-hyphenate words broken across lines ("cover-" + "age").
    if (/[A-Za-z]-$/.test(acc) && /^[a-z]/.test(line)) return acc.slice(0, -1) + line;
    return `${acc} ${line}`;
  }, '');
}

const lineText = (line: Line) => line.segments.map((s) => s.text).join(' ');

/** Drops a bare page number / "Page n" line in the top or bottom margin. */
function isPageLabel(line: Line, pageHeight: number): boolean {
  const text = lineText(line).trim();
  const inMargin = line.y < 0.08 * pageHeight || line.y > 0.94 * pageHeight;
  return inMargin && /^(page\s+)?\d{1,4}(\s*(of|\/)\s*\d{1,4})?$/i.test(text);
}

export function layoutPage(items: TextItem[], pageWidth: number, pageHeight: number): PageLayout {
  const lines = buildLines(items).filter((line) => !isPageLabel(line, pageHeight));
  const charCount = lines.reduce((n, line) => n + lineText(line).length, 0);
  const tables = findTables(lines);

  if (tables.length > 0) {
    // Mixed tables and prose: keep strict top-to-bottom order (no column reordering).
    const blocks: Block[] = [];
    let cursor = 0;
    for (const table of tables) {
      blocks.push(...toParagraphs(lines.slice(cursor, table.start).map(asFlow)));
      const [header, ...rows] = lines
        .slice(table.start, table.end)
        .map((l) => l.segments.map((s) => s.text));
      blocks.push({ type: 'table', header: header ?? [], rows });
      cursor = table.end;
    }
    blocks.push(...toParagraphs(lines.slice(cursor).map(asFlow)));
    return { blocks, multiColumn: false, tableCount: tables.length, charCount };
  }

  const gutter = findGutter(lines, pageWidth);
  if (gutter === null) {
    return {
      blocks: toParagraphs(lines.map(asFlow)),
      multiColumn: false,
      tableCount: 0,
      charCount,
    };
  }

  // Two columns: full-width lines above the column region, then left column, then right
  // column, then full-width lines below.
  const regionLines = lines.filter((l) => l.segments.length === 2);
  const top = Math.max(...regionLines.map((l) => l.y));
  const bottom = Math.min(...regionLines.map((l) => l.y));
  const before: FlowLine[] = [];
  const left: FlowLine[] = [];
  const right: FlowLine[] = [];
  const after: FlowLine[] = [];
  for (const line of lines) {
    if (line.segments.length === 2) {
      const [l, r] = line.segments;
      if (l) left.push({ y: line.y, size: line.size, text: l.text });
      if (r) right.push({ y: line.y, size: line.size, text: r.text });
      continue;
    }
    const first = line.segments[0];
    const last = line.segments.at(-1);
    const spans =
      first !== undefined && last !== undefined && first.x < gutter && last.end > gutter;
    if (line.y > top && spans) before.push(asFlow(line));
    else if (line.y < bottom && spans) after.push(asFlow(line));
    else if ((first?.x ?? 0) < gutter) left.push(asFlow(line));
    else right.push(asFlow(line));
  }
  const byY = (a: FlowLine, b: FlowLine) => b.y - a.y;
  return {
    blocks: [before, left.sort(byY), right.sort(byY), after].flatMap(toParagraphs),
    multiColumn: true,
    tableCount: 0,
    charCount,
  };
}

function asFlow(line: Line): FlowLine {
  return { y: line.y, size: line.size, text: lineText(line) };
}
