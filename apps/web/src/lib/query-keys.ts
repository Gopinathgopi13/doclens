/**
 * Query-key factory: one place defines every cache entry and its invalidation scope. Every key
 * below is user-specific; the whole cache is cleared on sign-in, sign-out, session expiry and
 * account switch (see providers.tsx and workspace-shell.tsx), so one user's data can never be
 * served to another.
 */
export const queryKeys = {
  me: ['auth', 'me'] as const,
  documents: {
    all: ['documents'] as const,
    /** Cursor-paginated library pages. */
    pages: () => ['documents', 'pages'] as const,
    /** Every document of the account (bounded by the per-account limit), for counts and scope. */
    complete: () => ['documents', 'complete'] as const,
  },
  conversations: {
    all: ['conversations'] as const,
    pages: () => ['conversations', 'pages'] as const,
    /** One conversation and its cursor-paginated history (newest page first). */
    detail: (id: string) => ['conversations', 'detail', id] as const,
  },
};
