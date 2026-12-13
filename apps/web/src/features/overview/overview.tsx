'use client';

import { FileText, MessageSquare, Upload } from 'lucide-react';
import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { PageBody, PageHeader } from '@/components/layout/page-header';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage } from '@/lib/api';
import { UploadDialog } from '../documents/document-dialogs';
import { formatBytes, formatDate } from '../documents/format';
import { useAllDocuments } from '../documents/hooks';
import { StatusBadge } from '../documents/status-badge';
import { conversationTitle } from '../conversations/conversation-dialogs';
import { NewConversationLink } from '../conversations/conversation-list';
import { useConversationPages } from '../conversations/hooks';

function Stat({ label, value, note }: { label: string; value: ReactNode; note?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 bg-surface px-4 py-3.5">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="text-lg font-semibold tracking-tight text-ink tabular-nums">{value}</dd>
      {note ? <dd className="text-xs text-muted">{note}</dd> : null}
    </div>
  );
}

function Panel({ title, href, children }: { title: string; href: string; children: ReactNode }) {
  return (
    <section
      className="flex min-w-0 flex-col rounded-[var(--radius-panel)] border border-border bg-surface shadow-[var(--shadow-panel)]"
      aria-label={title}
    >
      <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
        <h2 className="text-[13px] font-semibold text-ink">{title}</h2>
        <Link href={href} className="text-xs font-medium text-accent-ink hover:underline">
          View all
        </Link>
      </div>
      {children}
    </section>
  );
}

/** First-run guide: the three steps really are a sequence. */
function FirstRun({ onUpload }: { onUpload: () => void }) {
  const steps = [
    ['Upload a PDF', 'Any PDF with selectable text, up to 25 MB.'],
    ['Wait for Ready', 'DocLens reads and indexes it in the background, usually within a minute.'],
    ['Ask a question', 'Answers cite the exact passages and pages they come from.'],
  ] as const;
  return (
    <section
      className="rounded-[var(--radius-panel)] border border-border bg-surface p-6 shadow-[var(--shadow-panel)]"
      aria-label="Get started"
    >
      <h2 className="text-[15px] font-semibold text-ink">Get started</h2>
      <ol className="mt-4 grid gap-4 sm:grid-cols-3">
        {steps.map(([title, text], i) => (
          <li key={title} className="flex gap-3">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-xs font-semibold text-accent-ink">
              {i + 1}
            </span>
            <div>
              <p className="text-sm font-medium text-ink">{title}</p>
              <p className="mt-0.5 text-[13px] text-muted">{text}</p>
            </div>
          </li>
        ))}
      </ol>
      <Button className="mt-6" onClick={onUpload}>
        <Upload className="size-4" aria-hidden="true" />
        Upload PDF
      </Button>
    </section>
  );
}

export function Overview() {
  const documents = useAllDocuments();
  const conversations = useConversationPages();
  const [uploadOpen, setUploadOpen] = useState(false);
  const all = documents.data?.documents ?? [];
  const usage = documents.data?.usage;
  const ready = all.filter(
    (d) => d.status === 'ready' || d.status === 'replacing' || d.status === 'replace_failed',
  ).length;
  const processing = all.filter(
    (d) => d.status === 'processing' || d.status === 'replacing',
  ).length;
  const failed = all.filter((d) => d.status === 'failed' || d.status === 'replace_failed').length;
  const recentDocs = [...all].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 5);
  const recentConversations = conversations.data?.pages[0]?.conversations.slice(0, 5) ?? [];

  return (
    <PageBody>
      <PageHeader
        title="Overview"
        actions={
          all.length === 0 ? undefined : (
            <>
              <Button variant="secondary" onClick={() => setUploadOpen(true)}>
                <Upload className="size-4" aria-hidden="true" />
                Upload PDF
              </Button>
              <NewConversationLink />
            </>
          )
        }
      />
      {documents.isPending ? (
        <div
          className="grid gap-px overflow-hidden rounded-[var(--radius-panel)] border border-border bg-border sm:grid-cols-4"
          aria-busy="true"
        >
          <span className="sr-only" role="status">
            Loading overview
          </span>
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="flex flex-col gap-2 bg-surface px-4 py-4">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-5 w-12" />
            </div>
          ))}
        </div>
      ) : documents.isError ? (
        <Alert
          title="Your overview couldn’t be loaded"
          action={
            <Button size="sm" variant="secondary" onClick={() => void documents.refetch()}>
              Try again
            </Button>
          }
        >
          {errorMessage(documents.error)}
        </Alert>
      ) : all.length === 0 ? (
        <FirstRun onUpload={() => setUploadOpen(true)} />
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-[var(--radius-panel)] border border-border bg-border shadow-[var(--shadow-panel)] lg:grid-cols-4">
            <Stat
              label="Documents"
              value={usage?.documentCount ?? all.length}
              note={usage ? `of ${String(usage.documentLimit)} allowed` : null}
            />
            <Stat label="Ready to ask" value={ready} note="Have an active version" />
            <Stat
              label="Processing"
              value={processing}
              note={failed > 0 ? `${String(failed)} need attention` : 'None need attention'}
            />
            <Stat
              label="Storage"
              value={usage ? formatBytes(usage.storedBytes) : '—'}
              note={
                usage ? (
                  <span className="flex flex-col gap-1">
                    of {formatBytes(usage.storedBytesLimit)}
                    <span
                      className="block h-1 overflow-hidden rounded-full bg-border"
                      aria-hidden="true"
                    >
                      <span
                        className="block h-full bg-accent"
                        style={{
                          width: `${String(Math.min(100, (usage.storedBytes / usage.storedBytesLimit) * 100))}%`,
                        }}
                      />
                    </span>
                  </span>
                ) : null
              }
            />
          </dl>
          <div className="grid gap-6 lg:grid-cols-2">
            <Panel title="Recent documents" href="/documents">
              <ul className="divide-y divide-border">
                {recentDocs.map((d) => (
                  <li key={d.id} className="flex items-center gap-3 px-4 py-2.5">
                    <FileText className="size-4 shrink-0 text-muted" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate text-sm text-ink">{d.title}</span>
                    <StatusBadge status={d.status} />
                  </li>
                ))}
              </ul>
            </Panel>
            <Panel title="Recent conversations" href="/conversations">
              {conversations.isPending ? (
                <div className="flex flex-col gap-2 p-4">
                  <Skeleton className="h-4" />
                  <Skeleton className="h-4" />
                </div>
              ) : recentConversations.length === 0 ? (
                <p className="px-4 py-6 text-center text-[13px] text-muted">
                  No conversations yet.{' '}
                  <Link
                    href="/conversations/new"
                    className="font-medium text-accent-ink hover:underline"
                  >
                    Ask your first question
                  </Link>
                </p>
              ) : (
                <ul className="divide-y divide-border">
                  {recentConversations.map((c) => (
                    <li key={c.id}>
                      <Link
                        href={`/conversations/${c.id}`}
                        className="flex items-center gap-3 px-4 py-2.5 hover:bg-canvas/60"
                      >
                        <MessageSquare className="size-4 shrink-0 text-muted" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate text-sm text-ink">
                          {conversationTitle(c)}
                        </span>
                        <span className="hidden shrink-0 text-xs text-muted sm:inline">
                          {formatDate(c.updatedAt)}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>
        </>
      )}
      <UploadDialog open={uploadOpen} onOpenChange={setUploadOpen} />
    </PageBody>
  );
}
