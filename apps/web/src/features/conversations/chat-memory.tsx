'use client';

import type { Citation } from '@doclens/contracts';
import { createContext, useContext, useState, type ReactNode } from 'react';

/**
 * In-memory (never persisted) per-conversation UI state: the selected document scope and the
 * selected citation. It survives the navigation from a new conversation to its own page and
 * between conversations; it is gone on reload, and the provider is keyed by user id so
 * signing out or switching account discards it.
 */
/** A citation is identified together with its answer: two answers may both have a [1]. */
export interface Selection {
  messageId: string;
  citation: Citation;
}

interface ChatMemory {
  scope: Map<string, string[]>;
  citation: Map<string, Selection | null>;
}

const Context = createContext<ChatMemory | null>(null);

export function ChatMemoryProvider({ children }: { children: ReactNode }) {
  const [memory] = useState<ChatMemory>(() => ({ scope: new Map(), citation: new Map() }));
  return <Context.Provider value={memory}>{children}</Context.Provider>;
}

export function useChatMemory(): ChatMemory {
  const memory = useContext(Context);
  if (!memory) throw new Error('useChatMemory must be used inside ChatMemoryProvider');
  return memory;
}
