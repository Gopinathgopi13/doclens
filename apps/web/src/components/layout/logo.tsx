import { cn } from '@/components/ui/cn';

/** DocLens mark: a page with a lens over its lower corner. */
export function Logo({ className, withName = true }: { className?: string; withName?: boolean }) {
  return (
    <span className={cn('inline-flex items-center gap-2 text-ink', className)}>
      <svg viewBox="0 0 24 24" className="size-6 shrink-0" aria-hidden="true">
        <rect x="3" y="2" width="14" height="18" rx="3" fill="var(--color-accent)" />
        <path d="M7 7h6M7 10.5h4" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
        <circle
          cx="15.5"
          cy="15.5"
          r="4"
          fill="var(--color-surface)"
          stroke="var(--color-ink)"
          strokeWidth="1.8"
        />
        <path
          d="m18.5 18.5 2.8 2.8"
          stroke="var(--color-ink)"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      </svg>
      {withName ? <span className="text-[15px] font-semibold tracking-tight">DocLens</span> : null}
    </span>
  );
}
