import { expect, test } from '@playwright/test';
import {
  ask,
  chooseAllDocuments,
  documentEntry,
  noHorizontalOverflow,
  QUESTION,
  signUp,
  uploadAndWaitReady,
} from './helpers.js';

/** Runs in the tablet (1024 px) and mobile (390 px) projects. */
test('navigation, library, conversation and sources fit the screen', async ({ page }, info) => {
  const mobile = info.project.name === 'mobile';
  await signUp(page);
  expect(await noHorizontalOverflow(page)).toBeLessThanOrEqual(0);
  await uploadAndWaitReady(page);
  await expect(documentEntry(page, /policy/)).toBeVisible();
  expect(await noHorizontalOverflow(page)).toBeLessThanOrEqual(0);

  if (mobile) {
    // Phones: the sidebar is a drawer.
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden();
    await page.getByRole('button', { name: 'Open menu' }).click();
    await page
      .getByRole('dialog', { name: 'Menu' })
      .getByRole('link', { name: 'New conversation' })
      .click();
    await expect(page.getByRole('dialog', { name: 'Menu' })).toBeHidden();
  } else {
    // Tablet: the sidebar stays and can be collapsed to icons.
    const nav = page.getByRole('navigation', { name: 'Main' });
    await expect(nav).toBeVisible();
    await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    await expect(nav.getByRole('link', { name: 'Documents' })).toBeVisible();
    await page.getByRole('button', { name: 'Expand sidebar' }).click();
    await nav.getByRole('link', { name: 'New conversation' }).click();
  }

  await chooseAllDocuments(page);
  await ask(page, QUESTION);
  await expect(page.getByRole('article', { name: 'Answer' })).toContainText('50,000', {
    timeout: 60_000,
  });
  expect(await noHorizontalOverflow(page)).toBeLessThanOrEqual(0);

  await page.getByRole('button', { name: /^Source 1: policy\.pdf, page 2/ }).click();
  // 1024 px shows the source beside the conversation; phones use a bottom sheet.
  const source = mobile
    ? page.getByRole('dialog', { name: 'Source' })
    : page.getByRole('complementary', { name: 'Source' });
  await expect(source.locator('blockquote')).toContainText('50,000 dollars');
  await source.getByRole('button', { name: 'Open page 2' }).click();
  await expect(source.getByText('Page 2 of 3')).toBeVisible();
  expect(await noHorizontalOverflow(page)).toBeLessThanOrEqual(0);

  // Populated overview and the conversation list also fit.
  await page.keyboard.press('Escape');
  for (const path of ['/overview', '/conversations']) {
    await page.goto(path);
    await expect(
      page.getByRole('main').getByRole('link', { name: QUESTION }).first(),
    ).toBeVisible();
    expect(await noHorizontalOverflow(page), path).toBeLessThanOrEqual(0);
  }
});
