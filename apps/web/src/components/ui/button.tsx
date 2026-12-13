import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { cn } from './cn';
import { Spinner } from './spinner';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-ghost';

const variants: Record<Variant, string> = {
  primary:
    'bg-accent text-white shadow-[var(--shadow-panel)] hover:bg-accent-ink disabled:bg-accent/45',
  secondary:
    'bg-surface text-ink border border-border-strong shadow-[var(--shadow-panel)] hover:bg-subtle disabled:text-muted disabled:hover:bg-surface',
  ghost: 'text-ink hover:bg-ink/[0.05] disabled:text-muted/70 disabled:hover:bg-transparent',
  danger: 'bg-danger text-white hover:bg-danger/90 disabled:bg-danger/50',
  'danger-ghost': 'text-danger hover:bg-danger-soft disabled:text-muted',
};

const sizes = {
  sm: 'h-8 px-2.5 text-[13px] gap-1.5',
  md: 'h-9 px-3.5 text-sm gap-2',
  icon: 'size-8 p-0',
} as const;

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: keyof typeof sizes;
  /** Shows a spinner and disables the button while an action is pending. */
  pending?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'primary',
    size = 'md',
    pending = false,
    disabled,
    className,
    children,
    type = 'button',
    ...props
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-[var(--radius-control)] font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed',
        sizes[size],
        variants[variant],
        className,
      )}
      {...props}
    >
      {pending ? <Spinner className="size-3.5" /> : null}
      {children}
    </button>
  );
});
