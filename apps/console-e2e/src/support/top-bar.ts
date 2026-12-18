import type { Page } from '@playwright/test';
import { expect } from './fixtures';
import { ru } from './i18n';

/**
 * Presses one of the phone top bar's actions the way the owner reaches it (#1423 S8): the button itself while it
 * stands in the bar, else the same action from the bar's «Ещё» menu, where a project's top bar folds what does not
 * fit beside the project's name (analytics, find, notices, settings). `label` is the action's menu name, ru keys.
 */
export async function pressTopBarAction(page: Page, testId: string, label: string): Promise<void> {
  const bar = page.locator('header.shell__bar');
  const action = bar.getByTestId(testId);
  // The bar lays itself out once it has rendered; wait for that before deciding where the action is.
  await expect(action.or(bar.getByTestId('action-bar-more')).filter({ visible: true }).first()).toBeVisible();
  if (await action.isVisible()) {
    await action.click();
    return;
  }
  await bar.getByTestId('action-bar-more').click();
  await page
    .getByRole('menu', { name: ru('ui.moreActions') })
    .getByRole('menuitem', { name: ru(label) })
    .click();
}
