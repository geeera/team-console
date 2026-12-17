import { expect, type Page } from '@playwright/test';

/**
 * Where every way out of the Add project flow lands (#1423 O2): the project's setup checklist, with the Add project
 * sheet and any sheet stacked over it closed, and focus on the page rather than left on a removed dialog.
 */
export async function expectSetupChecklistWithNoDialog(page: Page, slug: string): Promise<void> {
  await expect(page).toHaveURL(new RegExp(`/settings/projects/${slug}$`));
  await expect(page.locator('[data-step]').first()).toBeVisible();
  await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() => document.querySelector('main#tc-main')?.contains(document.activeElement) ?? false),
    )
    .toBe(true);
}
