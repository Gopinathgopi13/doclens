'use client';

import type { Citation } from '@doclens/contracts';
import { BookOpen, FileText } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useAllDocuments } from '../documents/hooks';
import { PdfViewer } from './pdf-viewer';

/**
 * The source of one citation, exactly as the server resolved it from the stored chunk: file,
 * version, page and verbatim excerpt. Nothing here is model-written. No confidence score is
 * shown, because the system does not compute a meaningful one.
 */
export function EvidenceInspector({ citation }: { citation: Citation | null }) {
  const documents = useAllDocuments({ poll: false });
  const [openFor, setOpenFor] = useState<Citation | null>(null);
  const showPage = openFor !== null && openFor === citation;

  if (!citation) {
    return (
      <div className="flex flex-col items-center gap-2 px-6 py-12 text-center text-[13px] text-muted">
        <BookOpen className="size-5" aria-hidden="true" />
        <p>Select a numbered source in an answer to see the exact passage and open its page.</p>
      </div>
    );
  }

  const doc = documents.data?.documents.find((d) => d.id === citation.documentId);
  const current = doc?.activeVersion?.id === citation.versionId ? doc.activeVersion : null;
  const versionText = current
    ? `Version ${String(current.versionNo)}`
    : documents.data
      ? 'A version that is no longer active'
      : null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-subtle">
          <FileText className="size-4 text-muted" aria-hidden="true" />
        </span>
        <dl className="min-w-0 text-[13px]">
          <dt className="sr-only">Document</dt>
          <dd className="font-medium break-words text-ink">{doc?.title ?? citation.filename}</dd>
          <dt className="sr-only">File</dt>
          <dd className="break-words text-muted">{citation.filename}</dd>
          <dt className="sr-only">Version and page</dt>
          <dd className="text-muted">
            {versionText ? `${versionText}, ` : ''}page {citation.page}
          </dd>
        </dl>
      </div>
      <figure className="rounded-[var(--radius-control)] border-l-2 border-accent bg-subtle px-4 py-3">
        <figcaption className="mb-1.5 text-xs font-medium text-muted">
          Exact text from page {citation.page}
        </figcaption>
        <blockquote className="text-sm leading-relaxed break-words whitespace-pre-wrap text-ink">
          {citation.excerpt}
        </blockquote>
      </figure>
      {showPage ? (
        <PdfViewer
          documentId={citation.documentId}
          versionId={citation.versionId}
          page={citation.page}
        />
      ) : (
        <Button variant="secondary" onClick={() => setOpenFor(citation)}>
          Open page {citation.page}
        </Button>
      )}
    </div>
  );
}
