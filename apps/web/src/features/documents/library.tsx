'use client';

import type { Document } from '@doclens/contracts';
import {
  Eye,
  FileText,
  MessageSquarePlus,
  MoreHorizontal,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  Undo2,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { PageBody, PageHeader } from '@/components/layout/page-header';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { DropdownMenu, MenuItem, MenuSeparator } from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage } from '@/lib/api';
import { useToast } from '@/lib/toast';
import { DeleteDialog, PreviewDialog, ReplaceDialog, UploadDialog } from './document-dialogs';
import {
  documentPhase,
  isAnswerable,
  formatBytes,
  formatDate,
  visibleVersion,
  warningSentence,
} from './format';
import { useDiscardPending, useDocumentPages, useLastActionError, useRetry } from './hooks';
import { StatusBadge } from './status-badge';

type DialogState = { kind: 'replace' | 'delete' | 'preview'; doc: Document } | null;
type Filter = 'all' | 'ready' | 'processing' | 'attention';

const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'ready', label: 'Ready' },
  { value: 'processing', label: 'Processing' },
  { value: 'attention', label: 'Needs attention' },
];

function matchesFilter(doc: Document, filter: Filter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'ready':
      return isAnswerable(doc); // includes documents still answering from their previous version
    case 'processing':
      return doc.status === 'processing' || doc.status === 'replacing';
    case 'attention':
      return doc.status === 'failed' || doc.status === 'replace_failed';
  }
}

/** One line explaining where the document is in its lifecycle, with the follow-up actions. */
function LifecycleNote({ doc }: { doc: Document }) {
  const retry = useRetry();
  const discard = useDiscardPending();
  const toast = useToast();
  const phase = documentPhase(doc);
  const retryButton = (
    <Button
      size="sm"
      variant="secondary"
      pending={retry.isPending}
      onClick={() => retry.mutate(doc.id, { onSuccess: () => toast('Processing restarted') })}
    >
      <RefreshCw className="size-3.5" aria-hidden="true" />
      Retry
    </Button>
  );
  // Errors from these buttons and from the row menu both show here.
  const mutationError = useLastActionError(doc.id);
  const error = mutationError ? (
    <Alert className="mt-2">{errorMessage(mutationError)}</Alert>
  ) : null;

  switch (phase.kind) {
    case 'ready':
      return error;
    case 'initial-processing':
      return (
        <p className="text-[13px] text-muted">
          Reading and indexing. You can ask about it once it’s ready.
        </p>
      );
    case 'replacing':
      return (
        <p className="text-[13px] text-progress">
          Version {phase.pendingNo} is processing. Version {phase.activeNo} is still used for
          answers.
        </p>
      );
    case 'initial-failed':
      return (
        <>
          <Alert action={retryButton}>{phase.reason}</Alert>
          {error}
        </>
      );
    case 'replace-failed':
      return (
        <>
          <Alert
            action={
              <>
                {retryButton}
                <Button
                  size="sm"
                  variant="ghost"
                  pending={discard.isPending}
                  onClick={() =>
                    discard.mutate(doc.id, {
                      onSuccess: () => toast(`Discarded version ${String(phase.pendingNo)}`),
                    })
                  }
                >
                  Discard
                </Button>
              </>
            }
          >
            Version {phase.pendingNo} couldn’t be processed. {phase.reason} Version {phase.activeNo}{' '}
            is still available for questions.
          </Alert>
          {error}
        </>
      );
  }
}

function Warnings({ doc }: { doc: Document }) {
  const warnings = doc.activeVersion?.warnings ?? [];
  if (warnings.length === 0) return null;
  return (
    <details className="group text-[13px] text-muted">
      <summary className="w-fit cursor-pointer rounded text-progress hover:underline">
        {warnings.length === 1 ? '1 reading note' : `${String(warnings.length)} reading notes`}
      </summary>
      <ul className="mt-1.5 flex list-disc flex-col gap-0.5 pl-5">
        {warnings.map((w, i) => (
          <li key={`${w.code}-${String(w.page ?? i)}`}>{warningSentence(w)}</li>
        ))}
      </ul>
    </details>
  );
}

