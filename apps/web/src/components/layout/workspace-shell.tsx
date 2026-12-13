'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Menu } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { Sheet } from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { useMe } from '@/features/auth/hooks';
import { ChatMemoryProvider } from '@/features/conversations/chat-memory';
import { useVersionWatcher } from '@/features/documents/use-version-watcher';
import { queryKeys } from '@/lib/query-keys';
import { AppSidebar } from './app-sidebar';
import { Logo } from './logo';

const COLLAPSE_KEY = 'doclens.sidebar-collapsed';

/**
 * Authenticated workspace frame: 248 px collapsible sidebar on desktop and tablet, navigation
 * drawer on phones. Guards the session: no user → sign-in (returning here afterwards); a
 * different user than before (account switched in another tab) → the whole cache is dropped.
 */
export function WorkspaceShell({ children }: { children: ReactNode }) {
  const me = useMe();
  const router = useRouter();
  const pathname = usePathname();
  const client = useQueryClient();
  const [menuOpen, setMenuOpen] = useState(false);
  // Only a layout preference is stored locally; never tokens or user data.
  // (The shell renders only on the client after the session check, so reading storage here
  // cannot cause a hydration mismatch.)
  const [collapsed, setCollapsed] = useState(
    () => typeof window !== 'undefined' && window.localStorage.getItem(COLLAPSE_KEY) === '1',
  );
  const userId = useRef<string | null>(null);
  useVersionWatcher();

  useEffect(() => {
    if (me.data === null) {
      client.clear();
      client.setQueryData(queryKeys.me, null);
      router.replace(`/login?next=${encodeURIComponent(pathname + window.location.search)}`);
      return;
    }
    if (!me.data) return;
    if (userId.current !== null && userId.current !== me.data.id) {
      const user = me.data;
      client.clear();
      client.setQueryData(queryKeys.me, user);
    }
    userId.current = me.data.id;
  }, [me.data, client, router, pathname]);

  if (!me.data) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        {me.isError ? (
          <div className="flex flex-col items-center gap-3 text-center">
            <p className="text-sm text-ink">DocLens can’t be reached right now.</p>
            <Button variant="secondary" onClick={() => void me.refetch()}>
              Try again
            </Button>
          </div>
        ) : (
          <Spinner label="Loading your workspace" />
        )}
      </div>
    );
  }

  const toggle = () => {
    setCollapsed((value) => {
      window.localStorage.setItem(COLLAPSE_KEY, value ? '0' : '1');
      return !value;
    });
  };

  return (
    <ChatMemoryProvider key={me.data.id}>
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-surface px-3 py-2 text-sm font-medium text-ink shadow-[var(--shadow-pop)] focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <div className="flex h-dvh">
        <aside
          className={cn(
            'hidden shrink-0 border-r border-border bg-canvas transition-[width] md:block',
            collapsed ? 'w-[60px]' : 'w-[248px]',
          )}
        >
          <AppSidebar collapsed={collapsed} onToggle={toggle} />
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-surface px-2 md:hidden">
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setMenuOpen(true)}
              aria-label="Open menu"
            >
              <Menu className="size-5" aria-hidden="true" />
            </Button>
            <Logo />
          </div>
          <main
            id="main"
            tabIndex={-1}
            className="min-h-0 flex-1 overflow-y-auto bg-canvas outline-none"
          >
            {children}
          </main>
        </div>
        <Sheet open={menuOpen} onOpenChange={setMenuOpen} title="Menu" side="left" hideTitle>
          <AppSidebar onNavigate={() => setMenuOpen(false)} />
        </Sheet>
      </div>
    </ChatMemoryProvider>
  );
}
