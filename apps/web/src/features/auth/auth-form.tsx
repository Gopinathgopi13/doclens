'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import {
  loginRequestSchema,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  signupRequestSchema,
} from '@doclens/contracts';
import { Check } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import type { z } from 'zod';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { Field } from '@/components/ui/field';
import { ApiError, errorMessage } from '@/lib/api';
import { safeNext } from '@/lib/safe-redirect';
import { useLogin, useMe, useSignup } from './hooks';

type Mode = 'login' | 'signup';
type Values = z.input<typeof signupRequestSchema>;

const copy = {
  login: {
    title: 'Sign in to DocLens',
    subtitle: 'Ask questions about your PDFs and check every answer against its source.',
    action: 'Sign in',
    switchText: 'New to DocLens?',
    switchLink: 'Create an account',
    switchHref: '/signup',
  },
  signup: {
    title: 'Create your account',
    subtitle: 'Upload PDFs, ask questions, and see the exact page every answer comes from.',
    action: 'Create account',
    switchText: 'Already have an account?',
    switchLink: 'Sign in',
    switchHref: '/login',
  },
} satisfies Record<Mode, Record<string, string>>;

function PasswordGuidance({ password }: { password: string }) {
  const length = password.length; // same measure as the shared Zod schema
  const ok = length >= PASSWORD_MIN_LENGTH && length <= PASSWORD_MAX_LENGTH;
  return (
    <p className={cn('flex items-center gap-1.5', ok && 'text-ready')}>
      <Check className={cn('size-3.5', !ok && 'opacity-40')} aria-hidden="true" />
      At least {PASSWORD_MIN_LENGTH} characters. A short phrase of a few words works well.
    </p>
  );
}

/** Plain-language field errors (the shared schemas stay the single source of the rules). */
function fieldMessage(issue: z.core.$ZodRawIssue): string {
  if (issue.path?.[0] === 'email') return 'Enter a valid email address, like name@example.com.';
  if (issue.code === 'too_big') return `Use at most ${String(PASSWORD_MAX_LENGTH)} characters.`;
  if (issue.code === 'too_small' && issue.minimum === 1) return 'Enter your password.';
  if (issue.code === 'too_small') return `Use at least ${String(PASSWORD_MIN_LENGTH)} characters.`;
  return 'Check this field.';
}

/**
 * Sign-in and sign-up. The session is an HttpOnly cookie set by the API: nothing is stored by
 * this code. After success the user returns to `next` only if it is a same-origin path.
 */
export function AuthForm({
  mode,
  next,
  expired,
}: {
  mode: Mode;
  next: string | null;
  expired: boolean;
}) {
  const router = useRouter();
  const me = useMe();
  const login = useLogin();
  const signup = useSignup();
  const mutation = mode === 'login' ? login : signup;
  const form = useForm<Values>({
    resolver: zodResolver(mode === 'login' ? loginRequestSchema : signupRequestSchema, {
      error: fieldMessage,
    }),
    defaultValues: { email: '', password: '' },
    mode: 'onTouched',
  });
  const password = useWatch({ control: form.control, name: 'password' });
  const text = copy[mode];
  const destination = safeNext(next);
  const otherHref = next
    ? `${text.switchHref}?next=${encodeURIComponent(destination)}`
    : text.switchHref;

  // Already signed in (e.g. back button after sign-in): go to the workspace.
  useEffect(() => {
    if (me.data && !mutation.isPending) router.replace(destination);
  }, [me.data, mutation.isPending, router, destination]);

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      await mutation.mutateAsync({ email: values.email, password: values.password });
      router.replace(destination);
    } catch (error) {
      // Field-level server errors are mapped onto the form; others show in the banner.
      if (error instanceof ApiError && error.details) {
        for (const detail of error.details) {
          if (detail.path === 'email' || detail.path === 'password') {
            form.setError(detail.path, { message: detail.message });
          }
        }
      }
    }
  });

  return (
    <form onSubmit={(event) => void onSubmit(event)} noValidate className="flex flex-col gap-5">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-ink">{text.title}</h1>
        <p className="mt-1.5 text-sm text-muted">{text.subtitle}</p>
      </div>
      {expired && !mutation.isError ? (
        <Alert tone="neutral">
          Your session ended. Sign in again to continue where you left off.
        </Alert>
      ) : null}
      {mutation.isError ? <Alert>{errorMessage(mutation.error)}</Alert> : null}
      <Field
        label="Email"
        type="email"
        autoComplete="email"
        inputMode="email"
        spellCheck={false}
        error={form.formState.errors.email?.message}
        {...form.register('email')}
      />
      <Field
        label="Password"
        type="password"
        revealable
        autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
        hint={mode === 'signup' ? <PasswordGuidance password={password} /> : undefined}
        error={form.formState.errors.password?.message}
        {...form.register('password')}
      />
      <Button type="submit" pending={mutation.isPending} className="w-full">
        {mutation.isPending
          ? mode === 'login'
            ? 'Signing in…'
            : 'Creating account…'
          : text.action}
      </Button>
      <p className="text-[13px] text-muted">
        {text.switchText}{' '}
        <Link
          href={otherHref}
          className="font-medium text-accent-ink underline-offset-4 hover:underline"
        >
          {text.switchLink}
        </Link>
      </p>
    </form>
  );
}