function RowActions({ doc, open }: { doc: Document; open: (d: DialogState) => void }) {
  const router = useRouter();
  const retry = useRetry();
  const discard = useDiscardPending();
  const toast = useToast();
  const phase = documentPhase(doc);
  const hasActive = doc.activeVersion !== null;
  return (
    <DropdownMenu
      label={`Actions for ${doc.title}`}
      trigger={
        <Button variant="ghost" size="icon" aria-label={`Actions for ${doc.title}`}>
          <MoreHorizontal className="size-4" aria-hidden="true" />
        </Button>
      }
    >
      <MenuItem icon={Eye} disabled={!hasActive} onSelect={() => open({ kind: 'preview', doc })}>
        Preview
      </MenuItem>
      <MenuItem
        icon={MessageSquarePlus}
        disabled={!hasActive}
        onSelect={() => router.push(`/conversations/new?documents=${doc.id}`)}
      >
        Start conversation
      </MenuItem>
      <MenuItem
        icon={Upload}
        disabled={!hasActive || doc.pendingVersion !== null}
        onSelect={() => open({ kind: 'replace', doc })}
      >
        Upload replacement
      </MenuItem>
      {phase.kind === 'initial-failed' || phase.kind === 'replace-failed' ? (
        <MenuItem
          icon={RefreshCw}
          onSelect={() => retry.mutate(doc.id, { onSuccess: () => toast('Processing restarted') })}
        >
          Retry processing
        </MenuItem>
      ) : null}
      {hasActive && doc.pendingVersion ? (
        <MenuItem
          icon={Undo2}
          onSelect={() =>
            discard.mutate(doc.id, { onSuccess: () => toast('Replacement discarded') })
          }
        >
          Discard pending replacement
        </MenuItem>
      ) : null}
      <MenuSeparator />
      <MenuItem icon={Trash2} danger onSelect={() => open({ kind: 'delete', doc })}>
        Delete document
      </MenuItem>
    </DropdownMenu>
  );
}

function VersionCell({ doc }: { doc: Document }) {
  return (
    <div className="flex flex-col text-[13px]">
      <span className="text-ink">
        {doc.activeVersion ? `v${String(doc.activeVersion.versionNo)}` : '—'}
      </span>
      {doc.pendingVersion ? (
        <span
          className={cn(doc.pendingVersion.status === 'failed' ? 'text-danger' : 'text-progress')}
        >
          v{doc.pendingVersion.versionNo}{' '}
          {doc.pendingVersion.status === 'failed' ? 'failed' : 'pending'}
        </span>
      ) : null}
    </div>
  );
}

function LibrarySkeleton() {
  return (
    <div
      className="flex flex-col gap-px overflow-hidden rounded-[var(--radius-panel)] border border-border bg-border"
      aria-busy="true"
    >
      <span className="sr-only" role="status">
        Loading documents
      </span>
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="flex items-center gap-4 bg-surface px-4 py-4">
          <Skeleton className="size-8 rounded-md" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-3.5 w-48" />
            <Skeleton className="h-3 w-32" />
          </div>
          <Skeleton className="hidden h-5 w-16 rounded-full sm:block" />
        </div>
      ))}
    </div>
  );
}

