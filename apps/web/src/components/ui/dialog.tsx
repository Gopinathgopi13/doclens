'use client';

import * as RadixDialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './cn';

/** Accessible modal (focus trap, Escape, labelled title/description) built on Radix. */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  size = 'md',
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  size?: 'md' | 'lg' | 'xl';
}) {
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 bg-ink/35" />
        <RadixDialog.Content
          className={cn(
            'fixed top-1/2 left-1/2 z-50 flex max-h-[90dvh] w-[calc(100vw-1.5rem)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[var(--radius-panel)] border border-border bg-surface shadow-[var(--shadow-pop)]',
            size === 'md' && 'max-w-md',
            size === 'lg' && 'max-w-xl',
            size === 'xl' && 'max-w-4xl',
          )}
        >
          <div className="flex items-start justify-between gap-4 px-5 pt-4">
            <RadixDialog.Title className="text-[15px] font-semibold text-ink">
              {title}
            </RadixDialog.Title>
            <RadixDialog.Close
              className="-mr-1 rounded-md p-1 text-muted hover:bg-ink/5 hover:text-ink"
              aria-label="Close"
            >
              <X className="size-4" aria-hidden="true" />
            </RadixDialog.Close>
          </div>
          {description ? (
            <RadixDialog.Description asChild>
              <div className="px-5 pt-1.5 text-[13px] leading-relaxed text-muted">
                {description}
              </div>
            </RadixDialog.Description>
          ) : (
            <RadixDialog.Description className="sr-only">{title}</RadixDialog.Description>
          )}
          {children ? (
            <div className="min-h-0 overflow-y-auto px-5 pt-4 pb-1">{children}</div>
          ) : null}
          {footer ? (
            <div className="flex flex-wrap justify-end gap-2 px-5 pt-3 pb-4">{footer}</div>
          ) : (
            <div className="pb-4" />
          )}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

/** Sheet: bottom on narrow screens for content, left for the navigation drawer. */
export function Sheet({
  open,
  onOpenChange,
  title,
  children,
  side = 'bottom',
  hideTitle = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
  side?: 'bottom' | 'left';
  hideTitle?: boolean;
}) {
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 bg-ink/35" />
        <RadixDialog.Content
          className={cn(
            'fixed z-50 flex flex-col overflow-hidden border-border bg-surface shadow-[var(--shadow-pop)]',
            side === 'bottom' &&
              'inset-x-0 bottom-0 max-h-[88dvh] rounded-t-[var(--radius-panel)] border-t',
            side === 'left' && 'inset-y-0 left-0 w-[min(300px,85vw)] border-r',
          )}
        >
          <div
            className={cn(
              'flex items-center justify-between px-4 pt-3',
              hideTitle && 'absolute top-0 right-0 z-10',
            )}
          >
            <RadixDialog.Title
              className={cn('text-sm font-semibold text-ink', hideTitle && 'sr-only')}
            >
              {title}
            </RadixDialog.Title>
            <RadixDialog.Close
              className="rounded-md p-1.5 text-muted hover:bg-ink/5"
              aria-label="Close"
            >
              <X className="size-4" aria-hidden="true" />
            </RadixDialog.Close>
          </div>
          <RadixDialog.Description className="sr-only">{title}</RadixDialog.Description>
          <div className={cn('min-h-0 flex-1 overflow-y-auto', side === 'bottom' && 'p-4')}>
            {children}
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
