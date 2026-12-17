import { expect, type Page } from '@playwright/test';
import type { Language } from '@shared/contracts';
import { pickOption } from './select';

/** The interface language picker on /settings: a kit Select since #1423 V8 (seven languages, more than a segmented holds). */
export const languagePicker = (page: Page) => page.getByTestId('interface-language');

/** Switches the interface on /settings and waits until the page is in `lang` (its dictionary has loaded). */
export async function switchLanguage(page: Page, lang: Language): Promise<void> {
  await pickOption(languagePicker(page), lang);
  await expect(page.locator('html')).toHaveAttribute('lang', lang);
}
