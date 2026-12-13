'use client';

import * as Menu from '@radix-ui/react-dropdown-menu';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './cn';

/** Accessible menu (arrow keys, typeahead, Escape, focus return) built on Radix. */
export function DropdownMenu({
  trigger,
  children,
  align = 'end',
  side = 'bottom',
  label,
}: {
  trigger: ReactNode;
  children: ReactNode;
  align?: 'start' | 'end';
  side?: 'top' | 'bottom';
  label?: string;
}) {
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger asChild>{trigger}</Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          align={align}
          side={side}
          sideOffset={4}
          aria-label={label}
          className="z-50 min-w-48 rounded-[var(--radius-panel)] border border-border bg-surface p-1 shadow-[var(--shadow-pop)]"
        >
          {children}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

export function MenuItem({
  icon: Icon,
  children,
  onSelect,
  danger = false,
  disabled = false,
}: {
  icon?: LucideIcon;
  children: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <Menu.Item
      disabled={disabled}
      onSelect={onSelect}
      className={cn(
        'flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-[13px] outline-none select-none data-[disabled]:opacity-45 data-[highlighted]:bg-subtle',
        danger ? 'text-danger' : 'text-ink',
      )}
    >
      {Icon ? <Icon className="size-4 shrink-0 opacity-80" aria-hidden="true" /> : null}
      {children}
    </Menu.Item>
  );
}

export function MenuSeparator() {
  return <Menu.Separator className="my-1 h-px bg-border" />;
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <Menu.Label className="truncate px-2 py-1.5 text-xs text-muted">{children}</Menu.Label>;
}
