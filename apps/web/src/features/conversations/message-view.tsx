'use client';

import type { Citation, Message } from '@doclens/contracts';
import { Check, Copy, SearchX } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Logo } from '@/components/layout/logo';
import { Button } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { useToast } from '@/lib/toast';
import { answerBlocks, answerForClipboard, splitCitations } from './answer-text';

function CitationButton({
  citation,
  selected,
  onSelect,
}: {
  citation: Citation;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      aria-label={`Source ${String(citation.number)}: ${citation.filename}, page ${String(citation.page)}`}
      className={cn(
        'mx-0.5 inline-flex h-[18px] min-w-[18px] -translate-y-px items-center justify-center rounded-full px-1 align-middle text-[11px] font-semibold tabular-nums transition-colors',
        selected
          ? 'bg-accent text-white'
          : 'bg-accent-soft text-accent-ink hover:bg-accent hover:text-white',
      )}
    >
      {citation.number}
    </button>
  );
}

export function QuestionView({ content, footer }: { content: string; footer?: ReactNode }) {
  return (
    <div className="flex flex-col items-end gap-1.5">
      <p className="max-w-[85%] rounded-[var(--radius-panel)] rounded-br-sm bg-subtle px-3.5 py-2 text-sm leading-relaxed break-words whitespace-pre-wrap text-ink">
        {content}
      </p>
      {footer}
    </div>
  );
}

function AnswerFrame({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <article className="flex items-start gap-3" aria-label="Answer">
      <Logo withName={false} className="mt-0.5 [&_svg]:size-5" />
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        {children}
        {actions ? <div className="-ml-2 flex gap-1">{actions}</div> : null}
      </div>
    </article>
  );
}

function CopyButton({ text }: { text: string }) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="ghost"
      size="sm"
      className="text-muted"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(
          () => {
            setCopied(true);
            toast('Answer copied');
            setTimeout(() => setCopied(false), 2_000);
          },
          () => toast('Copy isn’t available in this browser'),
        );
      }}
    >
      {copied ? (
        <Check className="size-3.5" aria-hidden="true" />
      ) : (
        <Copy className="size-3.5" aria-hidden="true" />
      )}
      {copied ? 'Copied' : 'Copy'}
    </Button>
  );
}

/**
 * A validated answer. Text is rendered as plain text (React escapes it; no HTML, Markdown links
 * or images are interpreted, so nothing in an answer can fetch a URL); only [n] markers that
 * match a server-provided citation become buttons.
 */
export function AnswerView({
  message,
  selected,
  onSelect,
}: {
  message: Message;
  selected: Citation | null;
  onSelect: (citation: Citation) => void;
}) {
  if (message.status === 'insufficient_evidence') {
    return (
      <AnswerFrame>
        <div className="flex gap-3 rounded-[var(--radius-panel)] border border-border bg-surface px-4 py-3">
          <SearchX className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden="true" />
          <div>
            <p className="text-sm font-medium text-ink">Not found in the selected documents</p>
            <p className="mt-0.5 text-[13px] leading-relaxed text-muted">{message.content}</p>
            <p className="mt-1.5 text-[13px] text-muted">
              Try rephrasing, or include other documents.
            </p>
          </div>
        </div>
      </AnswerFrame>
    );
  }
  const byNumber = new Map(message.citations.map((c) => [c.number, c]));
  const available = new Set(byNumber.keys());
  // `selected` is only passed for this answer, so the number identifies the citation.
  const isSelected = (c: Citation) => selected?.number === c.number;
  const inline = (text: string) =>
    splitCitations(text, available).map((part, i) => {
      if (part.kind === 'text') return <span key={i}>{part.text}</span>;
      const citation = byNumber.get(part.number);
      return citation ? (
        <CitationButton
          key={i}
          citation={citation}
          selected={isSelected(citation)}
          onSelect={() => onSelect(citation)}
        />
      ) : null;
    });

  return (
    <AnswerFrame
      actions={<CopyButton text={answerForClipboard(message.content, message.citations)} />}
    >
      <div className="flex flex-col gap-3 text-[15px] leading-7 text-ink">
        {answerBlocks(message.content).map((block, i) =>
          block.kind === 'paragraph' ? (
            <p key={i} className="break-words">
              {inline(block.text)}
            </p>
          ) : block.ordered ? (
            <ol key={i} start={block.start} className="flex list-decimal flex-col gap-1 pl-5">
              {block.items.map((item, j) => (
                <li key={j}>{inline(item)}</li>
              ))}
            </ol>
          ) : (
            <ul key={i} className="flex list-disc flex-col gap-1 pl-5">
              {block.items.map((item, j) => (
                <li key={j}>{inline(item)}</li>
              ))}
            </ul>
          ),
        )}
      </div>
      {message.citations.length > 0 ? (
        <ol className="flex max-w-xl flex-col gap-1.5" aria-label="Sources">
          {message.citations.map((citation) => (
            <li key={citation.number}>
              <button
                type="button"
                onClick={() => onSelect(citation)}
                aria-pressed={isSelected(citation)}
                className={cn(
                  'flex w-full items-start gap-2 rounded-[var(--radius-control)] border px-2.5 py-2 text-left text-[13px] transition-colors',
                  isSelected(citation)
                    ? 'border-accent/40 bg-accent-soft'
                    : 'border-border bg-surface hover:border-border-strong',
                )}
              >
                <span className="mt-px flex size-[18px] shrink-0 items-center justify-center rounded-full bg-accent-soft text-[11px] font-semibold text-accent-ink tabular-nums">
                  {citation.number}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex gap-1.5">
                    <span className="truncate font-medium text-ink">{citation.filename}</span>
                    <span className="shrink-0 text-muted">p. {citation.page}</span>
                  </span>
                  <span className="line-clamp-2 text-muted">{citation.excerpt}</span>
                </span>
              </button>
            </li>
          ))}
        </ol>
      ) : null}
    </AnswerFrame>
  );
}
