'use client';

import {
  ChevronsUpDown,
  FileText,
  LayoutGrid,
  LogOut,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { LucideIcon } from 'lucide-react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { DropdownMenu, MenuItem, MenuLabel, MenuSeparator } from '@/components/ui/dropdown-menu';
import { Tooltip } from '@/components/ui/tooltip';
import { useLogout, useMe } from '@/features/auth/hooks';
import { conversationTitle } from '@/features/conversations/conversation-dialogs';
import { useConversationPages } from '@/features/conversations/hooks';
import { Logo } from './logo';

const NAV: { href: string; label: string; icon: LucideIcon; match: (p: string) => boolean }[] = [
  { href: '/overview', label: 'Overview', icon: LayoutGrid, match: (p) => p === '/overview' },
  {
    href: '/documents',
    label: 'Documents',
    icon: FileText,
    match: (p) => p.startsWith('/documents'),
  },
  {
    href: '/conversations',
    label: 'Conversations',
    icon: MessageSquare,
    match: (p) => p === '/conversations',
  },
];

function NavLink({
  href,
  label,
  icon: Icon,
  active,
  collapsed,
  onNavigate,
}: {
  href: string;
  label: string;
  icon: LucideIcon;
  active: boolean;
  collapsed: boolean;
  onNavigate: () => void;
}) {
  const link = (
    <Link
      href={href}
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      aria-label={collapsed ? label : undefined}
      className={cn(
        'flex h-8 items-center gap-2.5 rounded-md px-2 text-[13px] transition-colors',
        active
          ? 'bg-ink/[0.06] font-medium text-ink'
          : 'text-muted hover:bg-ink/[0.04] hover:text-ink',
        collapsed && 'justify-center px-0',
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      {collapsed ? null : <span className="truncate">{label}</span>}
    </Link>
  );
  return collapsed ? <Tooltip content={label}>{link}</Tooltip> : link;
}

function AccountMenu({ collapsed }: { collapsed: boolean }) {
  const me = useMe();
  const logout = useLogout();
  const email = me.data?.email ?? '';
  return (
    <>
      {logout.isError ? (
        <Alert className="mb-1">Couldn’t sign out. Check your connection and try again.</Alert>
      ) : null}
      <DropdownMenu
        side="top"
        align="start"
        label="Account"
        trigger={
          <button
            type="button"
            aria-label={`Account: ${email}`}
            className={cn(
              'flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] text-ink hover:bg-ink/[0.04]',
              collapsed && 'justify-center px-0',
            )}
          >
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[11px] font-semibold text-accent-ink uppercase">
              {email.slice(0, 1)}
            </span>
            {collapsed ? null : (
              <>
                <span className="min-w-0 flex-1 truncate">{email}</span>
                <ChevronsUpDown className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
              </>
            )}
          </button>
        }
      >
        <MenuLabel>{email}</MenuLabel>
        <MenuSeparator />
        <MenuItem icon={LogOut} disabled={logout.isPending} onSelect={() => logout.mutate()}>
          Sign out
        </MenuItem>
      </DropdownMenu>
    </>
  );
}

/** Navigation: primary sections, new conversation, recent conversations and the account menu. */
export function AppSidebar({
  collapsed = false,
  onToggle,
  onNavigate = () => undefined,
}: {
  collapsed?: boolean;
  onToggle?: () => void;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const conversations = useConversationPages();
  const recent = conversations.data?.pages[0]?.conversations.slice(0, 8) ?? [];

  return (
    <nav className="flex h-full flex-col gap-4 px-3 py-3" aria-label="Main">
      <div className={cn('flex h-8 items-center justify-between', collapsed && 'justify-center')}>
        <Link
          href="/overview"
          onClick={onNavigate}
          className="rounded-md px-1"
          aria-label="DocLens overview"
        >
          <Logo withName={!collapsed} />
        </Link>
        {onToggle && !collapsed ? (
          <Button
            variant="ghost"
            size="icon"
            onClick={onToggle}
            aria-label="Collapse sidebar"
            className="text-muted"
          >
            <PanelLeftClose className="size-4" aria-hidden="true" />
          </Button>
        ) : null}
      </div>

      {collapsed ? (
        <Tooltip content="New conversation">
          <Link
            href="/conversations/new"
            onClick={onNavigate}
            aria-label="New conversation"
            className="flex h-8 items-center justify-center rounded-md border border-border-strong bg-surface text-ink shadow-[var(--shadow-panel)] hover:bg-subtle"
          >
            <Plus className="size-4" aria-hidden="true" />
          </Link>
        </Tooltip>
      ) : (
        <Link
          href="/conversations/new"
          onClick={onNavigate}
          className="flex h-8 items-center gap-2 rounded-md border border-border-strong bg-surface px-2.5 text-[13px] font-medium text-ink shadow-[var(--shadow-panel)] hover:bg-subtle"
        >
          <Plus className="size-4" aria-hidden="true" />
          New conversation
        </Link>
      )}

      <div className="flex flex-col gap-0.5">
        {NAV.map((item) => (
          <NavLink
            key={item.href}
            {...item}
            active={item.match(pathname)}
            collapsed={collapsed}
            onNavigate={onNavigate}
          />
        ))}
      </div>

      {collapsed ? (
        <div className="flex-1" />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-1">
          <h2 className="px-2 text-xs font-medium text-muted">Recent</h2>
          <ul className="flex min-h-0 flex-col gap-0.5 overflow-y-auto">
            {recent.map((c) => {
              const href = `/conversations/${c.id}`;
              const active = pathname === href;
              return (
                <li key={c.id}>
                  <Link
                    href={href}
                    onClick={onNavigate}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'block truncate rounded-md px-2 py-1.5 text-[13px]',
                      active
                        ? 'bg-ink/[0.06] font-medium text-ink'
                        : 'text-muted hover:bg-ink/[0.04] hover:text-ink',
                    )}
                  >
                    {conversationTitle(c)}
                  </Link>
                </li>
              );
            })}
            {conversations.data && recent.length === 0 ? (
              <li className="px-2 text-[13px] text-muted">No conversations yet</li>
            ) : null}
          </ul>
        </div>
      )}

      <div className="flex flex-col gap-1 border-t border-border pt-3">
        {onToggle && collapsed ? (
          <Tooltip content="Expand sidebar">
            <Button
              variant="ghost"
              size="icon"
              onClick={onToggle}
              aria-label="Expand sidebar"
              className="mx-auto text-muted"
            >
              <PanelLeftOpen className="size-4" aria-hidden="true" />
            </Button>
          </Tooltip>
        ) : null}
        <AccountMenu collapsed={collapsed} />
      </div>
    </nav>
  );
}
