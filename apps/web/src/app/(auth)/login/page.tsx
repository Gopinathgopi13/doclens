import type { Metadata } from 'next';
import { AuthForm } from '@/features/auth/auth-form';

export const metadata: Metadata = { title: 'Sign in' };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[]; expired?: string | string[] }>;
}) {
  const params = await searchParams;
  return (
    <AuthForm
      mode="login"
      next={typeof params.next === 'string' ? params.next : null}
      expired={params.expired === '1'}
    />
  );
}
