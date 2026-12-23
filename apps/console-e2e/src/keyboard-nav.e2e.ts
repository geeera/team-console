import type { Page } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { seed } from './support/stack';

/**
 * Keyboard and screen-reader navigation of the shell (#1517): the skip link stays on the page and lands in `<main>`,
 * the window title names the screen, and the sidebar navigates with links that mark the current page.
 */

const isPhone = (page: Page): boolean => (page.viewportSize()?.width ?? 0) < 900;

test.beforeAll(async ({ stack }) => {
  requireLocalStack(stack);
  await seed(stack, ['geeera/team-console', 'geeera/private-product']);
});

test('the skip link moves focus to the content without leaving the page (P1-6)', async ({ page }) => {
  await page.goto('/decisions');
  await expect(page.getByRole('heading', { level: 1, name: ru('decisions.title') })).toBeAttached();
  // A reload would drop this mark: the app must stay the same document.
  await page.evaluate(() => {
    (window as unknown as { __sameDocument: boolean }).__sameDocument = true;
  });

  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: ru('shell.skip') });
  await expect(skip).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(page.locator('main#tc-main')).toBeFocused();
  await expect(page).toHaveURL(/\/decisions$/);
  expect(await page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument)).toBe(
    true,
  );
});

test('the window title names the screen and follows navigation (P2-9)', async ({ page }) => {
  await page.goto('/decisions');
  await expect(page).toHaveTitle(new RegExp(`^${ru('shell.decisions')} — `));
  await page.goto('/p/team-console/board');
  await expect(page).toHaveTitle(new RegExp(`^${ru('space.board')} · \\S+.* — `));
});

test('the sidebar navigates with links and marks the current page (P2-9)', async ({ page }) => {
  test.skip(isPhone(page), 'the sidebar is the wide layout');
  await page.goto('/overview');
  const nav = page.getByRole('navigation', { name: ru('shell.nav') });
  const decisions = nav.getByRole('link', { name: ru('shell.decisions') });
  await expect(decisions).toHaveAttribute('href', '/decisions');
  await expect(nav.getByRole('link', { name: ru('shell.overview') })).toHaveAttribute('aria-current', 'page');

  await decisions.click();
  await expect(page).toHaveURL(/\/decisions$/);
  await expect(decisions).toHaveAttribute('aria-current', 'page');
  // A project row is a link too, so it can open in a new tab.
  await expect(nav.locator('a[href^="/p/team-console/"]')).toHaveCount(1);
  await expectAccessible(page, 'sidebar links');
});
