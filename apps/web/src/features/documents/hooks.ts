'use client';

import {
  documentResponseSchema,
  listDocumentsResponseSchema,
  type Document,
  type ListDocumentsResponse,
} from '@doclens/contracts';
import {
  useInfiniteQuery,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useCallback } from 'react';
import { api, uploadPdf } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { pollInterval } from './format';

export const LIBRARY_PAGE_SIZE = 10;
const MAX_PAGES = 20;

/** The library, one cursor page at a time ("Show more" fetches the next page). */
export function useDocumentPages() {
  return useInfiniteQuery({
    queryKey: queryKeys.documents.pages(),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      api(
        `/documents?limit=${String(LIBRARY_PAGE_SIZE)}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`,
        listDocumentsResponseSchema,
        { signal },
      ),
    getNextPageParam: (last) => last.nextCursor,
    refetchInterval: (query) =>
      pollInterval(query.state.data?.pages.flatMap((p) => p.documents) ?? []),
  });
}

/**
 * Every document of the account, following cursors to the end (the per-account document limit
 * bounds this). Used where completeness matters: overview counts and the question scope picker.
 */
export function useAllDocuments({ poll = true }: { poll?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.documents.complete(),
    queryFn: async ({ signal }): Promise<ListDocumentsResponse> => {
      let cursor: string | null = null;
      const documents: Document[] = [];
      let usage: ListDocumentsResponse['usage'] | null = null;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const query: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
        const result: ListDocumentsResponse = await api(
          `/documents?limit=50${query}`,
          listDocumentsResponseSchema,
          {
            signal,
          },
        );
        documents.push(...result.documents);
        usage = result.usage;
        cursor = result.nextCursor;
        if (!cursor) break;
      }
      if (!usage) throw new Error('unreachable: at least one page is fetched');
      return { documents, nextCursor: cursor, usage };
    },
    refetchInterval: poll ? (query) => pollInterval(query.state.data?.documents ?? []) : false,
  });
}

function useInvalidateDocuments() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: queryKeys.documents.all });
}

export function useUpload() {
  const invalidate = useInvalidateDocuments();
  return useMutation({
    mutationFn: (input: {
      file: File;
      documentId?: string;
      onProgress: (f: number) => void;
      signal?: AbortSignal;
    }) =>
      uploadPdf(
        input.documentId ? `/documents/${input.documentId}/versions` : '/documents',
        input.file,
        documentResponseSchema,
        input.onProgress,
        input.signal,
      ),
    onSettled: invalidate,
  });
}

/** Mutation keys let the library show a failed action inline, whichever control started it. */
export const RETRY_KEY = ['documents', 'retry'] as const;
export const DISCARD_KEY = ['documents', 'discard'] as const;

/** The outcome of the latest retry/discard of one document: its error, if that one failed. */
export function useLastActionError(documentId: string): unknown {
  const states = useMutationState({
    filters: {
      predicate: (m) =>
        m.state.variables === documentId &&
        ['retry', 'discard'].includes(String(m.options.mutationKey?.[1])),
    },
    select: (m) => ({ status: m.state.status, error: m.state.error, at: m.state.submittedAt }),
  });
  const latest = states.reduce<(typeof states)[number] | null>(
    (a, b) => (!a || b.at >= a.at ? b : a),
    null,
  );
  return latest?.status === 'error' ? latest.error : null;
}

export function useRetry() {
  const invalidate = useInvalidateDocuments();
  return useMutation({
    mutationKey: RETRY_KEY,
    mutationFn: (documentId: string) =>
      api(`/documents/${documentId}/retry`, documentResponseSchema, { method: 'POST' }),
    onSettled: invalidate,
  });
}

/**
 * Removes cached conversations at once: the server deletes conversations that depended on a
 * deleted document (and on a replaced one, when its replacement is published), so cached
 * history must not be shown again. Lists refetch; open conversations see a 404 and explain it.
 */
export function useDropConversationCache() {
  const client = useQueryClient();
  return useCallback(() => {
    client.removeQueries({ queryKey: queryKeys.conversations.all, type: 'inactive' });
    return client.invalidateQueries({ queryKey: queryKeys.conversations.all });
  }, [client]);
}

export function useDiscardPending() {
  const invalidate = useInvalidateDocuments();
  const dropConversations = useDropConversationCache();
  return useMutation({
    mutationKey: DISCARD_KEY,
    mutationFn: (documentId: string) =>
      api(`/documents/${documentId}/pending`, null, { method: 'DELETE' }),
    // Discarding a never-ready document deletes it (and conversations that referenced it).
    onSettled: () => Promise.all([invalidate(), dropConversations()]),
  });
}

export function useDeleteDocument() {
  const invalidate = useInvalidateDocuments();
  const dropConversations = useDropConversationCache();
  return useMutation({
    mutationFn: (documentId: string) => api(`/documents/${documentId}`, null, { method: 'DELETE' }),
    onSettled: () => Promise.all([invalidate(), dropConversations()]),
  });
}
