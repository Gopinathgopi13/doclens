import { expect, test } from '@playwright/test';
import {
  documentEntry,
  PASSWORD,
  signIn,
  signUp,
  uniqueEmail,
  uploadAndWaitReady,
} from './helpers.js';

test('sign-up validates the form, guides the password and can reveal it', async ({ page }) => {
  await page.goto('/signup');
  await page.getByLabel('Email').fill('not-an-email');
  const password = page.getByLabel('Password', { exact: true });
  await password.fill('short');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByLabel('Email')).toHaveAttribute('aria-invalid', 'true');
  await expect(password).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText('Enter a valid email address')).toBeVisible();
  await expect(page.getByText('Use at least 12 characters.')).toBeVisible();

  await expect(password).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: 'Show password' }).click();
  await expect(password).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Hide password' }).click();
  await expect(password).toHaveAttribute('type', 'password');
});

test('workspace routes require a session and return to the requested page after sign-in', async ({
  page,
}) => {
  const email = await signUp(page);
  await page.getByRole('button', { name: /^Account:/ }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);

  // Signed out: workspace pages redirect to sign-in, keeping the destination.
  await page.goto('/documents');
  await expect(page).toHaveURL(/\/login\?next=%2Fdocuments$/);
  await signIn(page, email);
  await expect(page).toHaveURL(/\/documents$/);
  await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();
});

test('unsafe "next" destinations are ignored after sign-in', async ({ page }) => {
  const email = await signUp(page);
  // Includes dot-segment forms that normalize to a protocol-relative URL ("//evil.example").
  for (const next of ['//evil.example/steal', '/.//evil.example', '/%2e//evil.example']) {
    await page.context().clearCookies();
    await page.goto(`/login?next=${encodeURIComponent(next)}`);
    await signIn(page, email);
    // Exactly the app's own overview page: same origin, no path smuggled in.
    await expect(page).toHaveURL(new URL('/overview', test.info().project.use.baseURL).href);
  }
});

test('a failed sign-out says so and keeps the user signed in', async ({ page }) => {
  await signUp(page);
  await page.route('**/api/v1/auth/logout', (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { code: 'SERVICE_UNAVAILABLE', message: 'Busy.', requestId: 'e2e' },
      }),
    }),
  );
  await page.getByRole('button', { name: /^Account:/ }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Couldn’t sign out' })).toBeVisible();
  await expect(page).toHaveURL(/\/overview$/);
});

test('an expired session sends the user to sign in and back', async ({ page, context }) => {
  const email = await signUp(page);
  await page.goto('/documents');
  await expect(page.getByText('Add your first document')).toBeVisible();
  // Simulate expiry: the browser still has a session cookie, but the server no longer accepts it.
  const cookies = await context.cookies();
  await context.clearCookies();
  await context.addCookies(cookies.map((c) => ({ ...c, value: 'expired-session-token' })));
  // Overview loads data not cached yet, so the next request meets the rejected session.
  await page.getByRole('link', { name: 'Overview', exact: true }).click();
  await expect(page).toHaveURL(/\/login\?expired=1&next=%2Foverview$/);
  await expect(page.getByText('Your session ended')).toBeVisible();
  await signIn(page, email);
  await expect(page).toHaveURL(/\/overview$/);
});

test('one account’s documents never appear in another account’s session', async ({ page }) => {
  await signUp(page, uniqueEmail('owner'));
  await uploadAndWaitReady(page);
  await expect(documentEntry(page, /policy/)).toBeVisible();
  await page.getByRole('button', { name: /^Account:/ }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);

  // Same tab, no reload: a different user signs in.
  await page.getByRole('link', { name: 'Create an account' }).click();
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
  await expect(page).toHaveURL(/\/signup$/);
  await page.getByLabel('Email').fill(uniqueEmail('other'));
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Get started' })).toBeVisible();
  await page.getByRole('link', { name: 'Documents' }).click();
  await expect(page.getByText('Add your first document')).toBeVisible();
  await expect(page.getByText('policy.pdf')).toHaveCount(0);
});
