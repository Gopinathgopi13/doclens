import { expect, test } from '@playwright/test';
import { blankPdf } from './blank-pdf.js';
import { documentEntry, signUp } from './helpers.js';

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
