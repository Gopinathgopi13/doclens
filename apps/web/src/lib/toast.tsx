'use client';

import { CheckCircle2, X } from 'lucide-react';
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

/**
 * Lightweight success confirmations ("Document deleted"). Announced politely to screen readers.
 * Errors are never toast-only: they are shown inline where they happened.
 */
interface Toast {
  id: number;
  message: string;
}

const Context = createContext<((message: string) => void) | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const dismiss = useCallback((id: number) => {
    setToasts((all) => all.filter((t) => t.id !== id));
  }, []);
  const notify = useCallback(
    (message: string) => {
      const id = Date.now() + Math.random();
      setToasts((all) => [...all.slice(-2), { id, message }]);
      setTimeout(() => {
        dismiss(id);
      }, 4_000);
    },
    [dismiss],
  );
  const value = useMemo(() => notify, [notify]);
  return (
    <Context.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        role="status"
        className="pointer-events-none fixed right-4 bottom-4 z-[60] flex flex-col gap-2"
      >
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className="pointer-events-auto flex items-center gap-2 rounded-[var(--radius-control)] border border-border bg-surface px-3 py-2 text-sm text-ink shadow-[var(--shadow-pop)]"
          >
            <CheckCircle2 className="size-4 text-ready" aria-hidden="true" />
            <span>{toast.message}</span>
            <button
              type="button"
              onClick={() => dismiss(toast.id)}
              className="ml-1 rounded p-0.5 text-muted hover:text-ink"
              aria-label="Dismiss"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        ))}
      </div>
    </Context.Provider>
  );
}

export function useToast(): (message: string) => void {
  const notify = useContext(Context);
  if (!notify) throw new Error('useToast must be used inside ToastProvider');
  return notify;
}
