import type { Page } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { boxOf, expectNoSidewaysOverflow, tokenPx } from './support/geometry';
import { ru } from './support/i18n';
import { settled } from './support/motion';
import { enrolRunner } from './support/runner';
import { apiClient, seed } from './support/stack';
import { switchToConsoleTracker } from './support/tracker-seed';

/**
 * S10f, visual consistency (#1549, UX audit P2-19, P3-9 to P3-15), measured on the real stack with the desktop
 * project resized per check: the overview's card heads share one line and its header sits at the page gaps; Needs
 * you's header actions are one height at the end and its cards pack per column (no void under a short card, card i
 * in column i mod 2); a project's questions keep the stack gap under the queue button at 320; Find starts at the
 * project header's edge; both 404s are a start-aligned state with a quiet way back; the runner card's revoke is the
 * outlined danger at the end of its row; a lone runner card on Limits spans the row. No screen scrolls sideways at
 * 320.
 */

const HEIGHT = 900;
/** Layout rounding. */
const EPSILON_PX = 1;

async function atWidth(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: HEIGHT });
}

test.describe('visual consistency (#1549)', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ stack }, testInfo) => {
    requireLocalStack(stack);
    await seed(stack, ['geeera/team-console', 'geeera/private-product', 'geeera/design-board']);
    // A console-tracker project, so Needs you's header holds New task beside the queue and bulk approve.
    await switchToConsoleTracker(testInfo.workerIndex, 'private-product', 'PP');
    const api = await apiClient(stack);
    try {
      await enrolRunner(api, 'all');
    } finally {
      await api.dispose();
    }
  });

  test.beforeEach(({ stack }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'resized per check: the desktop project');
    requireLocalStack(stack);
  });

  for (const width of [1280, 1440]) {
    test(`All projects at ${width}: one title line per row, the header at page gaps, footers at the bottom`, async ({
      page,
    }) => {
      await atWidth(page, width);
      await page.goto('/overview');
      const list = page.getByTestId('overview-list');
      await expect(list.locator('[data-card-slug]')).toHaveCount(3);
      await settled(page);
      const gap = await tokenPx(page, '--space-4');

      const titles = await Promise.all(
        (await list.locator('.ov__name').all()).map(async (title) => boxOf(title)),
      );
      const firstRow = titles.filter((title) => Math.abs(title.top - (titles[0]?.top ?? 0)) < 40);
      expect(firstRow.length, 'the three cards share the first row').toBe(3);
      for (const title of firstRow) {
        expect(Math.abs(title.top - (firstRow[0]?.top ?? 0)), 'one top line for the row’s titles').toBeLessThan(
          EPSILON_PX,
        );
      }
      const feet = await Promise.all((await list.locator('.ov__foot').all()).map(async (foot) => boxOf(foot)));
      for (const foot of feet) {
        expect(Math.abs(foot.bottom - (feet[0]?.bottom ?? 0)), 'footers meet at the bottom').toBeLessThan(EPSILON_PX);
      }

      const heading = await boxOf(page.getByRole('heading', { level: 1, name: ru('overview.title') }));
      const count = await boxOf(page.getByTestId('count'));
      const hero = await boxOf(page.getByTestId('overview-hero'));
      const grid = await boxOf(list);
      expect(count.top - heading.bottom, 'the count sits under the title').toBeLessThanOrEqual(gap);
      expect(hero.top - count.bottom, 'the hero at one page gap').toBeLessThanOrEqual(gap + EPSILON_PX);
      expect(grid.top - hero.bottom, 'the cards at one page gap').toBeLessThanOrEqual(gap + EPSILON_PX);
      expect(hero.height, 'a compact hero for one line of figures').toBeLessThan(
        (await tokenPx(page, '--space-16')) * 2,
      );
    });

    test(`Needs you at ${width}: actions of one height at the end, cards packed per column in list order`, async ({
      page,
    }) => {
      await atWidth(page, width);
      await page.goto('/needs-you');
      const cards = page.locator('.questions__list > li');
      await expect(cards.first()).toBeVisible();
      await expect(page.getByTestId('lead')).toBeVisible();
      await settled(page);

      // The header: the summary under the title, the three actions grouped at the end and of one height.
      const head = await boxOf(page.locator('.needs-you__head'));
      await expect(page.getByTestId('new-task-open')).toBeVisible();
      const actions = [
        page.getByTestId('queue-start'),
        page.getByTestId('batch-approve'),
        page.getByTestId('new-task-open'),
      ];
      const boxes = await Promise.all(actions.map(async (action) => boxOf(action)));
      for (const box of boxes) {
        expect(Math.abs(box.height - (boxes[0]?.height ?? 0)), 'header actions are one height').toBeLessThan(
          EPSILON_PX,
        );
      }
      expect(Math.abs((boxes.at(-1)?.right ?? 0) - head.right), 'the actions end at the header’s edge').toBeLessThan(
        EPSILON_PX,
      );
      await expect(page.getByTestId('batch-approve')).toHaveClass(/tc-button--secondary/);
      await expect(page.getByTestId('batch-approve')).toContainText(/· \d+\s*$/);

      // Columns: item i in column i mod 2, and within a column one list gap between cards, never a void.
      const gap = await tokenPx(page, '--gap-log');
      const placed = await Promise.all((await cards.all()).map(async (card) => boxOf(card)));
      const lefts = [...new Set(placed.map((box) => Math.round(box.left)))].sort((a, b) => a - b);
      expect(lefts, 'two columns').toHaveLength(2);
      placed.forEach((box, index) => {
        expect(Math.round(box.left), `card ${String(index)} in column ${String(index % 2)}`).toBe(lefts[index % 2]);
      });
      for (const left of lefts) {
        const column = placed.filter((box) => Math.round(box.left) === left);
        for (let index = 1; index < column.length; index += 1) {
          const space = (column[index]?.top ?? 0) - (column[index - 1]?.bottom ?? 0);
          expect(space, 'one gap between cards of a column').toBeGreaterThanOrEqual(gap - EPSILON_PX);
          expect(space, 'no void under a short card').toBeLessThan(gap + 2);
        }
      }
      await expectAccessible(page, `Needs you at ${String(width)}`);
    });
  }

  test('a project’s questions at 320: a stack gap under the queue button, nothing sideways', async ({ page }) => {
    await atWidth(page, 320);
    await page.goto('/p/team-console/questions');
    const queue = page.getByTestId('queue-start');
    const first = page.locator('.questions__list > li').first();
    await expect(first).toBeVisible();
    await settled(page);
    const button = await boxOf(queue);
    const card = await boxOf(first);
    expect(card.top - button.bottom, 'the stack gap before the first card').toBeGreaterThanOrEqual(
      (await tokenPx(page, '--space-4')) - EPSILON_PX,
    );
    await expectNoSidewaysOverflow(page, 'questions at 320');
  });

  for (const width of [1280, 1440]) {
    test(`Find at ${width} starts at the project header’s edge and keeps a readable field`, async ({ page }) => {
      await atWidth(page, width);
      await page.goto('/p/team-console/find');
      const title = page.locator('[data-testid="find"] h2');
      await expect(title).toBeVisible();
      const project = await boxOf(page.locator('h1.space__title'));
      const find = await boxOf(title);
      expect(Math.abs(find.left - project.left), 'Find starts where the project title does').toBeLessThan(
        EPSILON_PX,
      );
      const field = await boxOf(page.getByRole('searchbox').or(page.locator('[data-testid="find"] input')).first());
      expect(field.width, 'the field keeps a readable width').toBeGreaterThan(
        (await tokenPx(page, '--card-min-w')) - EPSILON_PX,
      );
      expect(field.width).toBeLessThanOrEqual((await tokenPx(page, '--page-w-read')) + EPSILON_PX);
    });
  }

  for (const [url, title] of [
    ['/p/no-such-project/board', 'notFound.projectTitle'],
    ['/no-such-page', 'notFound.routeTitle'],
  ] as const) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`${url} (${colorScheme}): a start-aligned state with a neutral glyph and a secondary way back`, async ({
        page,
      }) => {
        await page.emulateMedia({ colorScheme });
        for (const width of [320, 1280]) {
          await atWidth(page, width);
          await page.goto(url);
          const block = page.getByTestId('not-found');
          await expect(block).toContainText(ru(title));
          await expect(block).toHaveClass(/tc-state-block--start/);
          await expect(block).toHaveAttribute('role', 'alert');
          await expect(page.getByTestId('not-found-back')).toHaveClass(/tc-button--secondary/);
          await expect(page.locator('h1')).toHaveCount(1);
          const blockBox = await boxOf(block);
          const main = await boxOf(page.locator('#tc-main'));
          expect(blockBox.left - main.left, 'top-left, not centred').toBeLessThan(
            (await tokenPx(page, '--pad-x')) + (await tokenPx(page, '--page-inset')) + EPSILON_PX,
          );
          if (url.startsWith('/p/')) {
            await expect(page.getByTestId('not-found-projects').getByText('team-console')).toBeVisible();
          } else {
            await expect(page.getByTestId('not-found-projects')).toHaveCount(0);
          }
          await expectNoSidewaysOverflow(page, `${url} at ${String(width)}`);
        }
        await expectAccessible(page, `${url}, ${colorScheme}`);
      });
    }
  }

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`Runners (${colorScheme}): revoke is the outlined danger, at the end of the row`, async ({ page }) => {
      await page.emulateMedia({ colorScheme });
      for (const width of [320, 1440]) {
        await atWidth(page, width);
        await page.goto('/settings/runners');
        const card = page.getByTestId('runner-card').first();
        const revoke = card.getByTestId('runner-revoke');
        await expect(revoke).toBeVisible();
        await expect(revoke).toHaveClass(/tc-button--danger-outline/);
        const row = await boxOf(card.locator('.runners__actions'));
        const button = await boxOf(revoke);
        expect(Math.abs(button.right - row.right), 'revoke ends the row').toBeLessThan(EPSILON_PX);
        // Outlined: the card's surface behind the words, not the filled danger of a confirm.
        const look = await revoke.evaluate((element) => {
          const style = getComputedStyle(element);
          return { background: style.backgroundColor, border: style.borderTopStyle };
        });
        expect(look.border).toBe('solid');
        expect(look.background).not.toBe(
          await page.evaluate(() => {
            const probe = document.createElement('span');
            probe.style.color = 'var(--danger)';
            document.body.appendChild(probe);
            const color = getComputedStyle(probe).color;
            probe.remove();
            return color;
          }),
        );
        await expectNoSidewaysOverflow(page, `runners at ${String(width)}`);
      }
      await expectAccessible(page, `Runners, ${colorScheme}`);
    });
  }

  test('Limits at 1440: a lone runner card spans the row', async ({ page }) => {
    await atWidth(page, 1440);
    await page.goto('/limits');
    const card = page.getByTestId('limits-runner');
    await expect(card).toHaveCount(1);
    const list = await boxOf(page.locator('.runners .tc-grid'));
    const lone = await boxOf(card);
    expect(Math.abs(lone.width - list.width), 'the card is as wide as the grid').toBeLessThan(EPSILON_PX);
    await expect(page.getByTestId('limits-trend-toggle')).toHaveClass(/tc-button--quiet/);
  });

  test('no screen scrolls sideways at 320', async ({ page, outsideRequests }) => {
    await atWidth(page, 320);
    // The demo frames the fixture's Storybook story: a small page stands in for it, never the internet.
    const storybook = 'https://team-console-storybook.pages.dev';
    outsideRequests.allow(storybook);
    await page.route(`${storybook}/**`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><html lang="en"><head><title>Storybook</title></head><body><main><h1>Storybook</h1></main></body></html>',
      }),
    );
    for (const url of ['/needs-you', '/overview', '/limits', '/p/team-console/demo', '/notices', '/analytics']) {
      await page.goto(url);
      await page.waitForLoadState('networkidle');
      await expectNoSidewaysOverflow(page, `${url} at 320`);
    }
  });
});
