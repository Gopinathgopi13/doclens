import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ask, chooseAllDocuments, QUESTION, signUp, uploadAndWaitReady } from './helpers.js';

async function expectNoSeriousViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  const serious = results.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  expect(serious.map((v) => `${label}: ${v.id}: ${v.help} (${String(v.nodes.length)})`)).toEqual(
    [],
  );
}

test('auth pages meet WCAG 2.1 AA (axe, serious and critical)', async ({ page }) => {
  for (const path of ['/login', '/signup', '/login?expired=1']) {
    await page.goto(path);
    await expectNoSeriousViolations(page, path);
  }
});

test('workspace screens and dialogs meet WCAG 2.1 AA', async ({ page }) => {
  await signUp(page);
  await expectNoSeriousViolations(page, 'overview (first run)');
  await uploadAndWaitReady(page);
  await expectNoSeriousViolations(page, 'documents');
  await page.getByRole('button', { name: 'Upload PDF' }).first().click();
  await expectNoSeriousViolations(page, 'upload dialog');
  await page.keyboard.press('Escape');
  await page.goto('/conversations/new');
  await chooseAllDocuments(page);
  await ask(page, QUESTION);
  await expect(page.getByRole('article', { name: 'Answer' })).toBeVisible({ timeout: 60_000 });
  await expectNoSeriousViolations(page, 'conversation with source');
  await page.goto('/overview');
  await expect(page.getByText('Recent conversations')).toBeVisible();
  await expectNoSeriousViolations(page, 'overview');
  await page.goto('/conversations');
  await expectNoSeriousViolations(page, 'conversation list');
});

test('keyboard: skip link, menus and dialogs work without a mouse', async ({ page }) => {
  await signUp(page);
  await uploadAndWaitReady(page);

  // First Tab reaches the skip link, which moves focus to the main content.
  await page.goto('/documents');
  await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main')).toBeFocused();

  // Row actions: open with Enter, move with arrows, close with Escape (focus returns).
  const trigger = page.getByRole('button', { name: 'Actions for policy' }).first();
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Preview' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Start conversation' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();

  // Dialog: focus is trapped inside and Escape closes it.
  await page.getByRole('button', { name: 'Upload PDF' }).first().focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Upload a document' });
  await expect(dialog).toBeVisible();
  for (let i = 0; i < 4; i += 1) await page.keyboard.press('Tab');
  expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // The composer submits with Enter.
  await page.goto('/conversations/new');
  await chooseAllDocuments(page);
  await page.getByLabel('Your question').focus();
  await page.keyboard.type(QUESTION);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('article', { name: 'Answer' })).toBeVisible({ timeout: 60_000 });
});

test('pages send a nonce-based Content-Security-Policy and are not cacheable', async ({ page }) => {
  const response = await page.goto('/login');
  const headers = response?.headers() ?? {};
  const csp = headers['content-security-policy'] ?? '';
  expect(csp).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/);
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain("object-src 'none'");
  expect(csp).toContain("worker-src 'self' blob:");
  expect(headers['cache-control']).toContain('no-store');
});
