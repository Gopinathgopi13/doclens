'use client';

import { QUESTION_MAX_LENGTH, type Conversation, type Message } from '@doclens/contracts';
import { ArrowUp, FileText, MessageSquareOff, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Sheet } from '@/components/ui/dialog';
import { DropdownMenu, MenuItem, MenuSeparator } from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { ApiError, errorMessage } from '@/lib/api';
import { useMediaQuery } from '@/lib/use-media-query';
import { newUuid } from '@/lib/uuid';
import { isAnswerable } from '../documents/format';
import { useAllDocuments } from '../documents/hooks';
import { EvidenceInspector } from '../evidence/evidence-inspector';
import { describeAskError } from './ask-errors';
import { useChatMemory, type Selection } from './chat-memory';
import {
  conversationTitle,
  DeleteConversationDialog,
  RenameConversationDialog,
} from './conversation-dialogs';
import { useAsk, useConversation, useCreateConversation } from './hooks';
import { AnswerView, QuestionView } from './message-view';
import { ScopeBar, ScopeDialog, useScopeDocuments } from './scope-selector';

interface PendingQuestion {
  question: string;
  documentIds: string[];
  /** Generated once per logical question and reused on every retry of it. */
  idempotencyKey: string;
  /** Set once a new conversation was created for it, so a retry never creates another. */
  conversationId: string | null;
}

function Elapsed() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setSeconds((s) => s + 1), 1_000);
    return () => clearInterval(timer);
  }, []);
  return <span className="tabular-nums">{seconds}s</span>;
}

function HistorySkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <span className="sr-only" role="status">
        Loading conversation
      </span>
      <Skeleton className="ml-auto h-9 w-2/3" />
      <div className="flex flex-col gap-2">
        <Skeleton className="h-3.5 w-full" />
        <Skeleton className="h-3.5 w-5/6" />
        <Skeleton className="h-3.5 w-2/3" />
      </div>
    </div>
  );
}

/** First-run guidance in an empty conversation. */
function StartGuide({ onChoose }: { onChoose: () => void }) {
  const documents = useAllDocuments();
  const all = documents.data?.documents ?? [];
  const ready = all.filter(isAnswerable);
  if (documents.isPending) return <HistorySkeleton />;
  if (ready.length === 0) {
    return (
      <EmptyState
        icon={FileText}
        title={all.length === 0 ? 'Upload a document first' : 'Your documents are still processing'}
        action={
          <Link href="/documents" className="text-sm font-medium text-accent-ink hover:underline">
            Go to documents
          </Link>
        }
      >
        {all.length === 0
          ? 'Conversations answer questions from your own PDFs. Upload one to get started.'
          : 'You can ask questions as soon as a document shows Ready.'}
      </EmptyState>
    );
  }
  return (
    <div className="py-6">
      <h2 className="text-lg font-semibold tracking-tight text-ink">Ask about your documents</h2>
      <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted">
        Choose which documents to search, then ask a question. Answers quote the exact passages they
        rely on, with page numbers. If the documents don’t say, DocLens tells you instead of
        guessing.
      </p>
      <Button variant="secondary" className="mt-4" onClick={onChoose}>
        Choose documents
      </Button>
    </div>
  );
}

/**
 * The conversation workspace: history, explicit document scope, composer, and the evidence
 * inspector (right panel from 1024 px, bottom sheet below).
 */
