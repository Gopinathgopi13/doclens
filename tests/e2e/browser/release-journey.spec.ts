import { expect, test, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import {
  ask,
  chooseAllDocuments,
  cspViolations,
  documentEntry,
  FIXTURE,
  QUESTION,
  signIn,
  signUp,
  uniqueEmail,
  uploadFromLibrary,
} from './helpers.js';

/** Same synthetic policy, revised: the inpatient limit changed from 50,000 to 75,000 dollars. */
const FIXTURE_V2 = fileURLToPath(new URL('../fixtures/policy-v2.pdf', import.meta.url));

async function signOut(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^Account:/ }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
}

/**
 * Release verification: the whole product journey through the real UI, in order (register,
 * sign in, upload, status, preview, ask, cite, page, follow-up, abstain, replace, answer from
 * the new version only, delete, removal of dependents, sign out, another user's isolation).
 */
test('release journey: from sign-up to deletion, with another account isolated', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const csp = cspViolations(page);
  const origin = new URL(test.info().project.use.baseURL ?? '').origin;

  // 1–2. Register, sign out, sign in again with the same credentials.
  const owner = await signUp(page, uniqueEmail('owner'));
  await signOut(page);
  await signIn(page, owner);
  await expect(page).toHaveURL(/\/overview$/);

  // 3–4. Upload a three-page PDF; it is accepted as processing, then becomes ready.
  const uploaded = page.waitForResponse(
    (r) => r.url().endsWith('/api/v1/documents') && r.request().method() === 'POST',
  );
  await uploadFromLibrary(page, FIXTURE);
  const accepted = (await (await uploaded).json()) as {
    document: { id: string; status: string };
  };
  expect(accepted.document.status).toBe('processing');
  const documentId = accepted.document.id;
  const row = documentEntry(page, /policy/);
  await expect(row.getByText('Ready', { exact: true })).toBeVisible({ timeout: 90_000 });
  await expect(row).toContainText('v1');

  // 5. Preview the original PDF.
  await row.getByRole('button', { name: 'Actions for policy' }).click();
  await page.getByRole('menuitem', { name: 'Preview' }).click();
  const preview = page.getByRole('dialog', { name: 'policy' });
  await expect(preview.getByText('Page 1 of 3')).toBeVisible();
  await expect(preview.getByRole('img', { name: 'Page 1 of the original PDF' })).toBeVisible();
  await page.keyboard.press('Escape');

  // 6–8. New conversation, choose documents, ask a factual question.
  await page.getByRole('link', { name: 'New conversation' }).first().click();
  await chooseAllDocuments(page);
  await expect(page.getByRole('list', { name: 'Documents in scope' })).toContainText('policy');
  await ask(page, QUESTION);
  await expect(page).toHaveURL(/\/conversations\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  const answers = page.getByRole('article', { name: 'Answer' });
  await expect(answers.first()).toContainText('50,000 dollars');

  // 9–10. Inspect the citation and open the cited page.
  const inspector = page.getByRole('complementary', { name: 'Source' });
  await expect(inspector).toContainText('Version 1, page 2');
  await expect(inspector.locator('blockquote')).toHaveText(/annual limit of 50,000 dollars/);
  await inspector.getByRole('button', { name: 'Open page 2' }).click();
  await expect(inspector.getByText('Page 2 of 3')).toBeVisible();

  // 11. Follow-up in the same conversation.
  await ask(page, 'When must claims be submitted?');
  await expect(answers.nth(1)).toContainText('90 days', { timeout: 60_000 });

  // 12. Unsupported question: declined, no sources.
  await ask(page, 'What is the dental coverage limit for orthodontic treatment?');
  await expect(page.getByText('Not found in the selected documents', { exact: true })).toBeVisible({
    timeout: 60_000,
  });
  const firstConversation = page.url();

  // 13. Upload a replacement with changed information.
  await page.getByRole('link', { name: 'Documents' }).click();
  await row.getByRole('button', { name: 'Actions for policy' }).click();
  await page.getByRole('menuitem', { name: 'Upload replacement' }).click();
  const replace = page.getByRole('dialog', { name: /Upload a replacement/ });
  await replace.getByLabel('PDF file').setInputFiles(FIXTURE_V2);
  await expect(replace).toBeHidden({ timeout: 30_000 });
  await expect(row).toContainText('v2', { timeout: 90_000 });
  await expect(row.getByText('Ready', { exact: true })).toBeVisible();

  // The conversation that used version 1 was removed with it.
  await page.goto(firstConversation);
  await expect(page.getByText('This conversation no longer exists')).toBeVisible();

  // 14. New answers come from version 2 only.
  await page.goto(`/conversations/new?documents=${documentId}`);
  await ask(page, QUESTION);
  await expect(page).toHaveURL(/\/conversations\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  await expect(answers.first()).toContainText('75,000 dollars');
  await expect(answers.first()).not.toContainText('50,000');
  await expect(inspector).toContainText('Version 2, page 2');
  const secondConversation = page.url();

  // Meanwhile, another account sees none of it (separate browser session).
  const otherContext = await browser.newContext();
  const other = await otherContext.newPage();
  const otherEmail = await signUp(other, uniqueEmail('other'));
  await other.goto(secondConversation);
  await expect(other.getByText('This conversation no longer exists')).toBeVisible();
  await expect(other.getByRole('article', { name: 'Answer' })).toHaveCount(0);
  expect((await other.request.get(`/api/v1/documents/${documentId}/preview`)).status()).toBe(404);
  await other.goto('/documents');
  await expect(other.getByText('Add your first document')).toBeVisible();
  await otherContext.close();

  // 15. Delete the document.
  await page.getByRole('link', { name: 'Documents' }).click();
  await row.getByRole('button', { name: 'Actions for policy' }).click();
  await page.getByRole('menuitem', { name: 'Delete document' }).click();
  await page
    .getByRole('dialog', { name: 'Delete policy?' })
    .getByRole('button', { name: 'Delete document' })
    .click();
  await expect(page.getByText('Add your first document')).toBeVisible();

  // 16. Dependent conversations and document data are gone.
  await expect(
    page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /annual limit/ }),
  ).toHaveCount(0);
  await page.goto(secondConversation);
  await expect(page.getByText('This conversation no longer exists')).toBeVisible();
  expect((await page.request.get(`/api/v1/documents/${documentId}/preview`)).status()).toBe(404);
  const conversations = (await (await page.request.get('/api/v1/conversations')).json()) as {
    conversations: unknown[];
  };
  expect(conversations.conversations).toEqual([]);

  // 17–18. Sign out; the other user signs in here and sees an empty, separate workspace.
  await signOut(page);
  await signIn(page, otherEmail);
  await expect(page).toHaveURL(/\/overview$/);
  await expect(page.getByRole('heading', { name: 'Get started' })).toBeVisible();
  await page.goto(firstConversation);
  await expect(page.getByText('This conversation no longer exists')).toBeVisible();
  expect(new URL(page.url()).origin).toBe(origin);

  expect(csp).toEqual([]);
});
