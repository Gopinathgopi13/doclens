import { AlertCircle, Info, Loader } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './cn';

const icons = { danger: AlertCircle, progress: Loader, neutral: Info } as const;

/** Inline message. Errors use role=alert so they are announced where they happen. */
export function Alert({
  tone = 'danger',
  title,
  children,
  action,
  className,
}: {
  tone?: 'danger' | 'progress' | 'neutral';
  title?: string;
  children: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  const Icon = icons[tone];
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn(
        'flex flex-wrap items-start gap-x-3 gap-y-2 rounded-[var(--radius-control)] border px-3 py-2.5 text-[13px] leading-relaxed',
        tone === 'danger' && 'border-danger/25 bg-danger-soft text-danger',
        tone === 'progress' && 'border-progress/25 bg-progress-soft text-progress',
        tone === 'neutral' && 'border-border bg-subtle text-ink',
        className,
      )}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        {title ? <p className="font-medium">{title}</p> : null}
        <div className={cn(title && 'opacity-90')}>{children}</div>
      </div>
      {action ? <div className="flex shrink-0 gap-2">{action}</div> : null}
    </div>
  );
}
