'use client';

import { FileUp, X } from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { ApiError, errorMessage } from '@/lib/api';
import { useUpload } from './hooks';

const MAX_BYTES = 25 * 1024 * 1024;

/**
 * Drag-and-drop or file-picker upload. Progress is real (XHR upload events); once the bytes
 * are sent the server still checks the PDF, shown as an indeterminate bar rather than a fake
 * percentage. Completion means "received": processing continues in the background.
 */
export function UploadPanel({ documentId, onDone }: { documentId?: string; onDone: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const controller = useRef<AbortController | null>(null);
  const upload = useUpload();
  const [progress, setProgress] = useState<number | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  // Closing the dialog cancels a transfer in progress. Once every byte is sent the server may
  // already be creating the document, so the request is left to finish (the list refreshes).
  const bytesSent = useRef(false);
  useEffect(
    () => () => {
      if (!bytesSent.current) controller.current?.abort();
    },
    [],
  );

  const start = (file: File | undefined) => {
    setLocalError(null);
    upload.reset();
    if (!file) return;
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      setLocalError('Only PDF files can be uploaded. Export the document as PDF and try again.');
      return;
    }
    if (file.size > MAX_BYTES) {
      setLocalError('This file is larger than 25 MB. Split or compress it and try again.');
      return;
    }
    controller.current = new AbortController();
    bytesSent.current = false;
    setFileName(file.name);
    setProgress(0);
    upload.mutate(
      {
        file,
        ...(documentId ? { documentId } : {}),
        onProgress: (fraction) => {
          if (fraction >= 1) bytesSent.current = true;
          setProgress(fraction);
        },
        signal: controller.current.signal,
      },
      {
        onSuccess: onDone,
        onSettled: () => {
          setProgress(null);
        },
      },
    );
  };

  const onDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragging(false);
    if (progress === null) start(event.dataTransfer.files[0]);
  };

  const uploading = progress !== null;
  const sent = progress !== null && progress >= 1;
  const percent = Math.round((progress ?? 0) * 100);
  const cancelled = upload.error instanceof DOMException && upload.error.name === 'AbortError';
  return (
    <div className="flex flex-col gap-3">
      <div
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={cn(
          'flex flex-col items-center gap-2 rounded-[var(--radius-panel)] border border-dashed px-6 py-8 text-center transition-colors',
          dragging ? 'border-accent bg-accent-soft' : 'border-border-strong bg-canvas',
        )}
      >
        <FileUp className="size-5 text-accent" aria-hidden="true" />
        <p className="text-sm font-medium text-ink">Drop a PDF here, or</p>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => input.current?.click()}
          disabled={uploading}
        >
          Choose a file
        </Button>
        <p className="text-xs text-muted">PDF with selectable text, up to 25 MB and 300 pages</p>
        <input
          ref={input}
          type="file"
          accept="application/pdf,.pdf"
          className="sr-only"
          tabIndex={-1}
          aria-label="PDF file"
          disabled={uploading}
          onChange={(event) => {
            start(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
      </div>
      {uploading ? (
        <div className="flex flex-col gap-1.5" aria-live="polite">
          <div className="flex items-center justify-between gap-3 text-[13px]">
            <span className="min-w-0 truncate text-ink">{fileName}</span>
            <span className="shrink-0 text-muted">
              {sent ? 'Checking the PDF…' : `${String(percent)}%`}
            </span>
          </div>
          <div
            className="h-1.5 overflow-hidden rounded-full bg-border"
            role="progressbar"
            aria-label="Upload progress"
            aria-valuemin={0}
            aria-valuemax={100}
            {...(sent ? {} : { 'aria-valuenow': percent })}
          >
            {sent ? (
              <div className="animate-indeterminate h-full w-2/5 rounded-full bg-accent" />
            ) : (
              <div
                className="h-full bg-accent transition-[width]"
                style={{ width: `${String(percent)}%` }}
              />
            )}
          </div>
          {!sent ? (
            <div className="flex justify-end">
              <Button variant="ghost" size="sm" onClick={() => controller.current?.abort()}>
                <X className="size-3.5" aria-hidden="true" />
                Cancel upload
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
      {localError ? <Alert>{localError}</Alert> : null}
      {upload.isError && !cancelled ? (
        <Alert
          // The server has no AI provider configured: a setup problem, not a bad file.
          {...(upload.error instanceof ApiError && upload.error.code === 'PROVIDER_UNAVAILABLE'
            ? { title: 'Document processing is not available' }
            : {})}
        >
          {errorMessage(upload.error)}
        </Alert>
      ) : null}
      {cancelled ? <Alert tone="neutral">Upload cancelled. Nothing was saved.</Alert> : null}
    </div>
  );
}