export function Library() {
  const pages = useDocumentPages();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [uploadOpen, setUploadOpen] = useState(false);
  const [dialog, setDialog] = useState<DialogState>(null);

  const loaded = useMemo(() => pages.data?.pages.flatMap((p) => p.documents) ?? [], [pages.data]);
  const usage = pages.data?.pages[0]?.usage;
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return loaded.filter(
      (d) =>
        matchesFilter(d, filter) &&
        (!needle ||
          d.title.toLowerCase().includes(needle) ||
          (visibleVersion(d)?.filename.toLowerCase().includes(needle) ?? false)),
    );
  }, [loaded, query, filter]);
  const partial = pages.hasNextPage;

  const uploadButton = (
    <Button onClick={() => setUploadOpen(true)}>
      <Upload className="size-4" aria-hidden="true" />
      Upload PDF
    </Button>
  );

  return (
    <PageBody>
      <PageHeader
        title="Documents"
        description={
          usage
            ? `${String(usage.documentCount)} of ${String(usage.documentLimit)} documents, ${formatBytes(usage.storedBytes)} of ${formatBytes(usage.storedBytesLimit)} storage used`
            : 'PDFs you can ask questions about.'
        }
        actions={uploadButton}
      />

      {pages.isPending ? (
        <LibrarySkeleton />
      ) : pages.isError ? (
        <Alert
          title="Your documents couldn’t be loaded"
          action={
            <Button size="sm" variant="secondary" onClick={() => void pages.refetch()}>
              Try again
            </Button>
          }
        >
          {errorMessage(pages.error)}
        </Alert>
      ) : loaded.length === 0 ? (
        <EmptyState icon={FileText} title="Add your first document" action={uploadButton}>
          Upload a PDF with selectable text. Once it’s processed you can ask questions and open the
          exact page each answer comes from.
        </EmptyState>
      ) : (
        <>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative w-full sm:max-w-xs">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted"
                aria-hidden="true"
              />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={partial ? 'Search loaded documents' : 'Search by name'}
                aria-label={
                  partial ? 'Search loaded documents by name' : 'Search documents by name'
                }
                className="h-9 w-full rounded-[var(--radius-control)] border border-border-strong bg-surface pr-3 pl-8 text-sm shadow-[var(--shadow-panel)]"
              />
            </div>
            <div
              role="group"
              aria-label="Filter by status"
              className="flex gap-1 overflow-x-auto rounded-[var(--radius-control)] bg-subtle p-0.5"
            >
              {FILTERS.map((f) => (
                <button
                  key={f.value}
                  type="button"
                  aria-pressed={filter === f.value}
                  onClick={() => setFilter(f.value)}
                  className={cn(
                    'h-7 rounded-md px-2.5 text-[13px] whitespace-nowrap',
                    filter === f.value
                      ? 'bg-surface font-medium text-ink shadow-[var(--shadow-panel)]'
                      : 'text-muted hover:text-ink',
                  )}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {filtered.length === 0 ? (
            <p className="rounded-[var(--radius-panel)] border border-border bg-surface px-4 py-8 text-center text-sm text-muted">
              No {partial ? 'loaded ' : ''}documents match these filters.
            </p>
          ) : null}

          {/* Desktop and tablet: table */}
          {filtered.length > 0 ? (
            <div className="hidden overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface shadow-[var(--shadow-panel)] md:block">
              <table className="w-full table-fixed text-left text-sm">
                <caption className="sr-only">Your documents</caption>
                <thead className="border-b border-border text-xs text-muted">
                  <tr>
                    <th scope="col" className="px-4 py-2.5 font-medium">
                      Name
                    </th>
                    <th scope="col" className="w-36 px-3 py-2.5 font-medium">
                      Status
                    </th>
                    <th scope="col" className="w-24 px-3 py-2.5 font-medium">
                      Version
                    </th>
                    <th scope="col" className="hidden w-16 px-3 py-2.5 font-medium lg:table-cell">
                      Pages
                    </th>
                    <th scope="col" className="hidden w-20 px-3 py-2.5 font-medium lg:table-cell">
                      Size
                    </th>
                    <th scope="col" className="hidden w-44 px-3 py-2.5 font-medium xl:table-cell">
                      Updated
                    </th>
                    <th scope="col" className="w-14 px-3 py-2.5">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((doc) => {
                    const version = visibleVersion(doc);
                    return (
                      <tr
                        key={doc.id}
                        className="border-b border-border align-top last:border-0 hover:bg-canvas/60"
                      >
                        <td className="px-4 py-3">
                          <div className="flex gap-3">
                            <FileText
                              className="mt-0.5 size-4 shrink-0 text-muted"
                              aria-hidden="true"
                            />
                            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                              <div className="min-w-0">
                                <p className="truncate font-medium text-ink">{doc.title}</p>
                                <p className="truncate text-[13px] text-muted">
                                  {version?.filename}
                                </p>
                              </div>
                              <LifecycleNote doc={doc} />
                              <Warnings doc={doc} />
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <StatusBadge status={doc.status} />
                        </td>
                        <td className="px-3 py-3">
                          <VersionCell doc={doc} />
                        </td>
                        <td className="hidden px-3 py-3 text-[13px] text-muted lg:table-cell">
                          {doc.activeVersion?.pageCount ?? '—'}
                        </td>
                        <td className="hidden px-3 py-3 text-[13px] whitespace-nowrap text-muted lg:table-cell">
                          {version ? formatBytes(version.byteSize) : '—'}
                        </td>
                        <td className="hidden px-3 py-3 text-[13px] whitespace-nowrap text-muted xl:table-cell">
                          {formatDate(doc.updatedAt)}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <RowActions doc={doc} open={setDialog} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}

          {/* Mobile: cards */}
          <ul className="flex flex-col gap-3 md:hidden" aria-label="Your documents">
            {filtered.map((doc) => {
              const version = visibleVersion(doc);
              return (
                <li
                  key={doc.id}
                  className="flex flex-col gap-2 rounded-[var(--radius-panel)] border border-border bg-surface p-4 shadow-[var(--shadow-panel)]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-ink">{doc.title}</p>
                      <p className="truncate text-[13px] text-muted">{version?.filename}</p>
                    </div>
                    <RowActions doc={doc} open={setDialog} />
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted">
                    <StatusBadge status={doc.status} />
                    {doc.activeVersion ? <span>v{doc.activeVersion.versionNo}</span> : null}
                    {doc.activeVersion?.pageCount ? (
                      <span>{doc.activeVersion.pageCount} pages</span>
                    ) : null}
                    {version ? <span>{formatBytes(version.byteSize)}</span> : null}
                    <span>Updated {formatDate(doc.updatedAt)}</span>
                  </div>
                  <LifecycleNote doc={doc} />
                  <Warnings doc={doc} />
                </li>
              );
            })}
          </ul>

          <div className="flex flex-col items-center gap-2">
            <p className="text-xs text-muted">
              Showing {loaded.length} of {usage?.documentCount ?? loaded.length}{' '}
              {(usage?.documentCount ?? loaded.length) === 1 ? 'document' : 'documents'}
            </p>
            {pages.hasNextPage ? (
              <Button
                variant="secondary"
                size="sm"
                pending={pages.isFetchingNextPage}
                onClick={() => void pages.fetchNextPage()}
              >
                Show more documents
              </Button>
            ) : null}
          </div>
        </>
      )}

      <UploadDialog open={uploadOpen} onOpenChange={setUploadOpen} />
      <ReplaceDialog
        doc={dialog?.kind === 'replace' ? dialog.doc : null}
        onClose={() => setDialog(null)}
      />
      <DeleteDialog
        doc={dialog?.kind === 'delete' ? dialog.doc : null}
        onClose={() => setDialog(null)}
      />
      <PreviewDialog
        doc={dialog?.kind === 'preview' ? dialog.doc : null}
        onClose={() => setDialog(null)}
      />
    </PageBody>
  );
}
