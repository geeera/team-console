import { expect, type Locator } from '@playwright/test';

/**
 * Picks `value` in a kit `Select` (#1423), as a person does: `trigger` is its button — the element carrying the
 * consumer's `data-testid` or id — and the listbox opens in the overlay (a sheet on the phone). The pick is done
 * once the list is gone and the button carries the value.
 */
export async function pickOption(trigger: Locator, value: string): Promise<void> {
  const listbox = trigger.page().getByRole('listbox');
  await trigger.click();
  await expect(listbox).toBeVisible();
  await listbox.locator(`[role="option"][data-value="${value}"]`).click();
  await expect(listbox).toBeHidden();
  await expect(trigger).toHaveAttribute('data-value', value);
}

/** The labels a kit `Select` offers, read by opening it and closing it again without a change. */
export async function optionLabelsOf(trigger: Locator): Promise<string[]> {
  const page = trigger.page();
  const listbox = page.getByRole('listbox');
  await trigger.click();
  await expect(listbox).toBeVisible();
  // The panel paints its options and takes focus after it opens: read and press Escape only then, or the read is
  // empty and the Escape lands on the page (seen flaking on the member's kind filter).
  await expect(listbox.locator('[role="option"] .tc-select-panel__label').first()).toBeVisible();
  await expect(listbox).toBeFocused();
  const labels = await listbox.locator('[role="option"] .tc-select-panel__label').allTextContents();
  await page.keyboard.press('Escape');
  await expect(listbox).toBeHidden();
  return labels.map((label) => label.trim());
}
