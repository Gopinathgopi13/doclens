'use client';

import { Button } from '@/components/ui/button';

/** Route-level error boundary: a recoverable message, never a stack trace. */
export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 px-6 text-center">
      <h1 className="text-xl font-semibold text-ink">This page couldn’t be displayed</h1>
      <p className="text-sm text-muted">Try again. If it keeps happening, reload the page.</p>
      <Button onClick={reset}>Try again</Button>
    </main>
  );
}
