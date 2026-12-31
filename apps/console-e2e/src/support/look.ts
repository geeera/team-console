import type { Locator, Page } from '@playwright/test';
import { expect, expectAccessible } from './fixtures';

/**
 * axe on a screen in both themes (#1160 M6, one look since #1649): each theme remaps every colour token the screen
 * reads, so each is a contrast check of its own. `ready` is what shows the screen has its content.
 */
export async function expectAccessibleInBothThemes(
  page: Page,
  screen: string,
  ready: () => Locator,
): Promise<void> {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme);
    await expect(ready()).toBeVisible();
    await expectAccessible(page, `${screen}, ${colorScheme}`);
  }
}

/**
 * A token's colour as the page computes it now (`var(--warning-text)` → `rgb(…)`), in the theme the page has,
 * so a test compares the colour a mark is drawn in with the token it should take rather than a hex copied from CSS.
 */
export async function tokenColorOf(page: Page, value: string): Promise<string> {
  return page.evaluate((color) => {
    const probe = document.createElement('span');
    probe.style.color = color;
    document.body.append(probe);
    const computed = getComputedStyle(probe).color;
    probe.remove();
    return computed;
  }, value);
}

/** The background a pseudo-element is drawn with (`::before` dots), which `toHaveCSS` cannot read. */
export async function pseudoBackgroundOf(target: Locator, pseudo: '::before' | '::after'): Promise<string> {
  return target.evaluate((element, which) => getComputedStyle(element, which).backgroundColor, pseudo);
}

/** The elements (and `::before`/`::after` layers) that draw hairlines as a background, by tag name (#1641). */
export async function lineGridsOn(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    // The computed form of `linear-gradient([90deg,] <colour> 1px, transparent 1px)`; a 45deg state hatch passes.
    const hairline = /linear-gradient\((?:90deg, )?[a-z]+\([^)]*\) \d+px, rgba\(0, 0, 0, 0\) \d+px/;
    return Array.from(document.querySelectorAll('*')).flatMap((element) =>
      ['', '::before', '::after']
        .filter((layer) => hairline.test(getComputedStyle(element, layer || null).backgroundImage))
        .map((layer) => `${element.localName}${layer}`),
    );
  });
}
