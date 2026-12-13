'use client';

import type { Conversation } from '@doclens/contracts';
import { MessageSquare, MessageSquarePlus, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { PageBody, PageHeader } from '@/components/layout/page-header';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DropdownMenu, MenuItem, MenuSeparator } from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage } from '@/lib/api';
import { formatDate } from '../documents/format';
import {
  conversationTitle,
  DeleteConversationDialog,
  RenameConversationDialog,
} from './conversation-dialogs';
import { useConversationPages } from './hooks';

export function NewConversationLink({
  variant = 'primary',
}: {
  variant?: 'primary' | 'secondary';
}) {
  return (
    <Link
      href="/conversations/new"
      className={
        variant === 'primary'
          ? 'inline-flex h-9 items-center gap-2 rounded-[var(--radius-control)] bg-accent px-3.5 text-sm font-medium text-white shadow-[var(--shadow-panel)] hover:bg-accent-ink'
          : 'inline-flex h-9 items-center gap-2 rounded-[var(--radius-control)] border border-border-strong bg-surface px-3.5 text-sm font-medium text-ink shadow-[var(--shadow-panel)] hover:bg-subtle'
      }
    >
      <MessageSquarePlus className="size-4" aria-hidden="true" />
      New conversation
    </Link>
  );
}

export function ConversationList() {
  const pages = useConversationPages();
  const [dialog, setDialog] = useState<{
    kind: 'rename' | 'delete';
    conversation: Conversation;
  } | null>(null);
  const conversations = pages.data?.pages.flatMap((p) => p.conversations) ?? [];

  return (
    <PageBody>
      <PageHeader
        title="Conversations"
        description="Conversations are removed automatically when a document they used is replaced or deleted."
        actions={<NewConversationLink />}
      />
      {pages.isPending ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <span className="sr-only" role="status">
            Loading conversations
          </span>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-14" />
          ))}
        </div>
      ) : pages.isError ? (
        <Alert
          title="Conversations couldn’t be loaded"
          action={
            <Button size="sm" variant="secondary" onClick={() => void pages.refetch()}>
              Try again
            </Button>
          }
        >
          {errorMessage(pages.error)}
        </Alert>
      ) : conversations.length === 0 ? (
        <EmptyState
          icon={MessageSquare}
          title="No conversations yet"
          action={<NewConversationLink />}
        >
          Start a conversation to ask questions about your ready documents.
        </EmptyState>
      ) : (
        <>
          <ul
            className="divide-y divide-border overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface shadow-[var(--shadow-panel)]"
            aria-label="Conversations"
          >
            {conversations.map((c) => (
              <li key={c.id} className="flex items-center gap-3 px-4 py-3 hover:bg-canvas/60">
                <MessageSquare className="size-4 shrink-0 text-muted" aria-hidden="true" />
                <Link href={`/conversations/${c.id}`} className="min-w-0 flex-1 rounded">
                  <span className="block truncate text-sm font-medium text-ink">
                    {conversationTitle(c)}
                  </span>
                  <span className="block text-xs text-muted">
                    Updated {formatDate(c.updatedAt)}
                  </span>
                </Link>
                <DropdownMenu
                  label={`Actions for ${conversationTitle(c)}`}
                  trigger={
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Actions for ${conversationTitle(c)}`}
                    >
                      <MoreHorizontal className="size-4" aria-hidden="true" />
                    </Button>
                  }
                >
                  <MenuItem
                    icon={Pencil}
                    onSelect={() => setDialog({ kind: 'rename', conversation: c })}
                  >
                    Rename
                  </MenuItem>
                  <MenuSeparator />
                  <MenuItem
                    icon={Trash2}
                    danger
                    onSelect={() => setDialog({ kind: 'delete', conversation: c })}
                  >
                    Delete
                  </MenuItem>
                </DropdownMenu>
              </li>
            ))}
          </ul>
          {pages.hasNextPage ? (
            <div className="flex justify-center">
              <Button
                variant="secondary"
                size="sm"
                pending={pages.isFetchingNextPage}
                onClick={() => void pages.fetchNextPage()}
              >
                Show more conversations
              </Button>
            </div>
          ) : null}
        </>
      )}
      <RenameConversationDialog
        conversation={dialog?.kind === 'rename' ? dialog.conversation : null}
        onClose={() => setDialog(null)}
      />
      <DeleteConversationDialog
        conversation={dialog?.kind === 'delete' ? dialog.conversation : null}
        onClose={() => setDialog(null)}
      />
    </PageBody>
  );
}
