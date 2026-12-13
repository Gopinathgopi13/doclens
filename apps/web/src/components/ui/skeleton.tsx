import { cn } from './cn';

/** Placeholder block shown while content loads (hidden from assistive technology). */
export function Skeleton({ className }: { className?: string }) {
  return (
    <div aria-hidden="true" className={cn('animate-skeleton rounded-md bg-border/80', className)} />
  );
}
