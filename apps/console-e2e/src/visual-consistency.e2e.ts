import type { Page } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { type Box, boxOf, expectNoSidewaysOverflow, tokenPx } from './support/geometry';
import { ru } from './support/i18n';
import { switchLanguage } from './support/language';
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

const STORYBOOK = 'https://team-console-storybook.pages.dev';

/** Needs you: one page gap between the header and the first row, the setup line or the first card (#1549 rework). */
async function expectPageGapUnderHeader(page: Page): Promise<void> {
  const head = await boxOf(page.locator('.needs-you__head'));
  const list = await boxOf(page.locator('tc-question-list'));
  const gap = await tokenPx(page, '--space-4');
  expect(Math.abs(list.top - head.bottom - gap), 'one page gap under the header').toBeLessThan(
    EPSILON_PX + 0.5,
  );
}

/** The demo frames the fixture's Storybook story: a small page stands in for it, never the internet. */
async function stubStorybook(page: Page, outsideRequests: { allow(origin: string): void }): Promise<void> {
  outsideRequests.allow(STORYBOOK);
  await page.route(`${STORYBOOK}/**`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><html lang="en"><head><title>Storybook</title></head><body><main><h1>Storybook</h1></main></body></html>',
    }),
  );
}

async function cardBoxesOf(page: Page): Promise<Box[]> {
  return Promise.all((await page.locator('.questions__list > li').all()).map(async (card) => boxOf(card)));
}

