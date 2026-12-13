'use client';

import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { ApiError } from './api';
import { queryKeys } from './query-keys';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ToastProvider } from './toast';

const AUTH_PAGES = new Set(['/login', '/signup']);

/** Thrown queries never reach the user without an inline message; 401s also redirect. */

/**
 * Server state lives only in TanStack Query's in-memory cache: nothing (PDFs, answers,
 * excerpts) is persisted to browser storage. A 401 from any request means the session ended:
 * the whole cache is dropped (so no user's data outlives the session) and the user is sent to
 * sign in, returning to the same page afterwards.
 */
export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(() => {
    const onError = (error: unknown) => {
      if (!(error instanceof ApiError) || error.status !== 401) return;
      if (AUTH_PAGES.has(window.location.pathname)) return;
      client.clear();
      client.setQueryData(queryKeys.me, null);
      const next = encodeURIComponent(`${window.location.pathname}${window.location.search}`);
      // A full navigation also discards all in-memory page state (PDF bytes, drafts, evidence).
      window.location.replace(`/login?expired=1&next=${next}`);
    };
    const client: QueryClient = new QueryClient({
      queryCache: new QueryCache({ onError }),
      mutationCache: new MutationCache({ onError }),
      defaultOptions: {
        queries: {
          staleTime: 10_000,
          gcTime: 5 * 60_000,
          refetchOnWindowFocus: true,
          retry: (count, error) =>
            !(error instanceof ApiError && error.status >= 400 && error.status < 500) && count < 2,
        },
        mutations: { retry: false },
      },
    });
    return client;
  });

  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ToastProvider>{children}</ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}
