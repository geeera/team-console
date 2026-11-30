import type { Page } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { seed } from './support/stack';

/**
 * The notice list smoke test (#793 slice 5): the route exists, the shell leads to it in both layouts, and the list
 * answers. The local owner has no user row, so its inbox is empty; notices across two session owners are
 * `notice-owners.e2e.ts`.
 */

const isPhone = (page: Page): boolean => (page.viewportSize()?.width ?? 0) < 900;

test.beforeAll(async ({ stack }) => {
  requireLocalStack(stack);
  await seed(stack, ['geeera/team-console']);
});

test('the shell leads to /notices, which shows its state and passes axe', async ({ page }) => {
  await page.goto('/needs-you');
  const entry = isPhone(page) ? page.getByTestId('bar-notices') : page.getByTestId('sidebar-notices');
  await expect(entry).toBeVisible();
  await entry.click();

  await expect(page).toHaveURL(/\/notices$/);
  await expect(page.getByRole('heading', { level: 1, name: ru('notices.title') })).toBeAttached();
  await expect(page.getByTestId('notices-empty')).toContainText(ru('notices.empty'));
  await expectAccessible(page, 'Notices');
});
