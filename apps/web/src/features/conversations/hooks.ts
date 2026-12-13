'use client';

import {
  askResponseSchema,
  conversationDetailResponseSchema,
  conversationResponseSchema,
  listConversationsResponseSchema,
  listMessagesResponseSchema,
  type AskRequest,
  type Conversation,
  type Message,
} from '@doclens/contracts';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';

const LIST_PAGE_SIZE = 20;
const HISTORY_PAGE_SIZE = 20;

export function useConversationPages() {
  return useInfiniteQuery({
    queryKey: queryKeys.conversations.pages(),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      api(
        `/conversations?limit=${String(LIST_PAGE_SIZE)}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`,
        listConversationsResponseSchema,
        { signal },
      ),
    getNextPageParam: (last) => last.nextCursor,
  });
}

interface HistoryPage {
  conversation: Conversation | null;
  /** Newest first, as the API returns them. */
  messages: Message[];
  nextCursor: string | null;
}

/**
 * One conversation and its history. The first page comes with the conversation itself; older
 * messages are fetched page by page ("Show earlier messages").
 */
export function useConversation(id: string | null, { enabled = true } = {}) {
  return useInfiniteQuery({
    queryKey: queryKeys.conversations.detail(id ?? 'new'),
    enabled: enabled && id !== null,
    // Always revalidate on focus/mount: the server deletes conversations when a document they
    // used is replaced or deleted (possibly from another tab), and stale history must not linger.
    staleTime: 0,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }): Promise<HistoryPage> => {
      const base = `/conversations/${id ?? ''}`;
      if (pageParam === null) {
        return api(`${base}?limit=${String(HISTORY_PAGE_SIZE)}`, conversationDetailResponseSchema, {
          signal,
        });
      }
      const page = await api(
        `${base}/messages?limit=${String(HISTORY_PAGE_SIZE)}&cursor=${encodeURIComponent(pageParam)}`,
        listMessagesResponseSchema,
        { signal },
      );
      return { conversation: null, ...page };
    },
    getNextPageParam: (last) => last.nextCursor,
  });
}

export function useCreateConversation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api('/conversations', conversationResponseSchema, { method: 'POST', body: {} }),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.conversations.pages() }),
  });
}

export function useRenameConversation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, title }: { id: string; title: string }) =>
      api(`/conversations/${id}`, conversationResponseSchema, { method: 'PATCH', body: { title } }),
    onSuccess: (_data, { id }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.conversations.pages() }),
        client.invalidateQueries({ queryKey: queryKeys.conversations.detail(id) }),
      ]),
  });
}

export function useDeleteConversation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api(`/conversations/${id}`, null, { method: 'DELETE' }),
    onSuccess: (_data, id) => {
      client.removeQueries({ queryKey: queryKeys.conversations.detail(id) });
      // Not awaited: the caller navigates away immediately instead of after the list refetch.
      void client.invalidateQueries({ queryKey: queryKeys.conversations.pages() });
    },
  });
}

export interface AskVariables extends AskRequest {
  conversationId: string;
  /** One per logical question; reused on retry so the server never answers it twice. */
  idempotencyKey: string;
  signal?: AbortSignal;
}

/** Client-side bound, a little above the server's 120 s proxy deadline (docs/02). */
export const ASK_TIMEOUT_MS = 130_000;

/**
 * Asks a question. The complete, server-validated answer arrives in one response (no token
 * streaming); the UI shows an honest waiting state meanwhile.
 */
export function useAsk() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ conversationId, idempotencyKey, signal, ...body }: AskVariables) =>
      api(`/conversations/${conversationId}/messages`, askResponseSchema, {
        method: 'POST',
        body,
        headers: { 'idempotency-key': idempotencyKey },
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(ASK_TIMEOUT_MS)])
          : AbortSignal.timeout(ASK_TIMEOUT_MS),
      }),
    onSettled: (_data, _error, variables) =>
      Promise.all([
        client.invalidateQueries({
          queryKey: queryKeys.conversations.detail(variables.conversationId),
        }),
        client.invalidateQueries({ queryKey: queryKeys.conversations.pages() }),
      ]),
  });
}
