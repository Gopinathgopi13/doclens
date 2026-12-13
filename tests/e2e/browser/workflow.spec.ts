import { expect, test } from '@playwright/test';
import {
  ask,
  chooseAllDocuments,
  cspViolations,
  documentEntry,
  FIXTURE,
  QUESTION,
  signUp,
  uploadAndWaitReady,
} from './helpers.js';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

test('upload → preview → ask → inspect citation → follow-up → retry → rename → replace → delete', async ({
  page,
}) => {
  const csp = cspViolations(page);
  await signUp(page);
  await uploadAndWaitReady(page);
  const row = documentEntry(page, /policy/);
  await expect(row).toContainText('v1');
  await expect(row).toContainText('3');

  // Preview the authenticated PDF with page and zoom controls.
  await row.getByRole('button', { name: 'Actions for policy' }).click();
  await page.getByRole('menuitem', { name: 'Preview' }).click();
  const preview = page.getByRole('dialog', { name: 'policy' });
  await expect(preview.getByText('Page 1 of 3')).toBeVisible();
  await preview.getByRole('button', { name: 'Next page' }).click();
  await expect(preview.getByText('Page 2 of 3')).toBeVisible();
  await preview.getByRole('button', { name: 'Zoom in' }).click();
  await expect(preview.getByRole('button', { name: /Zoom 125 percent/ })).toBeVisible();
  await page.keyboard.press('Escape');

  // Start a conversation from the document: the scope is preselected and visible.
  await row.getByRole('button', { name: 'Actions for policy' }).click();
  await page.getByRole('menuitem', { name: 'Start conversation' }).click();
  await expect(page).toHaveURL(/\/conversations\/new\?documents=/);
  await expect(page.getByRole('list', { name: 'Documents in scope' })).toContainText('policy');
  await ask(page, QUESTION);
  await expect(page).toHaveURL(/\/conversations\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  const conversationUrl = page.url();
  await expect(page.getByRole('article', { name: 'Answer' })).toContainText('50,000 dollars');

  // The first source opens in the inspector: file, version, page, verbatim excerpt, real page.
  const inspector = page.getByRole('complementary', { name: 'Source' });
  await expect(inspector).toContainText('Version 1, page 2');
  await expect(inspector.locator('blockquote')).toHaveText(/annual limit of 50,000 dollars/);
  await inspector.getByRole('button', { name: 'Open page 2' }).click();
  await expect(inspector.getByText('Page 2 of 3')).toBeVisible();
  await expect(inspector.getByRole('img', { name: 'Page 2 of the original PDF' })).toBeVisible();

  // Copy keeps the sources with the answer.
  await page.getByRole('button', { name: 'Copy' }).first().click();
  await expect(page.getByText('Answer copied')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
    'Sources:\n[1] policy.pdf, page 2',
  );

  // Follow-up question in the same conversation and scope.
  await ask(page, 'When must claims be submitted?');
  await expect(page.getByRole('article', { name: 'Answer' }).nth(1)).toContainText('90 days');
  await page.getByRole('button', { name: /^Source 1: policy\.pdf, page 3/ }).click();
  await expect(inspector).toContainText('Version 1, page 3');

  // A failed request keeps the question and retries with the same Idempotency-Key.
  const keys: string[] = [];
  await page.route('**/api/v1/conversations/*/messages', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    keys.push(route.request().headers()['idempotency-key'] ?? '');
    if (keys.length === 1) {
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { code: 'SERVICE_UNAVAILABLE', message: 'The server is busy.', requestId: 'e2e' },
        }),
      });
    }
    return route.continue();
  });
  await ask(page, 'Is there a copayment for outpatient visits?');
  await expect(page.getByRole('alert').filter({ hasText: 'DocLens is busy' })).toBeVisible();
  await expect(page.getByText('Is there a copayment for outpatient visits?')).toBeVisible();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('article', { name: 'Answer' }).nth(2)).toContainText('25 dollars', {
    timeout: 60_000,
  });
  expect(keys).toHaveLength(2);
  expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
  expect(keys[1]).toBe(keys[0]);
  await page.unroute('**/api/v1/conversations/*/messages');

  // Rename.
  await page.getByRole('button', { name: 'Conversation actions' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page
    .getByRole('dialog', { name: 'Rename conversation' })
    .getByLabel('Name')
    .fill('Coverage limits');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'Coverage limits' })).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Coverage limits' }),
  ).toBeVisible();

  // Replace: the dialog explains the lifecycle before anything happens.
  await page.getByRole('link', { name: 'Documents' }).click();
  await documentEntry(page, /policy/)
    .getByRole('button', { name: 'Actions for policy' })
    .click();
  await page.getByRole('menuitem', { name: 'Upload replacement' }).click();
  const replace = page.getByRole('dialog', { name: /Upload a replacement/ });
  await expect(replace).toContainText(
    'Version 1 keeps answering questions while the new file is processed',
  );
  await expect(replace).toContainText('conversations that used this document are deleted');
  await expect(replace).toContainText('If processing fails, version 1 stays active');
  await replace.getByLabel('PDF file').setInputFiles(FIXTURE);
  await expect(replace).toBeHidden({ timeout: 30_000 });
  await expect(documentEntry(page, /policy/)).toContainText('v2', { timeout: 90_000 });
  await expect(documentEntry(page, /policy/).getByText('Ready', { exact: true })).toBeVisible();

  // The conversation that used version 1 is gone, and the UI explains why.
  await expect(
    page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Coverage limits' }),
  ).toHaveCount(0);
  await page.goto(conversationUrl);
  await expect(page.getByText('This conversation no longer exists')).toBeVisible();

  // Delete explains its consequences and needs confirmation.
  await page.getByRole('link', { name: 'Documents' }).click();
  await documentEntry(page, /policy/)
    .getByRole('button', { name: 'Actions for policy' })
    .click();
  await page.getByRole('menuitem', { name: 'Delete document' }).click();
  const remove = page.getByRole('dialog', { name: 'Delete policy?' });
  await expect(remove).toContainText('every conversation that used it');
  await remove.getByRole('button', { name: 'Delete document' }).click();
  await expect(page.getByText('Add your first document')).toBeVisible();
  await expect(page.getByText('Deleted policy')).toBeVisible();

  expect(csp).toEqual([]);
});

