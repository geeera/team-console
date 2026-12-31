import type { Locator, Page } from '@playwright/test';
import { OWNER_ACCOUNT_ID } from '@shared/contracts';
import { expect, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { holdRead } from './support/route-body';
import { claimCheck, enrolRunner } from './support/runner';
import { apiClient, seed } from './support/stack';
import { switchToConsoleTracker } from './support/tracker-seed';
import { pressTopBarAction } from './support/top-bar';

/**
 * #1693 on the real local stack, the phone's side of #1689: an answer that arrives while the console loads must not
 * move an action of the top bar, or a row of the open menu, out from under a tap. Each read is held back and released
 * with the bar, or the menu, on screen.
 */

const RUNNERS = `accounts/${OWNER_ACCOUNT_ID}/runners`;

test.beforeEach(async ({ stack }, testInfo) => {
  requireLocalStack(stack);
  test.skip(testInfo.project.name === 'desktop', 'the bar and the menu are the phone’s');
  await seed(stack, ['geeera/team-console']);
});

/** Where each action or row on screen stands, by its test id, link or name. */
async function placesOf(root: Locator): Promise<Readonly<Record<string, string>>> {
  return root.locator('a, button').evaluateAll((elements) =>
    Object.fromEntries(
      elements
        .map((element) => ({ element, box: element.getBoundingClientRect() }))
        .filter(({ box }) => box.width > 0)
        .map(({ element, box }) => [
          element.getAttribute('data-testid') ??
            element.getAttribute('href') ??
            (element.getAttribute('aria-label') || element.textContent.trim()),
          `${String(Math.round(box.x))},${String(Math.round(box.y))}`,
        ]),
    ),
  );
}

/** The bar shows its actions after two seconds at the latest (`ROW_WAITS_MS`). */
const LONGER_THAN_THE_BAR_WAITS = 2500;
/** An action just shown may take its final place in the first frames; a finger is not there yet. */
const SETTLED_MS = 200;

/**
 * Notes, frame by frame, every action of the bar that leaves a place it has stood in on the same screen: moved, or
 * gone from the row while the page still has it.
 */
async function recordMoves(page: Page): Promise<void> {
  await page.addInitScript((settled) => {
    const moves: string[] = [];
    const stood = new Map<string, { x: number; since: number }>();
    let screen = '';
    const look = (): void => {
      if (screen !== location.pathname) {
        screen = location.pathname;
        stood.clear();
      }
      const now = performance.now();
      const actions = document.querySelectorAll('header.shell__bar .shell__actions :is(a, button)');
      for (const action of actions) {
        const id = action.getAttribute('data-testid') ?? action.getAttribute('aria-label') ?? '?';
        const box = action.getBoundingClientRect();
        const x = box.width === 0 ? -1 : Math.round(box.x);
        const last = stood.get(id);
        if (last === undefined || last.x !== x) {
          if (last !== undefined && last.x !== -1 && now - last.since > settled) {
            moves.push(`${id}: ${String(last.x)} -> ${x === -1 ? 'hidden' : String(x)}`);
          }
          stood.set(id, { x, since: now });
        }
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
    Object.assign(window, { barMoves: moves });
  }, SETTLED_MS);
}

const movesOf = (page: Page): Promise<readonly string[]> =>
  page.evaluate(() => (window as unknown as { readonly barMoves: readonly string[] }).barMoves);

const titleWidthOf = (page: Page): Promise<number> =>
  page.getByTestId('shell-switch-name').evaluate((name) => name.clientWidth);

const bar = (page: Page): Locator => page.locator('header.shell__bar');
const menu = (page: Page): Locator => page.getByRole('dialog');

for (const width of [390, 320]) {
  test.describe(`${String(width)} px`, () => {
    test.use({ viewport: { width, height: 780 } });

    for (const path of ['/overview', '/needs-you']) {
      test(`the runner warning moves no action of the bar on ${path}`, async ({ page }) => {
        const release = await holdRead(page, RUNNERS);
        await page.goto(path);
        await expect(bar(page).getByTestId('bar-notices')).toBeVisible();
        const before = await placesOf(bar(page));
        release();
        await expect(bar(page).getByTestId('bar-runner-help')).toBeVisible();
        expect(await placesOf(bar(page))).toMatchObject(before);
      });
    }

    test('beside the longest title the warning takes free room or waits for the next screen, and cuts nothing (#1733)', async ({
      page,
    }) => {
      const release = await holdRead(page, RUNNERS);
      await page.goto('/stop');
      await expect(bar(page).getByTestId('bar-notices')).toBeVisible();
      const before = await placesOf(bar(page));
      const title = await titleWidthOf(page);
      release();
      await expect(bar(page).getByTestId('bar-runner-help')).toBeAttached();
      // At 390 px the environment mark gives it room; at 320 px there is none to give.
      await expect(bar(page).getByTestId('bar-runner-help')).toBeVisible({ visible: width === 390 });
      expect(await placesOf(bar(page))).toMatchObject(before);
      expect(await titleWidthOf(page)).toBe(title);
      await page.locator('.shell__switch').click();
      await menu(page).locator('a[href="/overview"]').click();
      await expect(bar(page).getByTestId('bar-runner-help')).toBeVisible();
    });

    for (const tracker of ['github', 'console'] as const) {
      for (const path of ['/overview', '/needs-you', '/p/team-console/board']) {
        test(`no late answer moves an action of the bar on ${path}, ${tracker} tracker (#1733)`, async ({
          page,
        }, testInfo) => {
          test.slow();
          if (tracker === 'console') {
            await switchToConsoleTracker(testInfo.workerIndex, 'team-console', 'TC');
          }
          await recordMoves(page);
          for (const read of ['projects', 'notices', RUNNERS, 'projects/team-console/sprints']) {
            const release = await holdRead(page, read);
            await page.goto(path);
            // Past the time a bar waits for its answers, so each answer comes to a bar as full as it gets.
            await page.waitForTimeout(LONGER_THAN_THE_BAR_WAITS);
            release();
            await page.waitForLoadState('networkidle');
            await expect(bar(page).locator('a, button').filter({ visible: true }).nth(1)).toBeVisible();
            await page.waitForTimeout(500);
            expect(await movesOf(page), `${read} came late`).toEqual([]);
          }
        });
      }
    }

    test('the bar has a button from the start, and «Ещё» pressed early opens complete (#1733)', async ({
      page,
    }) => {
      const release = await holdRead(page, 'notices');
      await page.goto('/overview');
      await expect(bar(page).getByTestId('bar-settings')).toBeVisible();
      await expect(bar(page).getByTestId('bar-notices')).toBeHidden();
      await page.goto('/p/team-console/board');
      const more = bar(page).getByTestId('action-bar-more');
      await more.click();
      await expect(more).toHaveAttribute('aria-busy', 'true');
      release();
      const rows = page.getByRole('menu', { name: ru('ui.moreActions') }).getByRole('menuitem');
      // The action that was still to come, not only the ones there at the press.
      await expect(rows.filter({ hasText: ru('shell.notices') })).toBeVisible();
      await expect(more).not.toHaveAttribute('aria-busy');
    });

    test('the bell that comes back after a failed read moves nothing (#1733)', async ({ page }) => {
      let fails = true;
      await page.route(/\/api\/v1\/notices(\?.*)?$/, (route) =>
        fails ? route.fulfill({ status: 500, json: {} }) : route.fallback(),
      );
      await page.clock.install();
      await page.goto('/overview');
      await page.clock.runFor(5000);
      await expect(bar(page).getByTestId('bar-runner-help')).toBeVisible();
      const before = await placesOf(bar(page));
      fails = false;
      const answered = page.waitForResponse(
        (answer) => answer.url().includes('/api/v1/notices') && answer.ok(),
      );
      await page.clock.runFor(120_000);
      await answered;
      await page.clock.runFor(1000);
      expect(await placesOf(bar(page))).toEqual(before);
      // The next screen has it.
      await page.locator('.shell__switch').click();
      await menu(page).locator('a[href="/needs-you"]').click();
      await page.clock.runFor(1000);
      await expect(bar(page).getByTestId('bar-notices')).toBeVisible();
    });

    test('a row of the open «Ещё» whose problem has gone says so instead of doing nothing (#1733)', async ({
      page,
      stack,
    }) => {
      await page.goto('/p/team-console/board');
      await expect(bar(page).getByTestId('action-bar-more')).toHaveAccessibleName(/Подключите раннер/);
      await bar(page).getByTestId('action-bar-more').click();
      const rows = page.getByRole('menu', { name: ru('ui.moreActions') }).getByRole('menuitem');
      const row = rows.filter({ hasText: ru('runners.help.entry.noRunner') });
      await expect(row).toBeVisible();
      await expect.poll(() => settledTop(menu(page))).toBe(true);
      const before = await placesOf(menu(page));
      const api = await apiClient(stack);
      try {
        const runner = await enrolRunner(api, 'all');
        await claimCheck(api, runner);
      } finally {
        await api.dispose();
      }
      // The console reads the runners again when the page is shown after a minute.
      await page.evaluate(() => {
        const now = Date.now;
        Date.now = () => now() + 120_000;
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await expect(bar(page).getByTestId('bar-runner-help')).toHaveCount(0);
      expect(await placesOf(menu(page))).toEqual(before);
      await row.click();
      await expect(row).toBeDisabled();
      await expect(row).toContainText(ru('ui.actionUnavailable'));
    });

    test('in a project’s full bar the warning goes into «Ещё», which says so, and no action gives way', async ({
      page,
    }) => {
      const release = await holdRead(page, RUNNERS);
      await page.goto('/p/team-console/board');
      const more = bar(page).getByTestId('action-bar-more');
      await expect(bar(page).getByTestId('bar-settings')).toBeVisible();
      await expect(more).toBeVisible();
      const before = await placesOf(bar(page));
      release();
      await expect(bar(page).getByTestId('bar-runner-help')).toBeAttached();
      await expect(more).toHaveAccessibleName(/Подключите раннер/);
      expect(await placesOf(bar(page))).toEqual(before);
      await pressTopBarAction(page, 'bar-runner-help', 'runners.help.entry.noRunner');
      await expect(page.getByRole('dialog').getByTestId('wizard-help-lead')).toBeVisible();
    });

    test('no answer moves a row of the open menu', async ({ page }) => {
      // The stop row keeps its place where the device has seen it: the first visit teaches it.
      await page.goto('/overview');
      await expect.poll(() => page.evaluate(() => JSON.stringify(localStorage))).toContain('showsStop');
      const reads = ['needs-you', 'projects', 'notices', 'accounts'];
      const releases = new Map<string, () => void>();
      for (const read of reads) {
        releases.set(read, await holdRead(page, read));
      }
      await page.goto('/overview');
      await page.locator('.shell__switch').click();
      await expect(menu(page).getByTestId('sheet-needs-you')).toBeVisible();
      await expect.poll(() => settledTop(menu(page))).toBe(true);

      for (const read of reads) {
        const before = await placesOf(menu(page));
        const answered = page.waitForResponse(
          (answer) => new URL(answer.url()).pathname === `/api/v1/${read}`,
        );
        releases.get(read)?.();
        await answered;
        if (read === 'notices') {
          await expect(menu(page).getByTestId('sheet-limits')).toBeVisible();
        }
        if (read === 'accounts') {
          await expect(menu(page).getByTestId('sheet-stop')).toBeVisible();
        }
        if (read === 'projects') {
          await expect(menu(page).locator('a[href^="/p/team-console"]')).toBeVisible();
        }
        expect(await placesOf(menu(page)), read).toMatchObject(before);
      }
    });

    test('a device that never saw the stop row gets it under the projects, and nothing moves', async ({
      page,
    }) => {
      const release = await holdRead(page, 'accounts');
      await page.goto('/overview');
      await page.locator('.shell__switch').click();
      await expect(menu(page).locator('a[href^="/p/team-console"]')).toBeVisible();
      await expect(menu(page).getByTestId('sheet-limits')).toBeVisible();
      await expect.poll(() => settledTop(menu(page))).toBe(true);
      const before = await placesOf(menu(page));
      release();
      await expect(menu(page).getByTestId('sheet-stop')).toBeVisible();
      expect(await placesOf(menu(page))).toMatchObject(before);
    });
  });
}

/** The menu rises into place; its rows are read once that is over. */
async function settledTop(root: Locator): Promise<boolean> {
  return root.evaluate((element) =>
    [element, ...element.querySelectorAll('*')].every((part) =>
      part
        .getAnimations()
        .every(
          (animation) =>
            animation.playState !== 'running' ||
            animation.effect?.getComputedTiming().iterations === Infinity,
        ),
    ),
  );
}
