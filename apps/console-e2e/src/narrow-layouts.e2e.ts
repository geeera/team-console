import type { Locator, Page } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { settled } from './support/motion';
import { seed } from './support/stack';

/**
 * Narrow and tablet layouts from the S10 UX audit (#1518), on the desktop project resized per check: at 768 px the
 * board's tabs stand over a full-width panel on every tab (P1-5: the panel sat beside the tab list, Runs a 25 px
 * strip), the phone's top bar keeps one row at 320 px for a 15-character name (P2-13), and no screen scrolls or
 * clips sideways at 320, 390, 768, 1280 or 1440.
 */

const BOARD = '/p/team-console/board';
const WIDTHS = [320, 390, 768, 1280, 1440] as const;
const HEIGHT = 900;

interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly width: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error(`${String(locator)} has no box`);
  }
  return { left: box.x, right: box.x + box.width, top: box.y, bottom: box.y + box.height, width: box.width };
}

/** Runs in the page: what reaches past the viewport sideways, the document itself or the shell's clipped column. */
function sidewaysOverflowOf(): string[] {
  const found: string[] = [];
  const root = document.documentElement;
  if (root.scrollWidth > root.clientWidth) {
    found.push(`document ${String(root.scrollWidth)}px in ${String(root.clientWidth)}px`);
  }
  // `<main>` clips (overflow-x: clip) as a guard; content past it would be cut, not scrolled, so it counts too.
  const main = document.querySelector<HTMLElement>('#tc-main');
  if (main !== null && main.scrollWidth > main.clientWidth + 1) {
    found.push(`main ${String(main.scrollWidth)}px in ${String(main.clientWidth)}px`);
  }
  const bar = document.querySelector<HTMLElement>('header.shell__bar');
  if (bar !== null && bar.scrollWidth > bar.clientWidth + 1) {
    found.push(`top bar ${String(bar.scrollWidth)}px in ${String(bar.clientWidth)}px`);
  }
  return found;
}

async function expectNoSidewaysOverflow(page: Page, what: string): Promise<void> {
  expect(await page.evaluate(sidewaysOverflowOf), `${what}: nothing past the viewport sideways`).toEqual([]);
}

test.describe('narrow and tablet layouts (#1518)', () => {
  test.beforeAll(async ({ stack }) => {
    requireLocalStack(stack);
    await seed(stack, ['geeera/team-console', 'geeera/private-product']);
  });

  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'resized per check: the desktop project');
    await page.setViewportSize({ width: 768, height: HEIGHT });
  });

  test('at 768 px the board is one column: the tab list on top, each tab’s panel full width under it', async ({
    page,
  }) => {
    await page.goto(BOARD);
    const tablist = page.getByRole('tablist', { name: ru('board.tabs.label') });
    await expect(tablist).toBeVisible();
    const tabs = tablist.getByRole('tab');
    await expect(tabs).toHaveCount(3);

    for (let index = 0; index < 3; index += 1) {
      const tab = tabs.nth(index);
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      const panel = page.locator(`#${(await tab.getAttribute('aria-controls')) ?? ''}`);
      await expect(panel).toBeVisible();
      await settled(page);
      const name = (await tab.textContent())?.trim() ?? String(index);
      const list = await boxOf(tablist);
      const shown = await boxOf(panel);
      // The tab list is a full row of its own, as wide as the board, and the panel takes that same width under it.
      expect(list.width, `${name}: the tab list spans the board`).toBeGreaterThan(600);
      expect(shown.top, `${name}: the panel is under the tab list`).toBeGreaterThanOrEqual(list.bottom - 0.5);
      expect(Math.abs(shown.left - list.left), `${name}: the panel starts at the tab list’s edge`).toBeLessThan(1);
      expect(Math.abs(shown.width - list.width), `${name}: the panel is as wide as the tab list`).toBeLessThan(1);
      await expectNoSidewaysOverflow(page, `board, ${name} tab at 768`);
    }
    await expectAccessible(page, 'Board at 768 px');
  });

  test('the phone’s top bar keeps one row at 320 px, also for a longer project name', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    for (const slug of ['team-console', 'private-product']) {
      await page.goto(`/p/${slug}/board`);
      const bar = page.locator('header.shell__bar');
      const name = bar.getByTestId('shell-switch-name');
      await expect(name).toBeVisible();
      await settled(page);
      const row = await boxOf(name);
      const visible = bar.locator('a, button').filter({ visible: true });
      for (const control of await visible.all()) {
        const box = await boxOf(control);
        // One row: every visible control shares the name's line (its middle within the control's own height).
        expect(
          Math.abs(box.top + (box.bottom - box.top) / 2 - (row.top + (row.bottom - row.top) / 2)),
          `${slug}: ${(await control.getAttribute('aria-label')) ?? 'a control'} on the name’s row`,
        ).toBeLessThan(8);
      }
      await expectNoSidewaysOverflow(page, `${slug} top bar at 320`);
    }
  });

  for (const width of WIDTHS) {
    test(`nothing scrolls or clips sideways at ${String(width)} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: HEIGHT });
      for (const path of ['/overview', BOARD, '/p/private-product/board', '/p/team-console/chat']) {
        await page.goto(path);
        await expect(page.locator('#tc-main')).toBeVisible();
        await page.waitForLoadState('networkidle');
        await settled(page);
        await expectNoSidewaysOverflow(page, `${path} at ${String(width)}`);
      }
    });
  }
});
