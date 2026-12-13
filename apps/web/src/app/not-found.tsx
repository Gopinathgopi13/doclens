import Link from 'next/link';
import { Logo } from '@/components/layout/logo';

export default function NotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 px-6 text-center">
      <Logo withName={false} />
      <h1 className="text-xl font-semibold text-ink">Page not found</h1>
      <p className="text-sm text-muted">
        The page you opened doesn’t exist or is no longer available.
      </p>
      <Link href="/overview" className="text-sm font-medium text-accent-ink hover:underline">
        Go to overview
      </Link>
    </main>
  );
}
