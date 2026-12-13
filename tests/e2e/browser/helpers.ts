import { expect, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';

export const FIXTURE = fileURLToPath(new URL('../fixtures/policy.pdf', import.meta.url));
export const PASSWORD = 'correct horse battery staple';
export const QUESTION = 'What is the annual limit for inpatient expenses?';

export function uniqueEmail(prefix = 'e2e'): string {
  return `${prefix}-${String(Date.now())}-${String(Math.floor(Math.random() * 1e6))}@example.test`;
}

export async function signUp(page: Page, email = uniqueEmail()): Promise<string> {
  await page.goto('/signup');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/overview$/);
  return email;
}

export async function signIn(page: Page, email: string): Promise<void> {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

/** Collects Content-Security-Policy violations reported in the console. */
export function cspViolations(page: Page): string[] {
  const violations: string[] = [];
  page.on('console', (message) => {
    if (/Content Security Policy|Content-Security-Policy/i.test(message.text()))
      violations.push(message.text());
  });
  return violations;
}

/** Visible document entries: table rows on desktop/tablet, cards on phones. */
export function documentEntry(page: Page, name: string | RegExp) {
  const wide = (page.viewportSize()?.width ?? 1440) >= 768;
  return wide
    ? page.getByRole('row', { name })
    : page
        .getByRole('list', { name: 'Your documents' })
        .getByRole('listitem')
        .filter({ hasText: name });
}

export async function uploadFromLibrary(page: Page, file = FIXTURE): Promise<void> {
  await page.goto('/documents');
  await page.getByRole('button', { name: 'Upload PDF' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Upload a document' });
  await dialog.getByLabel('PDF file').setInputFiles(file);
  await expect(dialog).toBeHidden({ timeout: 30_000 });
}

export async function uploadAndWaitReady(page: Page): Promise<void> {
  await uploadFromLibrary(page);
  await expect(documentEntry(page, /policy/).getByText('Ready', { exact: true })).toBeVisible({
    timeout: 90_000,
  });
}

export async function chooseAllDocuments(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^Documents in scope/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Documents to search' });
  await dialog.getByRole('button', { name: 'Select all ready' }).click();
  await dialog.getByRole('button', { name: 'Done' }).click();
}

export async function ask(page: Page, question: string): Promise<void> {
  await page.getByLabel('Your question').fill(question);
  await page.getByRole('button', { name: 'Ask' }).click();
}

/** Horizontal overflow of the page and of the scrolling main region (0 or less = none). */
export async function noHorizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(() =>
    Math.max(
      ...[document.documentElement, document.getElementById('main')]
        .filter((el): el is HTMLElement => el !== null)
        .map((el) => el.scrollWidth - el.clientWidth),
    ),
  );
}
