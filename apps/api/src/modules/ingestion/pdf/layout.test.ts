import { describe, expect, it } from 'vitest';
import { layoutPage, type TextItem } from './layout.js';

const item = (text: string, x: number, y: number, size = 10): TextItem => ({
  text,
  x,
  y,
  width: text.length * size * 0.5,
  size,
});

describe('layoutPage', () => {
  it('joins lines into paragraphs, de-hyphenates and splits on large gaps', () => {
    const layout = layoutPage(
      [
        item('Benefits include hospital cover-', 72, 700),
        item('age for members.', 72, 686),
        item('Next paragraph.', 72, 640),
      ],
      612,
      792,
    );
    expect(layout.blocks).toEqual([
      { type: 'paragraph', text: 'Benefits include hospital coverage for members.' },
      { type: 'paragraph', text: 'Next paragraph.' },
    ]);
  });

  it('merges word fragments on one baseline and orders lines top to bottom', () => {
    const layout = layoutPage(
      [item('second', 72, 680), item('first', 72, 700), item('line', 110, 700)],
      612,
      792,
    );
    expect(layout.blocks).toEqual([{ type: 'paragraph', text: 'first line second' }]);
  });

  it('does not mistake two-cell rows for a table', () => {
    const rows = [700, 686, 672].flatMap((y) => [
      item('Left text here', 50, y),
      item('Right text here', 320, y),
    ]);
    const layout = layoutPage(rows, 612, 792);
    expect(layout.tableCount).toBe(0);
    expect(layout.multiColumn).toBe(true);
  });

  it('counts characters for low-text detection', () => {
    expect(layoutPage([item('abc', 72, 700)], 612, 792).charCount).toBe(3);
    expect(layoutPage([], 612, 792)).toEqual({
      blocks: [],
      multiColumn: false,
      tableCount: 0,
      charCount: 0,
    });
  });
});
