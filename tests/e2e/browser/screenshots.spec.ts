import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ask,
  chooseAllDocuments,
  documentEntry,
  QUESTION,
  signUp,
  uploadAndWaitReady,
} from './helpers.js';

/** Captures review screenshots into docs/screenshots (CAPTURE_SCREENSHOTS=1 only). */
const DIR = fileURLToPath(new URL('../../../docs/screenshots/', import.meta.url));

test('capture screens', async ({ page }, info) => {
  mkdirSync(DIR, { recursive: true });
  const shot = (name: string) =>
    page.screenshot({ path: `${DIR}${info.project.name}-${name}.png` });
  await page.goto('/signup');
  await shot('signup');
  await signUp(page);
  await shot('overview-empty');
  await uploadAndWaitReady(page);
  await shot('documents');
  const actions = documentEntry(page, /policy/).getByRole('button', { name: 'Actions for policy' });
  await actions.click();
  await page.getByRole('menuitem', { name: 'Preview' }).click();
  await expect(page.getByRole('img', { name: 'Page 1 of the original PDF' })).toBeVisible();
  await page.waitForTimeout(500);
  await shot('preview');
  await page.keyboard.press('Escape');
  await actions.click();
  await page.getByRole('menuitem', { name: 'Upload replacement' }).click();
  await expect(page.getByRole('dialog', { name: /Upload a replacement/ })).toBeVisible();
  await page.waitForTimeout(300);
  await shot('replace-dialog');
  await page.keyboard.press('Escape');
  await page.goto('/conversations/new');
  await chooseAllDocuments(page);
  await ask(page, QUESTION);
  await expect(page).toHaveURL(/\/conversations\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  await ask(page, 'When must claims be submitted?');
  await expect(page.getByText(/90 days/).first()).toBeVisible({ timeout: 60_000 });
  await page
    .getByRole('button', { name: /^Source 1: policy\.pdf, page 2/ })
    .first()
    .click();
  await page.getByRole('button', { name: 'Open page 2' }).click();
  await expect(page.getByText('Page 2 of 3')).toBeVisible();
  await page.waitForTimeout(800);
  await shot('conversation');
  if (info.project.name === 'mobile') {
    await page.keyboard.press('Escape'); // close the source sheet
    await page.getByRole('button', { name: 'Open menu' }).click();
    await shot('navigation');
    await page.keyboard.press('Escape');
  }
  await ask(page, 'What is the dental coverage limit for orthodontic treatment?');
  await expect(page.getByText('Not found in the selected documents', { exact: true })).toBeVisible({
    timeout: 60_000,
  });
  await page.waitForTimeout(500);
  await shot('abstention');
  await page.goto('/overview');
  await expect(page.getByText('Recent conversations')).toBeVisible();
  await page.waitForTimeout(500);
  await shot('overview');
});
