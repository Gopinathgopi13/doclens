'use client';

import { authUserResponseSchema, type LoginRequest, type SignupRequest } from '@doclens/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';

/** The signed-in user, or null when there is no valid session. */
export function useMe() {
  return useQuery({
    queryKey: queryKeys.me,
    queryFn: async ({ signal }) => {
      try {
        return (await api('/auth/me', authUserResponseSchema, { signal })).user;
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }
    },
    staleTime: 60_000,
  });
}

export function useLogin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: LoginRequest) =>
      api('/auth/login', authUserResponseSchema, { method: 'POST', body: input }),
    onSuccess: (data) => {
      client.clear();
      client.setQueryData(queryKeys.me, data.user);
    },
  });
}

export function useSignup() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: SignupRequest) =>
      api('/auth/signup', authUserResponseSchema, { method: 'POST', body: input }),
    onSuccess: (data) => {
      client.clear();
      client.setQueryData(queryKeys.me, data.user);
    },
  });
}

export function useLogout() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      try {
        await api('/auth/logout', null, { method: 'POST' });
      } catch (error) {
        // Already signed out on the server: treat as success.
        if (!(error instanceof ApiError && error.status === 401)) throw error;
      }
    },
    // Only after the server ended the session: otherwise the user would believe they were
    // signed out while the cookie still works (shared computers). Then every cached document,
    // conversation and answer is dropped from memory and in-flight requests are cancelled.
    onSuccess: async () => {
      await client.cancelQueries();
      // A full navigation also discards in-memory page state (open PDFs, drafts, evidence).
      window.location.replace('/login');
      client.clear();
      client.setQueryData(queryKeys.me, null);
    },
  });
}