test('an unsupported question is declined without sources', async ({ page }) => {
  await signUp(page);
  await uploadAndWaitReady(page);
  await page.getByRole('link', { name: 'New conversation' }).first().click();
  await chooseAllDocuments(page);
  await page
    .getByLabel('Your question')
    .fill('What is the dental coverage limit for orthodontic treatment?');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Not found in the selected documents')).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByRole('list', { name: 'Sources' })).toHaveCount(0);
});

test('a conversation cannot be asked without a ready document', async ({ page }) => {
  await signUp(page);
  await page.goto('/conversations/new');
  await expect(page.getByText('Upload a document first')).toBeVisible();
  await page.getByLabel('Your question').fill('Anything?');
  await expect(page.getByRole('button', { name: 'Ask' })).toBeDisabled();
});

test('an open conversation whose document is deleted elsewhere stops showing its answers', async ({
  page,
}) => {
  await signUp(page);
  await uploadAndWaitReady(page);
  await page.goto('/conversations/new');
  await chooseAllDocuments(page);
  await ask(page, QUESTION);
  await expect(
    page.getByRole('complementary', { name: 'Source' }).locator('blockquote'),
  ).toContainText('50,000');

  // Another tab deletes the document (same session, same origin).
  const list = await page.request.get('/api/v1/documents');
  const { documents } = (await list.json()) as { documents: { id: string }[] };
  const removed = await page.request.delete(`/api/v1/documents/${documents[0]?.id ?? ''}`, {
    headers: { origin: new URL(page.url()).origin },
  });
  expect(removed.status()).toBe(204);

  // Returning to this tab refetches: the removal is explained and no stale answer or source remains.
  // (The browser fires visibilitychange on window when the tab becomes visible again.)
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByText('This conversation no longer exists')).toBeVisible();
  await expect(page.getByRole('article', { name: 'Answer' })).toHaveCount(0);
  await expect(page.locator('blockquote')).toHaveCount(0);
});
