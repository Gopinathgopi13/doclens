'use client';

import type { Document, ListDocumentsResponse } from '@doclens/contracts';
import type { InfiniteData } from '@tanstack/react-query';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { queryKeys } from '@/lib/query-keys';
import { useDropConversationCache } from './hooks';

const COMPLETE_HASH = JSON.stringify(queryKeys.documents.complete());
const DOCUMENTS_HASH_PREFIX = JSON.stringify(queryKeys.documents.all).slice(0, -1);

/** docId → active version id, from documents query data (paged or complete). */
function activeVersions(data: unknown[]): Map<string, string | null> {
  const map = new Map<string, string | null>();
  const add = (docs: readonly Document[]) => {
    for (const d of docs) map.set(d.id, d.activeVersion?.id ?? null);
  };
  for (const entry of data) {
    if (!entry || typeof entry !== 'object') continue;
    if ('pages' in entry)
      for (const page of (entry as InfiniteData<ListDocumentsResponse>).pages) add(page.documents);
    else if ('documents' in entry) add((entry as ListDocumentsResponse).documents);
  }
  return map;
}

/**
 * True when conversations may have been deleted server-side: a previously seen document got a
 * new active version (replacement published), or, in a complete list, a previously seen
 * document is gone (deleted elsewhere). A paged list proves nothing about absent documents.
 */
export function dependentsChanged(
  before: ReadonlyMap<string, string | null>,
  after: ReadonlyMap<string, string | null>,
  complete = false,
): boolean {
  for (const [id, version] of after) {
    const previous = before.get(id);
    if (previous !== undefined && previous !== null && previous !== version) return true;
  }
  if (complete) for (const id of before.keys()) if (!after.has(id)) return true;
  return false;
}

/**
 * Publishing a replacement deletes the conversations that depended on the old version
 * (server-side, docs/03). When polling observes that, cached conversations are dropped so no
 * obsolete history or evidence is shown; open conversations refetch and explain the removal.
 */
export function useVersionWatcher() {
  const client = useQueryClient();
  const dropConversations = useDropConversationCache();
  useEffect(() => {
    // Compare each updated query with what was last seen for those documents. Comparing a
    // merged view of all document queries would let an older, inactive query mask the change.
    let known = new Map<string, string | null>();
    return client.getQueryCache().subscribe((event) => {
      if (
        event.type !== 'updated' ||
        event.action.type !== 'success' ||
        !event.query.queryHash.startsWith(DOCUMENTS_HASH_PREFIX)
      )
        return;
      const next = activeVersions([event.query.state.data]);
      const complete = event.query.queryHash === COMPLETE_HASH;
      if (dependentsChanged(known, next, complete)) void dropConversations();
      known = complete ? next : new Map([...known, ...next]);
    });
  }, [client, dropConversations]);
}