export function ChatView({
  conversationId,
  initialScope = [],
}: {
  conversationId: string | null;
  initialScope?: string[];
}) {
  const router = useRouter();
  const wide = useMediaQuery('(min-width: 1024px)');
  // Set when this conversation is deleted from here: stop fetching it while navigating away,
  // so the removed query is not refetched (404) and shown as "no longer exists" for a moment.
  const [deleted, setDeleted] = useState(false);
  const history = useConversation(conversationId, { enabled: !deleted });
  const create = useCreateConversation();
  const ask = useAsk();
  const memory = useChatMemory();
  const memoryKey = conversationId ?? 'new';

  const [scope, setScopeState] = useState<string[]>(() =>
    initialScope.length > 0 ? initialScope : (memory.scope.get(memoryKey) ?? []),
  );
  const setScope = (ids: string[]) => {
    memory.scope.set(memoryKey, ids);
    setScopeState(ids);
  };
  // Screen-reader announcements for results that appear without a focus change.
  const [announcement, setAnnouncement] = useState('');
  /** A conversation created for a question that failed or was cancelled is reused next time. */
  const [carryConversationId, setCarryConversationId] = useState<string | null>(null);
  const [selection, setSelectionState] = useState<Selection | null>(
    () => memory.citation.get(memoryKey) ?? null,
  );
  const setSelection = (next: Selection | null) => {
    memory.citation.set(memoryKey, next);
    setSelectionState(next);
    if (next) {
      const { number, filename, page } = next.citation;
      setAnnouncement(
        `Source ${String(number)}: ${filename}, page ${String(page)}${wide ? ', shown in the source panel' : ''}.`,
      );
    }
  };
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState<PendingQuestion | null>(null);
  const [failed, setFailed] = useState<{ question: PendingQuestion; error: unknown } | null>(null);
  const [dialog, setDialog] = useState<'rename' | 'delete' | 'scope' | null>(null);
  const abort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const scopeDocs = useScopeDocuments(scope);
  const validScope = scopeDocs.documents.map((d) => d.id);

  const pages = history.data?.pages ?? [];
  const conversation: Conversation | null = pages[0]?.conversation ?? null;
  // Pages are newest-first and each page is newest-first: reverse both for reading order.
  const notFound = history.error instanceof ApiError && history.error.status === 404;
  // A conversation removed on the server (e.g. its document was replaced) must not keep showing
  // the answers and evidence that were cached before the refetch failed.
  const messages: Message[] = notFound ? [] : pages.flatMap((p) => p.messages).reverse();
  const selected = notFound ? null : selection;

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, pending, failed]);
  useEffect(() => () => abort.current?.abort(), []);

  const send = async (question: PendingQuestion) => {
    if (pending) return; // one question at a time: no accidental duplicates
    setFailed(null);
    setPending(question);
    abort.current = new AbortController();
    let current = question;
    try {
      let id = conversationId ?? question.conversationId;
      if (!id) {
        id = (await create.mutateAsync()).conversation.id;
        current = { ...question, conversationId: id };
      }
      const result = await ask.mutateAsync({
        conversationId: id,
        question: current.question,
        documentIds: current.documentIds,
        idempotencyKey: current.idempotencyKey,
        signal: abort.current.signal,
      });
      memory.scope.set(id, current.documentIds);
      setCarryConversationId(null);
      setAnnouncement(
        result.status === 'answered'
          ? `Answer ready with ${String(result.citations.length)} ${result.citations.length === 1 ? 'source' : 'sources'}.`
          : 'Not found in the selected documents.',
      );
      // On wide screens the first source opens beside the answer; on narrow ones it would cover it.
      const firstCitation = wide ? result.citations[0] : undefined;
      const first = firstCitation
        ? { messageId: result.assistantMessage.id, citation: firstCitation }
        : null;
      memory.citation.set(id, first);
      if (conversationId) setSelectionState(first);
      else router.replace(`/conversations/${id}`);
    } catch (error) {
      setCarryConversationId(current.conversationId);
      if ((error as { name?: string }).name === 'AbortError') {
        // Cancelled: give the question back for editing, unless the user typed something new.
        setDraft((draft) => (draft.trim() ? draft : current.question));
      } else {
        setFailed({ question: current, error });
      }
    } finally {
      setPending(null);
    }
  };

  const onSubmit = (event: { preventDefault: () => void }) => {
    event.preventDefault();
    const question = draft.trim();
    if (!question || validScope.length === 0 || pending) return;
    setDraft('');
    void send({
      question,
      documentIds: validScope,
      idempotencyKey: newUuid(),
      conversationId: carryConversationId,
    });
  };

  const title = conversationId
    ? conversation
      ? conversationTitle(conversation)
      : ''
    : 'New conversation';
  const failure = failed ? describeAskError(failed.error) : null;

  return (
    <div className="flex h-full min-h-0">
      <section className="flex min-w-0 flex-1 flex-col" aria-label="Conversation">
        <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border bg-surface px-4 md:px-6">
          <h1 className="min-w-0 truncate text-sm font-semibold text-ink">{title}</h1>
          {conversation ? (
            <DropdownMenu
              label="Conversation actions"
              trigger={
                <Button variant="ghost" size="icon" aria-label="Conversation actions">
                  <MoreHorizontal className="size-4" aria-hidden="true" />
                </Button>
              }
            >
              <MenuItem icon={Pencil} onSelect={() => setDialog('rename')}>
                Rename
              </MenuItem>
              <MenuSeparator />
              <MenuItem icon={Trash2} danger onSelect={() => setDialog('delete')}>
                Delete conversation
              </MenuItem>
            </DropdownMenu>
          ) : null}
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-[46rem] flex-col gap-7 px-4 py-6 md:px-6">
            {notFound ? (
              <EmptyState
                icon={MessageSquareOff}
                title="This conversation no longer exists"
                action={
                  <Link
                    href="/conversations/new"
                    className="text-sm font-medium text-accent-ink hover:underline"
                  >
                    Start a new conversation
                  </Link>
                }
              >
                It was deleted, or removed because a document it used was replaced or deleted, so
                its answers could no longer be checked against the current content.
              </EmptyState>
            ) : conversationId && history.isPending ? (
              <HistorySkeleton />
            ) : conversationId && history.isError ? (
              <Alert
                title="This conversation couldn’t be loaded"
                action={
                  <Button size="sm" variant="secondary" onClick={() => void history.refetch()}>
                    Try again
                  </Button>
                }
              >
                {errorMessage(history.error)}
              </Alert>
            ) : messages.length === 0 && !pending && !failed ? (
              <StartGuide onChoose={() => setDialog('scope')} />
            ) : null}

            {history.hasNextPage ? (
              <div className="flex justify-center">
                <Button
                  variant="secondary"
                  size="sm"
                  pending={history.isFetchingNextPage}
                  onClick={() => void history.fetchNextPage()}
                >
                  Show earlier messages
                </Button>
              </div>
            ) : null}

            {messages.map((message) =>
              message.role === 'user' ? (
                <QuestionView key={message.id} content={message.content} />
              ) : (
                <AnswerView
                  key={message.id}
                  message={message}
                  selected={selected?.messageId === message.id ? selected.citation : null}
                  onSelect={(citation) => setSelection({ messageId: message.id, citation })}
                />
              ),
            )}

            {pending ? (
              <>
                <QuestionView content={pending.question} />
                <div
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted"
                  role="status"
                >
                  <Spinner className="size-4 text-accent" />
                  <span>Finding passages and checking every quote before showing the answer.</span>
                  <Elapsed />
                  <Button variant="ghost" size="sm" onClick={() => abort.current?.abort()}>
                    Cancel
                  </Button>
                </div>
              </>
            ) : null}

            {failed && failure ? (
              <>
                <QuestionView content={failed.question.question} />
                <Alert
                  title={failure.title}
                  action={
                    <>
                      {failure.retryable ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => void send(failed.question)}
                        >
                          Try again
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setDraft(failed.question.question);
                          setCarryConversationId(failed.question.conversationId);
                          setFailed(null);
                          textarea.current?.focus();
                        }}
                      >
                        Edit question
                      </Button>
                    </>
                  }
                >
                  {failure.detail}
                </Alert>
              </>
            ) : null}
            <p className="sr-only" aria-live="polite" aria-atomic="true">
              {announcement}
            </p>
            <div ref={bottom} />
          </div>
        </div>

        {!notFound ? (
          <form
            onSubmit={onSubmit}
            className="shrink-0 border-t border-border bg-surface px-4 pt-2.5 pb-3 md:px-6"
          >
            <div className="mx-auto flex max-w-[46rem] flex-col gap-2">
              <ScopeBar selected={scope} onChange={setScope} />
              <div className="flex items-end gap-2 rounded-[var(--radius-panel)] border border-border-strong bg-surface p-1.5 shadow-[var(--shadow-panel)] focus-within:border-accent">
                <label htmlFor="question" className="sr-only">
                  Your question
                </label>
                <textarea
                  id="question"
                  ref={textarea}
                  rows={2}
                  value={draft}
                  maxLength={QUESTION_MAX_LENGTH}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      e.currentTarget.form?.requestSubmit();
                    }
                  }}
                  placeholder={
                    messages.length > 0
                      ? 'Ask a follow-up question'
                      : 'Ask a question about the selected documents'
                  }
                  aria-describedby="composer-help"
                  className="max-h-48 min-h-10 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm text-ink outline-none placeholder:text-muted/80"
                />
                <Button
                  type="submit"
                  size="sm"
                  disabled={!draft.trim() || validScope.length === 0 || pending !== null}
                  aria-label="Ask"
                >
                  <ArrowUp className="size-4" aria-hidden="true" />
                  <span className="hidden sm:inline">Ask</span>
                </Button>
              </div>
              <p id="composer-help" className="text-xs text-muted">
                {validScope.length === 0 && scopeDocs.loaded
                  ? 'Choose at least one ready document to ask a question.'
                  : 'Enter to send, Shift+Enter for a new line. Questions and matching passages are sent to the AI provider to write the answer.'}
              </p>
            </div>
          </form>
        ) : null}
      </section>

      {wide ? (
        <aside
          className="w-[340px] shrink-0 overflow-y-auto border-l border-border bg-surface p-5 xl:w-[400px]"
          aria-label="Source"
        >
          <h2 className="mb-4 text-xs font-medium text-muted">Source</h2>
          <EvidenceInspector citation={selected?.citation ?? null} />
        </aside>
      ) : (
        <Sheet
          open={selected !== null}
          onOpenChange={(open) => !open && setSelection(null)}
          title="Source"
        >
          <EvidenceInspector citation={selected?.citation ?? null} />
        </Sheet>
      )}

      <ScopeDialog
        open={dialog === 'scope'}
        onOpenChange={(open) => setDialog(open ? 'scope' : null)}
        selected={scope}
        onChange={setScope}
      />
      <RenameConversationDialog
        conversation={dialog === 'rename' ? conversation : null}
        onClose={() => setDialog(null)}
      />
      <DeleteConversationDialog
        conversation={dialog === 'delete' ? conversation : null}
        onClose={() => setDialog(null)}
        onDeleted={() => {
          setDeleted(true);
          router.replace('/conversations');
        }}
      />
    </div>
  );
}
