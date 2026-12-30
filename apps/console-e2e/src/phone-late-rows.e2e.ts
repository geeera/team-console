import type { Locator, Page } from '@playwright/test';
import { OWNER_ACCOUNT_ID } from '@shared/contracts';
import { expect, requireLocalStack, test } from './support/fixtures';
import { holdRead } from './support/route-body';
import { seed } from './support/stack';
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

const bar = (page: Page): Locator => page.locator('header.shell__bar');
const menu = (page: Page): Locator => page.getByRole('dialog');

for (const width of [390, 320]) {
  test.describe(`${String(width)} px`, () => {
    test.use({ viewport: { width, height: 780 } });

    // The stop page has the longest title: there the title gives the warning its room.
    for (const path of ['/overview', '/stop', '/needs-you']) {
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

    test('the warning waits for the bell, which would push it aside', async ({ page }) => {
      const releaseBell = await holdRead(page, 'notices');
      const answered = page.waitForResponse(
        (answer) => new URL(answer.url()).pathname === `/api/v1/${RUNNERS}`,
      );
      await page.goto('/overview');
      await answered;
      await expect(bar(page).getByTestId('bar-settings')).toBeVisible();
      await expect(bar(page).getByTestId('bar-runner-help')).toHaveCount(0);
      releaseBell();
      await expect(bar(page).getByTestId('bar-notices')).toBeVisible();
      await expect(bar(page).getByTestId('bar-runner-help')).toBeVisible();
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
