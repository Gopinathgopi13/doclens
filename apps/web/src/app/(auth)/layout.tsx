import type { ReactNode } from 'react';
import { Logo } from '@/components/layout/logo';

/**
 * Sign-in layout: the form, and beside it (wide screens) a labelled example of what an answer
 * looks like. The example is illustrative product copy, not user data.
 */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="grid min-h-dvh bg-surface lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <section className="flex flex-col px-6 py-8 sm:px-10">
        <Logo />
        <div className="flex flex-1 items-center justify-center py-10">
          <div className="w-full max-w-[22rem]">{children}</div>
        </div>
        <p className="text-xs text-muted">
          Your documents are private to your account. Questions and matching passages are sent to
          the AI provider to write answers.
        </p>
      </section>
      <section
        aria-label="Example answer"
        className="hidden items-center justify-center border-l border-border bg-canvas px-12 lg:flex"
      >
        <div className="w-full max-w-md">
          <p className="mb-3 text-xs font-medium text-muted">Example</p>
          <div className="rounded-[var(--radius-panel)] border border-border bg-surface p-5 shadow-[var(--shadow-panel)]">
            <p className="text-[13px] text-muted">What is the annual limit for inpatient care?</p>
            <p className="mt-3 text-[15px] leading-relaxed text-ink">
              Inpatient expenses are covered up to an annual limit of 50,000 dollars.
              <span className="ml-1 inline-flex size-5 items-center justify-center rounded-full bg-accent text-[11px] font-semibold text-white">
                1
              </span>
            </p>
            <div className="mt-4 border-l-2 border-accent bg-subtle px-3 py-2.5">
              <p className="text-[13px] leading-relaxed text-ink">
                “Inpatient expenses are covered up to an annual limit of 50,000 dollars.”
              </p>
              <p className="mt-1.5 text-xs text-muted">policy.pdf, version 1, page 2</p>
            </div>
          </div>
          <h2 className="mt-8 text-lg font-semibold tracking-tight text-ink">
            Answers you can check
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            Every answer quotes the exact passage it relies on and opens the original page. When
            your documents don’t say, DocLens tells you instead of guessing.
          </p>
        </div>
      </section>
    </main>
  );
}
