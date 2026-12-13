'use client';

import type { Document } from '@doclens/contracts';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { errorMessage } from '@/lib/api';
import { useToast } from '@/lib/toast';
import { PdfViewer } from '../evidence/pdf-viewer';
import { useDeleteDocument } from './hooks';
import { UploadPanel } from './upload-panel';

const closeHandler = (onClose: () => void) => (open: boolean) => {
  if (!open) onClose();
};

export function UploadDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const toast = useToast();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Upload a document"
      description="DocLens reads and indexes the PDF in the background. You can ask about it once it shows Ready."
    >
      <UploadPanel
        onDone={() => {
          onOpenChange(false);
          toast('Upload received. Processing has started.');
        }}
      />
    </Dialog>
  );
}

export function ReplaceDialog({ doc, onClose }: { doc: Document | null; onClose: () => void }) {
  const toast = useToast();
  const activeNo = doc?.activeVersion?.versionNo ?? 1;
  return (
    <Dialog
      open={doc !== null}
      onOpenChange={closeHandler(onClose)}
      size="lg"
      title={`Upload a replacement for ${doc?.title ?? 'this document'}`}
      description={
        <ul className="flex list-disc flex-col gap-1 pl-4">
          <li>Version {activeNo} keeps answering questions while the new file is processed.</li>
          <li>
            When the new version is ready it replaces version {activeNo}, the old content is
            removed, and{' '}
            <strong className="font-medium text-ink">
              conversations that used this document are deleted
            </strong>
            , because their answers and sources may no longer match.
          </li>
          <li>If processing fails, version {activeNo} stays active and nothing is deleted.</li>
        </ul>
      }
    >
      {doc ? (
        <UploadPanel
          documentId={doc.id}
          onDone={() => {
            onClose();
            toast('Replacement received. The current version stays active until it is ready.');
          }}
        />
      ) : null}
    </Dialog>
  );
}

export function DeleteDialog({ doc, onClose }: { doc: Document | null; onClose: () => void }) {
  const remove = useDeleteDocument();
  const toast = useToast();
  return (
    <Dialog
      open={doc !== null}
      onOpenChange={(open) => {
        if (!open) {
          remove.reset();
          onClose();
        }
      }}
      title={`Delete ${doc?.title ?? 'document'}?`}
      description={
        <>
          <p>
            This permanently removes the PDF, every version, its extracted text and search index,
            and <strong className="font-medium text-ink">every conversation that used it</strong>.
            It can’t be undone.
          </p>
          <p className="mt-2">
            Copies in database backups and passages already sent to the AI provider are outside
            DocLens’s control.
          </p>
        </>
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            pending={remove.isPending}
            onClick={() => {
              if (!doc) return;
              remove.mutate(doc.id, {
                onSuccess: () => {
                  onClose();
                  toast(`Deleted ${doc.title}`);
                },
              });
            }}
          >
            Delete document
          </Button>
        </>
      }
    >
      {remove.isError ? <Alert>{errorMessage(remove.error)}</Alert> : null}
    </Dialog>
  );
}

export function PreviewDialog({ doc, onClose }: { doc: Document | null; onClose: () => void }) {
  const active = doc?.activeVersion;
  return (
    <Dialog
      size="xl"
      open={doc !== null}
      onOpenChange={closeHandler(onClose)}
      title={doc?.title ?? 'Preview'}
      description={active ? `${active.filename}, version ${String(active.versionNo)}` : undefined}
    >
      {doc && active ? <PdfViewer documentId={doc.id} versionId={active.id} page={1} /> : null}
    </Dialog>
  );
}