function columnsOf(boxes: readonly Box[]): number {
  return new Set(boxes.map((box) => Math.round(box.left))).size;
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
        expect(
          Math.abs(title.top - (firstRow[0]?.top ?? 0)),
          'one top line for the row’s titles',
        ).toBeLessThan(EPSILON_PX);
      }
      const feet = await Promise.all(
        (await list.locator('.ov__foot').all()).map(async (foot) => boxOf(foot)),
      );
      for (const foot of feet) {
        expect(Math.abs(foot.bottom - (feet[0]?.bottom ?? 0)), 'footers meet at the bottom').toBeLessThan(
          EPSILON_PX,
        );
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

    // #1649: text length decides whether a card's setup and goal halves stack (de stacks where ru may not); the
    // cards of a row share their footer bar, so their footers still meet.
    if (width === 1280) {
      test('All projects at 1280 in de: footers at the bottom with a footer bar that stacks', async ({
        page,
      }) => {
        await page.goto('/settings');
        await switchLanguage(page, 'de');
        await atWidth(page, width);
        await page.goto('/overview');
        const list = page.getByTestId('overview-list');
        await expect(list.locator('[data-card-slug]')).toHaveCount(3);
        await expect(page.locator('html')).toHaveAttribute('lang', 'de');
        await settled(page);
        const feet = await Promise.all(
          (await list.locator('.ov__foot').all()).map(async (foot) => boxOf(foot)),
        );
        for (const foot of feet) {
          expect(Math.abs(foot.bottom - (feet[0]?.bottom ?? 0)), 'footers meet at the bottom').toBeLessThan(
            EPSILON_PX,
          );
        }
        const bars = await Promise.all(
          (await list.locator('.ov-goal').all()).map(async (bar) => (await bar.boundingBox())?.height ?? 0),
        );
        for (const bar of bars) {
          expect(Math.abs(bar - (bars[0] ?? 0)), 'one footer bar height in the row').toBeLessThan(EPSILON_PX);
        }
      });
    }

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
      expect(
        Math.abs((boxes.at(-1)?.right ?? 0) - head.right),
        'the actions end at the header’s edge',
      ).toBeLessThan(EPSILON_PX);
      await expectPageGapUnderHeader(page);
      await expect(page.getByTestId('batch-approve')).toHaveClass(/tc-button--secondary/);
      await expect(page.getByTestId('batch-approve')).toContainText(/· \d+\s*$/);

      // Columns: item i in column i mod 2, and within a column one list gap between cards, never a void.
      const gap = await tokenPx(page, '--gap-log');
      const placed = await Promise.all((await cards.all()).map(async (card) => boxOf(card)));
      const lefts = [...new Set(placed.map((box) => Math.round(box.left)))].sort((a, b) => a - b);
      expect(lefts, 'two columns').toHaveLength(2);
      placed.forEach((box, index) => {
        expect(Math.round(box.left), `card ${String(index)} in column ${String(index % 2)}`).toBe(
          lefts[index % 2],
        );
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

  test('Needs you at 320: one page gap under the header’s buttons', async ({ page }) => {
    await atWidth(page, 320);
    await page.goto('/needs-you');
    await expect(page.locator('.questions__list > li').first()).toBeVisible();
    await expect(page.getByTestId('lead')).toBeVisible();
    await settled(page);
    await expectPageGapUnderHeader(page);
    await expectNoSidewaysOverflow(page, 'Needs you at 320');
  });

  test('a project’s questions at 320: a stack gap under the queue button, nothing sideways', async ({
    page,
  }) => {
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
    test(`Find at ${width} starts at the project header’s edge and keeps a readable field`, async ({
      page,
    }) => {
      await atWidth(page, width);
      await page.goto('/p/team-console/find');
      const title = page.locator('[data-testid="find"] h2');
      await expect(title).toBeVisible();
      const project = await boxOf(page.locator('h1.space__title'));
      const find = await boxOf(title);
      expect(Math.abs(find.left - project.left), 'Find starts where the project title does').toBeLessThan(
        EPSILON_PX,
      );
      const field = await boxOf(
        page.getByRole('searchbox').or(page.locator('[data-testid="find"] input')).first(),
      );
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
    test(`Runners (${colorScheme}): revoke is the outlined danger, at the end of the row`, async ({
      page,
    }) => {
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

  /*
   * #1549 rework: a card placed in a third column while the list was wide kept an implicit third track after the list
   * narrowed, and the computed `grid-template-columns` lists implicit tracks too, so the stacks went on counting three
   * (Demo at 1440: two cards and a 184 px sliver). The count must follow the explicit tracks in both directions.
   */
  for (const url of ['/p/team-console/demo', '/p/team-console/questions']) {
    test(`${url}: the column stacks follow the width, wide → 2 → 1 → wide again`, async ({
      page,
      outsideRequests,
    }) => {
      await stubStorybook(page, outsideRequests);
      await atWidth(page, 2400);
      await page.goto(url);
      const cards = page.locator('.questions__list > li');
      await expect(cards.nth(2)).toBeVisible();
      await settled(page);
      // As many columns as the wide list has tracks and cards for: three or more, and the same again at the end.
      const wide = columnsOf(await cardBoxesOf(page));
      expect(wide, 'three or more columns at 2400').toBeGreaterThanOrEqual(3);
      const steps = [
        { width: 1440, columns: 2 },
        { width: 390, columns: 1 },
        { width: 2400, columns: wide },
      ] as const;
      for (const { width, columns } of steps) {
        await atWidth(page, width);
        await expect
          .poll(async () => columnsOf(await cardBoxesOf(page)), {
            message: `${String(columns)} columns at ${String(width)}`,
          })
          .toBe(columns);
        await settled(page);
        const placed = await cardBoxesOf(page);
        expect(columnsOf(placed), `${String(columns)} columns at ${String(width)}`).toBe(columns);
        for (const box of placed) {
          expect(
            Math.abs(box.width - (placed[0]?.width ?? 0)),
            `equal columns at ${String(width)}`,
          ).toBeLessThan(EPSILON_PX);
        }
        placed.forEach((box, index) => {
          expect(Math.round(box.left), `card ${String(index)} in column ${String(index % columns)}`).toBe(
            [...new Set(placed.map((each) => Math.round(each.left)))].sort((a, b) => a - b)[index % columns],
          );
        });
        if (columns === 1) {
          const inline = await page
            .locator('.questions__list')
            .evaluate((list) => [...list.children].map((child) => (child as HTMLElement).style.gridColumn));
          expect(
            inline.every((value) => value === ''),
            'no inline placement left on one column',
          ).toBe(true);
        }
        await expectNoSidewaysOverflow(page, `${url} at ${String(width)}`);
      }
    });
  }

  test('no screen scrolls sideways at 320', async ({ page, outsideRequests }) => {
    await atWidth(page, 320);
    await stubStorybook(page, outsideRequests);
    for (const url of [
      '/needs-you',
      '/overview',
      '/limits',
      '/p/team-console/demo',
      '/notices',
      '/analytics',
    ]) {
      await page.goto(url);
      await page.waitForLoadState('networkidle');
      await expectNoSidewaysOverflow(page, `${url} at 320`);
    }
  });
});
