'use client';

import { ChevronLeft, ChevronRight, LocateFixed, Minus, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type * as PdfJs from 'pdfjs-dist';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { toApiError } from '@/lib/api';

type PdfDocument = Awaited<ReturnType<typeof PdfJs.getDocument>['promise']>;

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

/**
 * Authenticated PDF viewer. Bytes are fetched same-origin with the session cookie (there is no
 * public PDF URL) and handed to PDF.js as an in-memory array: no object URL, no browser cache
 * (no-store), nothing persisted; unmounting destroys the document and frees its memory.
 * Passing `versionId` makes the server refuse (409) when that version is no longer active, so a
 * stale citation can never open the wrong content. PDF.js only renders here: no scripting, forms
 * or annotation links run. Exact highlights are not drawn: the backend has no reliable bounding
 * boxes, so the viewer opens the cited page and the excerpt is shown beside it.
 */
interface PdfViewerProps {
  documentId: string;
  versionId?: string;
  /** The page to show; changing it navigates there. */
  page: number;
}

/** A new document or version gets a fresh viewer (and the old one's memory is released). */
export function PdfViewer(props: PdfViewerProps) {
  return <PdfViewerInner key={`${props.documentId}:${props.versionId ?? ''}`} {...props} />;
}

function PdfViewerInner({ documentId, versionId, page: targetPage }: PdfViewerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [pdf, setPdf] = useState<PdfDocument | null>(null);
  const [page, setPage] = useState(targetPage);
  const [zoom, setZoom] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [rendering, setRendering] = useState(true);
  const [lastTarget, setLastTarget] = useState(targetPage);
  if (targetPage !== lastTarget) {
    setLastTarget(targetPage);
    setPage(targetPage);
  }

  useEffect(() => {
    const controller = new AbortController();
    let task: { destroy: () => Promise<void> } | null = null;
    (async () => {
      const query = versionId ? `?versionId=${encodeURIComponent(versionId)}` : '';
      const response = await fetch(`/api/v1/documents/${documentId}/preview${query}`, {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!response.ok) {
        const apiError = await toApiError(response);
        setError(
          apiError.code === 'VERSION_CONFLICT' || apiError.code === 'NOT_FOUND'
            ? 'This source came from a version that has since been replaced or deleted, so its page can’t be shown. Ask again to get sources from the current version.'
            : apiError.message,
        );
        return;
      }
      const data = new Uint8Array(await response.arrayBuffer());
      const pdfjs = await import('pdfjs-dist');
      pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
      const loading = pdfjs.getDocument({ data, enableXfa: false });
      task = loading;
      const loaded = await loading.promise;
      if (!controller.signal.aborted) setPdf(loaded);
    })().catch((caught: unknown) => {
      if ((caught as { name?: string }).name !== 'AbortError')
        setError('The PDF could not be displayed. Try again.');
    });
    return () => {
      controller.abort();
      void task?.destroy();
    };
  }, [documentId, versionId]);

  const pageCount = pdf?.numPages ?? 0;
  const current = pdf ? Math.min(Math.max(1, page), pageCount) : page;

  useEffect(() => {
    if (!pdf || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const run = { cancelled: false };
    let task: { cancel: () => void; promise: Promise<void> } | null = null;
    setRendering(true);
    (async () => {
      const pdfPage = await pdf.getPage(current);
      const width = Math.max(240, (frameRef.current?.clientWidth ?? 600) - 2);
      const base = pdfPage.getViewport({ scale: 1 });
      const scale = (width / base.width) * zoom;
      const ratio = Math.max(1, window.devicePixelRatio);
      const viewport = pdfPage.getViewport({ scale: scale * ratio });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = `${String(Math.floor(viewport.width / ratio))}px`;
      canvas.style.height = `${String(Math.floor(viewport.height / ratio))}px`;
      task = pdfPage.render({ canvas, viewport });
      await task.promise;
      if (!run.cancelled) setRendering(false);
    })().catch(() => {
      if (!run.cancelled) setRendering(false);
    });
    return () => {
      run.cancelled = true;
      task?.cancel();
    };
  }, [pdf, current, zoom]);

  if (error) return <Alert>{error}</Alert>;

  const zoomIndex = ZOOM_STEPS.indexOf(zoom as (typeof ZOOM_STEPS)[number]);
  return (
    <div className="flex flex-col gap-2">
      <div
        className="flex flex-wrap items-center justify-between gap-2"
        role="toolbar"
        aria-label="Page controls"
      >
        <div className="flex items-center gap-1">
          <Button
            variant="secondary"
            size="icon"
            onClick={() => setPage(current - 1)}
            disabled={!pdf || current <= 1}
            aria-label="Previous page"
          >
            <ChevronLeft className="size-4" aria-hidden="true" />
          </Button>
          <p className="min-w-24 text-center text-[13px] text-ink tabular-nums" aria-live="polite">
            {pdf ? `Page ${String(current)} of ${String(pageCount)}` : 'Loading…'}
          </p>
          <Button
            variant="secondary"
            size="icon"
            onClick={() => setPage(current + 1)}
            disabled={!pdf || current >= pageCount}
            aria-label="Next page"
          >
            <ChevronRight className="size-4" aria-hidden="true" />
          </Button>
        </div>
        <div className="flex items-center gap-1">
          {pdf && current !== targetPage ? (
            <Button variant="ghost" size="sm" onClick={() => setPage(targetPage)}>
              <LocateFixed className="size-3.5" aria-hidden="true" />
              Page {targetPage}
            </Button>
          ) : null}
          <Button
            variant="secondary"
            size="icon"
            onClick={() => setZoom(ZOOM_STEPS[zoomIndex - 1] ?? zoom)}
            disabled={!pdf || zoomIndex <= 0}
            aria-label="Zoom out"
          >
            <Minus className="size-4" aria-hidden="true" />
          </Button>
          <button
            type="button"
            onClick={() => setZoom(1)}
            className="h-8 min-w-12 rounded-md px-1 text-[13px] text-ink tabular-nums hover:bg-ink/5"
            aria-label={`Zoom ${String(Math.round(zoom * 100))} percent. Reset to fit width`}
          >
            {Math.round(zoom * 100)}%
          </button>
          <Button
            variant="secondary"
            size="icon"
            onClick={() => setZoom(ZOOM_STEPS[zoomIndex + 1] ?? zoom)}
            disabled={!pdf || zoomIndex >= ZOOM_STEPS.length - 1}
            aria-label="Zoom in"
          >
            <Plus className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </div>
      <div
        ref={frameRef}
        className="relative max-h-[70dvh] min-h-72 overflow-auto rounded-[var(--radius-control)] border border-border bg-subtle"
      >
        {!pdf ? (
          <div className="flex flex-col gap-3 p-6" aria-hidden="true">
            <Skeleton className="h-3 w-3/4" />
            <Skeleton className="h-3 w-2/3" />
            <Skeleton className="h-3 w-5/6" />
          </div>
        ) : null}
        {pdf && rendering ? (
          <div className="absolute inset-0 z-10 flex items-center justify-center">
            <Spinner label="Rendering page" />
          </div>
        ) : null}
        <canvas
          ref={canvasRef}
          className={pdf ? 'mx-auto block bg-white' : 'hidden'}
          role="img"
          aria-label={`Page ${String(current)} of the original PDF`}
        />
      </div>
    </div>
  );
}
