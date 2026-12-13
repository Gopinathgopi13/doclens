'use client';

import type { Conversation } from '@doclens/contracts';
import { useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { errorMessage } from '@/lib/api';
import { useToast } from '@/lib/toast';
import { useDeleteConversation, useRenameConversation } from './hooks';

export const conversationTitle = (c: Pick<Conversation, 'title'>) =>
  c.title ?? 'Untitled conversation';

export function RenameConversationDialog({
  conversation,
  onClose,
}: {
  conversation: Conversation | null;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={conversation !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Rename conversation"
    >
      {/* Mounted per opening, so an abandoned edit or old error never reappears. */}
      {conversation ? <RenameForm conversation={conversation} onClose={onClose} /> : null}
    </Dialog>
  );
}

function RenameForm({
  conversation,
  onClose,
}: {
  conversation: Conversation;
  onClose: () => void;
}) {
  const rename = useRenameConversation();
  const toast = useToast();
  const [title, setTitle] = useState(conversation.title ?? '');
  const trimmed = title.trim();
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!trimmed) return;
        rename.mutate(
          { id: conversation.id, title: trimmed },
          {
            onSuccess: () => {
              onClose();
              toast('Conversation renamed');
            },
          },
        );
      }}
      className="flex flex-col gap-3 pb-3"
    >
      <Field
        label="Name"
        value={title}
        maxLength={200}
        autoFocus
        onChange={(e) => setTitle(e.target.value)}
        error={title.length > 0 && !trimmed ? 'Enter a name.' : undefined}
      />
      {rename.isError ? <Alert>{errorMessage(rename.error)}</Alert> : null}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" pending={rename.isPending} disabled={!trimmed}>
          Save
        </Button>
      </div>
    </form>
  );
}

export function DeleteConversationDialog({
  conversation,
  onClose,
  onDeleted,
}: {
  conversation: Conversation | null;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const remove = useDeleteConversation();
  const toast = useToast();
  return (
    <Dialog
      open={conversation !== null}
      onOpenChange={(open) => {
        if (!open) {
          remove.reset();
          onClose();
        }
      }}
      title="Delete this conversation?"
      description={`“${conversation ? conversationTitle(conversation) : ''}” and its questions, answers and sources are removed permanently. Your documents are not affected.`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            pending={remove.isPending}
            onClick={() => {
              if (!conversation) return;
              remove.mutate(conversation.id, {
                onSuccess: () => {
                  onClose();
                  toast('Conversation deleted');
                  onDeleted?.();
                },
              });
            }}
          >
            Delete conversation
          </Button>
        </>
      }
    >
      {remove.isError ? <Alert>{errorMessage(remove.error)}</Alert> : null}
    </Dialog>
  );
}
