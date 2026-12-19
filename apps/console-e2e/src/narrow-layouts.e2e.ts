import type { Locator, Page } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { seedConsoleProjects } from './support/console-project';
import { settled } from './support/motion';
import { seed } from './support/stack';

/**
 * Narrow and tablet layouts from the S10 UX audit (#1518), on the desktop project resized per check: at 768 px the
 * board's tabs stand over a full-width panel on every tab (P1-5: the panel sat beside the tab list, Runs a 25 px
 * strip), the phone's top bar keeps one row at 320 px for a 15-character name (P2-13), and no screen scrolls or
 * clips sideways at 320, 390, 768, 1280 or 1440. The team graph's run page neither, at those widths and 1000 px, and
 * its rework label stays inside the canvas wherever the flow runs down (P2-11 moved that to every canvas under 1000 px).
 */

const BOARD = '/p/team-console/board';
const WIDTHS = [320, 390, 768, 1280, 1440] as const;
const RUN_WIDTHS = [320, 390, 768, 1000, 1280, 1440] as const;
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

/**
 * The content that only exists once a path has finished loading (#1527): waiting for the shared `loading`
 * marker to be gone can pass before it has even appeared (a race at navigation's start), and the chat thread
 * never used that testid anyway (its own `chat-loading`). A per-page marker that only renders once the data has
 * arrived has no such race. The board's tab list only exists under the sidebar's width (`tc-tabs [enabled]`), so
 * the board's own host element, not the tablist role, is the marker that holds at every width (gated on the
 * `@else if (board(); as board)` branch, never the `loading`/`failure` ones). The chat thread's own outer
 * `<section>` wraps every `store.status()` case including `loading`, so it is visible while `chat-loading` still
 * shows (#1527 rework: QA caught this) — the real loaded marker there is one of the `@case ('ready')` children
 * that only renders once the status has settled: `chat-messages` (`<ol>`, when the thread has messages) or
 * `chat-empty` (when it does not) — or `chat-error`, so a load that fails outright still settles the wait instead
 * of hanging on it. The `<ol>` stays in the DOM even empty (CSS alone hides it, `display: none` via `:empty`), so
 * a plain `.or()` across the three testids is a strict-mode violation while the thread is empty (both
 * `chat-messages` and `chat-empty` exist at once) — the CSS `:visible` filter keeps exactly the one actually shown.
 */
function loadedMarkerOf(page: Page, path: string): Locator {
  if (path === '/overview') return page.getByTestId('overview-list');
  if (path.endsWith('/chat')) {
    return page.locator(
      '[data-testid="chat-messages"]:visible, [data-testid="chat-empty"]:visible, [data-testid="chat-error"]:visible',
    );
  }
  return page.locator('tc-tabs.board__sections');
}

test.describe('narrow and tablet layouts (#1518)', () => {
  // Seeded per test, not per describe: the run page's tests below seed another database on the same worker.
  test.beforeEach(async ({ page, stack }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'resized per check: the desktop project');
    requireLocalStack(stack);
    await seed(stack, ['geeera/team-console', 'geeera/private-product']);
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
      expect(
        Math.abs(shown.left - list.left),
        `${name}: the panel starts at the tab list’s edge`,
      ).toBeLessThan(1);
      expect(
        Math.abs(shown.width - list.width),
        `${name}: the panel is as wide as the tab list`,
      ).toBeLessThan(1);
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
      // Measured on the loaded board only: while it still says «Загружаем доску…» the space's Commands has not
      // joined the bar yet, so the controls collected below would not be the ones the row has to hold (#1523).
      // The tab list only renders once the board has loaded (#1527: unlike the shared `loading` testid being
      // gone, which can pass before it has even appeared), with a sprint and without one (private-product has
      // none).
      await expect(page.getByRole('tablist', { name: ru('board.tabs.label') })).toBeVisible();
      await expect(bar.getByTestId('commands-open')).toBeVisible();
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
        // All projects, the board and chat measure their loaded screen, not the loading state before it
        // (#1423 S10c, #1527): a per-page marker instead of the shared `loading` testid being gone, which can
        // pass before it has even appeared.
        await expect(loadedMarkerOf(page, path)).toBeVisible();
        if (path.endsWith('/chat')) {
          // The chat thread's own `<section>` spans every status, `chat-loading` included (#1527 rework): confirm
          // the ready-state marker above did not just win a race against a `chat-loading` still on screen.
          await expect(page.getByTestId('chat-loading')).toHaveCount(0);
        }
        await settled(page);
        await expectNoSidewaysOverflow(page, `${path} at ${String(width)}`);
      }
    });
  }
});

test.describe('the team graph’s run page at narrow and tablet widths (#1518)', () => {
  test.beforeEach(async ({ stack }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'resized per check: the desktop project');
    requireLocalStack(stack);
    // The graph and its team config are a console-tracker project's.
    await seedConsoleProjects(stack, testInfo.workerIndex);
  });

  for (const width of RUN_WIDTHS) {
    test(`at ${String(width)} px nothing scrolls sideways and the rework label sits inside the canvas`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: HEIGHT });
      await page.goto('/p/team-console/run');
      const canvas = page.locator('tc-team-graph-canvas');
      await expect(canvas).toBeVisible();
      const label = canvas.locator('.tg-edges__label');
      // «доработка ≤ N», N the preset's rework rounds: the label is there once the team config is read.
      const [before = '', after = ''] = ru('teamGraph.edge.rework', { n: '#' }).split('#');
      await expect(label).toHaveText(new RegExp(`^${before}\\d+${after}$`, 'u'));
      await settled(page);
      // The label's box after its rotation: every edge within the canvas, which clips what reaches past it.
      const frame = await boxOf(canvas);
      const shown = await boxOf(label);
      expect(shown.left, 'the label’s left edge inside the canvas').toBeGreaterThanOrEqual(frame.left);
      expect(shown.right, 'the label’s right edge inside the canvas').toBeLessThanOrEqual(frame.right);
      expect(shown.top, 'the label’s top inside the canvas').toBeGreaterThanOrEqual(frame.top);
      expect(shown.bottom, 'the label’s bottom inside the canvas').toBeLessThanOrEqual(frame.bottom);
      await expectNoSidewaysOverflow(page, `run page at ${String(width)}`);
    });
  }
});
