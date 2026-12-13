import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

export function EmptyState({
  icon: Icon,
  title,
  children,
  action,
}: {
  icon: LucideIcon;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-[var(--radius-panel)] border border-dashed border-border-strong bg-surface px-6 py-14 text-center">
      <span className="flex size-10 items-center justify-center rounded-full bg-subtle">
        <Icon className="size-5 text-muted" aria-hidden="true" />
      </span>
      <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
      {children ? <div className="max-w-md text-sm text-muted">{children}</div> : null}
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  );
}
