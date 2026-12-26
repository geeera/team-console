import type { Locator, Page } from '@playwright/test';
import { expect, expectAccessible } from './fixtures';

/** The device-local UI state key (`PERSISTED_STATE_KEY` in `persisted-state.model.ts`). */
const PERSISTED_STATE_KEY = 'tc.state.v1';

/** A device that has made no choice yet: what `emptyPersistedState()` stores. */
const EMPTY_STATE = { version: 1, activeSlug: null, pinned: [], collapsed: false, projects: {} };

/**
 * Starts the page on Paper Desk, for a test that checks the classic look before «Пульт»: «Пульт» is the default since
 * #1253. It runs before every document's own scripts and stores `classic` only while no skin is stored, so a later
 * choice in the test (`turnOnPult`, Settings) still wins across reloads.
 */
export async function startOnPaperDesk(page: Page): Promise<void> {
  await page.addInitScript(
    ({ key, empty }) => {
      // about:blank has no storage of its own; only the console's pages count.
      if (!window.location.protocol.startsWith('http')) {
        return;
      }
      const raw = window.localStorage.getItem(key);
      const state = raw !== null ? JSON.parse(raw) : empty;
      if (state.skin === undefined) {
        window.localStorage.setItem(key, JSON.stringify({ ...state, skin: 'classic' }));
      }
    },
    { key: PERSISTED_STATE_KEY, empty: EMPTY_STATE },
  );
}

/** Chooses «Пульт» in storage, as Settings › App would, and reloads so `skin-init.js` applies it before the first paint. */
export async function turnOnPult(page: Page): Promise<void> {
  await page.evaluate(
    ({ key, empty }) => {
      const raw = localStorage.getItem(key);
      const state = raw !== null ? JSON.parse(raw) : empty;
      localStorage.setItem(key, JSON.stringify({ ...state, skin: 'pult' }));
    },
    { key: PERSISTED_STATE_KEY, empty: EMPTY_STATE },
  );
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-skin', 'pult');
}

/**
 * axe on a screen under «Пульт» in both schemes (#1160 M6): «день» and «ночь» remap every token the screen reads, so
 * each scheme is a contrast check of its own. `ready` is what shows the screen has loaded again after the reload.
 */
export async function expectAccessibleInPult(
  page: Page,
  screen: string,
  ready: () => Locator,
): Promise<void> {
  await turnOnPult(page);
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme);
    await expect(ready()).toBeVisible();
    await expectAccessible(page, `${screen}, «Пульт» ${colorScheme === 'light' ? 'день' : 'ночь'}`);
  }
}

/**
 * A token's colour as the page computes it now (`var(--warning-text)` → `rgb(…)`), in the skin and scheme the page has,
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
