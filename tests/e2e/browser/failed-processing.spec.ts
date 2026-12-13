import { expect, test } from '@playwright/test';
import { blankPdf } from './blank-pdf.js';
import { documentEntry, FIXTURE, signUp } from './helpers.js';

test('a PDF without text fails with a plain reason, can be retried, and can be deleted', async ({
  page,
}) => {
  await signUp(page);
  await page.goto('/documents');
  await page.getByRole('button', { name: 'Upload PDF' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Upload a document' });
  await dialog
    .getByLabel('PDF file')
    .setInputFiles({ name: 'scan.pdf', mimeType: 'application/pdf', buffer: blankPdf() });
  await expect(dialog).toBeHidden({ timeout: 30_000 });

  const entry = documentEntry(page, /scan/);
  await expect(entry.getByText('Failed', { exact: true })).toBeVisible({ timeout: 90_000 });
  await expect(entry).toContainText('No selectable text was found');
  // Not answerable: it cannot be selected for a question.
  await entry.getByRole('button', { name: 'Actions for scan' }).click();
  await expect(page.getByRole('menuitem', { name: 'Start conversation' })).toBeDisabled();
  await page.keyboard.press('Escape');

  await entry.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByText('Processing restarted')).toBeVisible();
  await expect(entry.getByText('Failed', { exact: true })).toBeVisible({ timeout: 90_000 });

  await entry.getByRole('button', { name: 'Actions for scan' }).click();
  await page.getByRole('menuitem', { name: 'Delete document' }).click();
  await page
    .getByRole('dialog', { name: 'Delete scan?' })
    .getByRole('button', { name: 'Delete document' })
    .click();
  await expect(page.getByText('Add your first document')).toBeVisible();
});

test('when the server has no AI provider configured, uploads explain why they cannot be processed', async ({
  page,
}) => {
  await signUp(page);
  // The response a server without OPENAI_API_KEY sends (see the API integration test).
  await page.route('**/api/v1/documents', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({
            error: {
              code: 'PROVIDER_UNAVAILABLE',
              message:
                'Document processing is not configured on this server (no AI provider key is set), so new PDFs cannot be processed. Existing documents can still be opened and deleted.',
              requestId: 'e2e',
            },
          }),
        })
      : route.continue(),
  );
  await page.goto('/documents');
  await page.getByRole('button', { name: 'Upload PDF' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Upload a document' });
  await dialog.getByLabel('PDF file').setInputFiles(FIXTURE);
  const alert = dialog
    .getByRole('alert')
    .filter({ hasText: 'Document processing is not available' });
  await expect(alert).toBeVisible();
  await expect(alert).toContainText('no AI provider key is set');
  await page.keyboard.press('Escape');
  await expect(page.getByText('Add your first document')).toBeVisible();
});
