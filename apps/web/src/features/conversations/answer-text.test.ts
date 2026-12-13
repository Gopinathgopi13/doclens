import { describe, expect, it } from 'vitest';
import { answerBlocks, answerForClipboard, splitCitations } from './answer-text';

describe('splitCitations', () => {
  it('turns known markers into citations and keeps everything else as text', () => {
    expect(splitCitations('Limit is 50,000. [1] Copay 25. [2][9]', new Set([1, 2]))).toEqual([
      { kind: 'text', text: 'Limit is 50,000. ' },
      { kind: 'cite', number: 1 },
      { kind: 'text', text: ' Copay 25. ' },
      { kind: 'cite', number: 2 },
      { kind: 'text', text: '[9]' },
    ]);
  });

  it('never interprets markup in answer text', () => {
    expect(splitCitations('<img src=x onerror=alert(1)>', new Set())).toEqual([
      { kind: 'text', text: '<img src=x onerror=alert(1)>' },
    ]);
  });
});

describe('answerBlocks', () => {
  it('keeps paragraphs and turns bullet and numbered lines into lists', () => {
    expect(answerBlocks('Intro line.\n\n- First [1]\n- Second\n\n1. One\n2. Two\nAfter.')).toEqual([
      { kind: 'paragraph', text: 'Intro line.' },
      { kind: 'list', ordered: false, start: 1, items: ['First [1]', 'Second'] },
      { kind: 'list', ordered: true, start: 1, items: ['One', 'Two'] },
      { kind: 'paragraph', text: 'After.' },
    ]);
  });

  it('keeps the first number of a numbered list that does not start at 1', () => {
    expect(answerBlocks('3. Submit within 90 days\n4. Keep receipts')).toEqual([
      { kind: 'list', ordered: true, start: 3, items: ['Submit within 90 days', 'Keep receipts'] },
    ]);
  });

  it('joins wrapped lines of one paragraph', () => {
    expect(answerBlocks('A line\ncontinues here.')).toEqual([
      { kind: 'paragraph', text: 'A line continues here.' },
    ]);
  });
});

describe('answerForClipboard', () => {
  it('appends the sources so a copied answer stays checkable', () => {
    expect(
      answerForClipboard('Limit is 50,000. [1]', [{ number: 1, filename: 'policy.pdf', page: 2 }]),
    ).toBe('Limit is 50,000. [1]\n\nSources:\n[1] policy.pdf, page 2');
    expect(answerForClipboard('Not found.', [])).toBe('Not found.');
  });
});
