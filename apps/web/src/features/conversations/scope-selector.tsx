'use client';

import type { Document } from '@doclens/contracts';
import { FileText, Files, Search } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { Dialog } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { STATUS_LABEL, isAnswerable } from '../documents/format';
import { useAllDocuments } from '../documents/hooks';
import { DOCUMENTS_PER_QUESTION_MAX } from '@doclens/contracts';

/** Selected ids that are still answerable (deleted or no-longer-ready documents drop out). */
export function useScopeDocuments(selected: readonly string[]): {
  documents: Document[];
  loaded: boolean;
} {
  const all = useAllDocuments();
  const ready = (all.data?.documents ?? []).filter(isAnswerable);
  return {
    documents: selected.flatMap((id) => ready.filter((d) => d.id === id)),
    loaded: all.data !== undefined,
  };
}

/**
 * Picks the documents a question searches. The scope is explicit and sent as-is: the server
 * never widens it. Only documents with an active, fully processed version can be selected.
 */
export function ScopeDialog({
  open,
  onOpenChange,
  selected,
  onChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  selected: readonly string[];
  onChange: (ids: string[]) => void;
}) {
  const documents = useAllDocuments();
  const [query, setQuery] = useState('');
  const all = documents.data?.documents ?? [];
  const ready = all.filter(isAnswerable);
  const valid = selected.filter((id) => ready.some((d) => d.id === id));
  const needle = query.trim().toLowerCase();
  const shown = needle ? all.filter((d) => d.title.toLowerCase().includes(needle)) : all;
  const full = valid.length >= DOCUMENTS_PER_QUESTION_MAX;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title="Documents to search"
      description="Answers use only the documents you select. Documents still processing can be selected once they’re ready."
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onChange(ready.slice(0, DOCUMENTS_PER_QUESTION_MAX).map((d) => d.id))}
            disabled={ready.length === 0}
          >
            Select all ready
          </Button>
          <div className="flex items-center gap-3">
            <span className="text-[13px] text-muted">{valid.length} selected</span>
            <Button size="sm" onClick={() => onOpenChange(false)}>
              Done
            </Button>
          </div>
        </div>
      }
    >
      {documents.isPending ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
        </div>
      ) : all.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted">
          You have no documents yet.{' '}
          <Link href="/documents" className="font-medium text-accent-ink hover:underline">
            Upload a PDF
          </Link>{' '}
          to start.
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {all.length > 6 ? (
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted"
                aria-hidden="true"
              />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Search documents"
                placeholder="Search documents"
                className="h-9 w-full rounded-[var(--radius-control)] border border-border-strong pr-3 pl-8 text-sm"
              />
            </div>
          ) : null}
          <fieldset className="flex flex-col gap-0.5">
            <legend className="sr-only">Documents</legend>
            {shown.map((doc) => {
              const enabled = isAnswerable(doc);
              const checked = valid.includes(doc.id);
              return (
                <label
                  key={doc.id}
                  className={cn(
                    'flex items-center gap-3 rounded-[var(--radius-control)] px-2 py-2',
                    enabled ? 'cursor-pointer hover:bg-subtle' : 'cursor-not-allowed opacity-60',
                  )}
                >
                  <input
                    type="checkbox"
                    className="size-4 accent-[var(--color-accent)]"
                    disabled={!enabled || (full && !checked)}
                    checked={checked}
                    onChange={() =>
                      onChange(checked ? valid.filter((id) => id !== doc.id) : [...valid, doc.id])
                    }
                  />
                  <FileText className="size-4 shrink-0 text-muted" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate text-sm text-ink">{doc.title}</span>
                  {!enabled ? (
                    <span className="text-xs text-muted">{STATUS_LABEL[doc.status]}</span>
                  ) : null}
                  {enabled && doc.activeVersion ? (
                    <span className="text-xs text-muted">v{doc.activeVersion.versionNo}</span>
                  ) : null}
                </label>
              );
            })}
          </fieldset>
          {full ? (
            <p className="text-[13px] text-muted">
              Up to {DOCUMENTS_PER_QUESTION_MAX} documents per question.
            </p>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}

/** Always-visible indicator of what the next question will search, with a change action. */
export function ScopeBar({
  selected,
  onChange,
}: {
  selected: readonly string[];
  onChange: (ids: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const { documents } = useScopeDocuments(selected);
  const names = documents.map((d) => d.title);
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="shrink-0 text-xs text-muted">Searching</span>
      <ul className="flex min-w-0 flex-1 gap-1 overflow-hidden" aria-label="Documents in scope">
        {documents.length === 0 ? (
          <li className="text-xs text-muted">no documents selected</li>
        ) : null}
        {documents.slice(0, 3).map((d) => (
          <li
            key={d.id}
            className="flex max-w-40 shrink-0 items-center gap-1 rounded-md border border-border bg-surface px-1.5 py-0.5 text-xs text-ink"
          >
            <FileText className="size-3 shrink-0 text-muted" aria-hidden="true" />
            <span className="truncate">{d.title}</span>
          </li>
        ))}
        {documents.length > 3 ? (
          <li className="shrink-0 text-xs text-muted">+{documents.length - 3} more</li>
        ) : null}
      </ul>
      <Button
        variant="ghost"
        size="sm"
        className="shrink-0"
        onClick={() => setOpen(true)}
        aria-label={`Documents in scope: ${names.length === 0 ? 'none selected' : names.join(', ')}. Change.`}
      >
        <Files className="size-3.5" aria-hidden="true" />
        {documents.length === 0 ? 'Choose' : 'Change'}
      </Button>
      <ScopeDialog open={open} onOpenChange={setOpen} selected={selected} onChange={onChange} />
    </div>
  );
}
