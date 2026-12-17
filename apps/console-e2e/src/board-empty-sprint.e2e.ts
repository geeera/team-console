import type { Locator, Page } from '@playwright/test';
import { contextDay } from './support/dates';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { apiClient, seed } from './support/stack';
import { createItem, createSprint, patchItem, switchToConsoleTracker } from './support/tracker-seed';

/**
 * #1423 S6: a board without sprint work. No sprint, then an empty one: each is a one-row strip at the top of the tasks
 * column with the backlog right under it, so the column is not a void beside the rail. The page header stays one row
 * at 1024 and 1440, its overflow in «Ещё».
 */

const SLUG = 'team-console';
const BOARD = `/p/${SLUG}/board`;
let backlogNumbers: number[] = [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ stack }, testInfo) => {
  requireLocalStack(stack);
  await seed(stack, ['geeera/team-console']);
  await switchToConsoleTracker(testInfo.workerIndex, SLUG, 'TC');
  const api = await apiClient(stack);
  try {
    const numbers: number[] = [];
    for (let index = 1; index <= 7; index += 1) {
      numbers.push(
        await createItem(api, SLUG, {
          title: `Backlog idea ${String(index)}`,
          status: 'proposed',
          sprint: null,
        }),
      );
    }
    backlogNumbers = numbers;
  } finally {
    await api.dispose();
  }
});

const backlogFolder = (page: Page): Locator =>
  page.locator('tc-board-folder').filter({
    has: page.getByRole('heading', { level: 2, name: /Бэклог\s+Задачи без спринта/ }),
  });

/** The backlog sits in the tasks column, starts right under the strip and fills the column to its end. */
async function expectBacklogUnder(page: Page, strip: Locator): Promise<void> {
  const backlog = backlogFolder(page);
  await expect(page.locator('.board__tasks').locator('tc-board-folder[data-folder="backlog"]')).toBeVisible();
  await expect(backlog.getByRole('button', { name: /Скрыть задачи/ })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  await expect(backlog.locator('tc-list-row')).toHaveCount(5);
  const [stripBox, backlogBox, tasksBox] = await Promise.all([
    strip.boundingBox(),
    backlog.boundingBox(),
    page.locator('.board__tasks').boundingBox(),
  ]);
  if (!stripBox || !backlogBox || !tasksBox) {
    throw new Error('the strip, the backlog and the tasks column all have a box');
  }
  // One row, not a block: the strip is no taller than a title and its hint (and Create a sprint).
  expect(stripBox.height).toBeLessThan(120);
  expect(backlogBox.y - (stripBox.y + stripBox.height)).toBeLessThan(64);
  // The column ends with the backlog, so no empty column is left under the strip.
  expect(tasksBox.y + tasksBox.height - (backlogBox.y + backlogBox.height)).toBeLessThan(64);
}

test('no sprint: one strip with Create a sprint, and the backlog under it', async ({ page }, testInfo) => {
  await page.goto(BOARD);
  const strip = page.getByTestId('no-sprint');
  await expect(strip).toContainText(ru('board.noSprintTitle'));
  if (testInfo.project.name.startsWith('iphone')) {
    // The phone keeps its tabs: the backlog stays under them, nothing overflows sideways.
    await expect(backlogFolder(page)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expectAccessible(page, 'Board without a sprint (phone)');
    return;
  }
  await expect(strip.getByRole('button', { name: ru('sprintNew.create') })).toBeVisible();
  await expectBacklogUnder(page, strip);
  await expect(page.getByTestId('no-next')).toHaveCount(0);
  await expectAccessible(page, 'Board without a sprint');
});

test('an empty sprint: one strip, the backlog under it, the rail beside', async ({
  page,
  stack,
}, testInfo) => {
  requireLocalStack(stack);
  const api = await apiClient(stack);
  try {
    await createSprint(api, SLUG, contextDay(testInfo, 10));
  } finally {
    await api.dispose();
  }
  await page.goto(BOARD);
  const strip = page.getByTestId('empty-sprint');
  await expect(strip).toContainText('Sprint 01');
  if (testInfo.project.name.startsWith('iphone')) {
    await expect(backlogFolder(page)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expectAccessible(page, 'Board with an empty sprint (phone)');
    return;
  }
  await expectBacklogUnder(page, strip);
  await expect(page.getByTestId('pulls')).toBeVisible();
  await expect(page.getByTestId('runs')).toBeVisible();
  await expectAccessible(page, 'Board with an empty sprint');
});

test('a task moved from the risen backlog into the empty sprint keeps the backlog, one task fewer, and the focus', async ({
  page,
}, testInfo) => {
  await page.goto(BOARD);
  const backlog = backlogFolder(page);
  await expect(backlog.getByTestId('folder-open-count')).toHaveText(/^7\D/);
  const isPhone = testInfo.project.name.startsWith('iphone');
  if (isPhone) {
    // On the phone the backlog stays a folder under the tabs, closed until asked.
    await backlog.getByRole('button', { name: /Показать задачи/ }).click();
  }
  const first = backlog.locator('tc-list-row').first();
  const number = await first.getAttribute('data-number');
  await first.locator('[aria-haspopup="menu"]').click();
  await page
    .getByRole('menu')
    .getByRole('menuitem', { name: /В Sprint 01/ })
    .click();

  await expect(page.getByTestId('undo-toast')).toContainText('→ Sprint 01');
  await expect(page.getByTestId('empty-sprint')).toHaveCount(0);
  await expect(backlog.getByTestId('folder-open-count')).toHaveText(/^6\D/);
  await expect(backlog.locator('tc-list-row')).toHaveCount(isPhone ? 6 : 5);
  await expect(backlog.locator(`tc-list-row[data-number="${number ?? ''}"]`)).toHaveCount(0);
  if (!isPhone) {
    await expect(page.locator(`tc-lanes tc-list-row[data-number="${number ?? ''}"]`)).toBeVisible();
    await expect(
      page.locator('.board__tasks').locator('tc-board-folder[data-folder="backlog"]'),
    ).toBeVisible();
  }
  // Focus stays in the backlog, on the ⋯ of the row that took the moved one's place.
  await expect(backlog.locator(':focus')).toHaveCount(1);
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
  await expectAccessible(page, 'Board after a move from the risen backlog');
});

test('Undo of a move out of the risen backlog brings the row back into view with focus on its ⋯', async ({
  page,
  stack,
}, testInfo) => {
  test.skip(
    testInfo.project.name.startsWith('iphone'),
    'the phone keeps the backlog as a closed folder, not a preview',
  );
  requireLocalStack(stack);
  // Every task back in the backlog: the sprint is empty again, so the board lifts the backlog on this load.
  const api = await apiClient(stack);
  try {
    for (const number of backlogNumbers) {
      await patchItem(api, SLUG, number, { sprint: null });
    }
  } finally {
    await api.dispose();
  }
  await page.goto(BOARD);
  const backlog = backlogFolder(page);
  await expect(backlog.getByTestId('folder-open-count')).toHaveText(/^7\D/);
  const undo = page.getByTestId('undo-toast').getByRole('button', { name: ru('plan.undo') });

  const moveFirstToSprint = async (): Promise<string> => {
    const row = backlog.locator('tc-list-row').first();
    const number = (await row.getAttribute('data-number')) ?? '';
    await row.locator('[aria-haspopup="menu"]').click();
    await page
      .getByRole('menu')
      .getByRole('menuitem', { name: /В Sprint 01/ })
      .click();
    await expect(backlog.locator(`tc-list-row[data-number="${number}"]`)).toHaveCount(0);
    return number;
  };
  const expectBackWithFocus = async (number: string): Promise<void> => {
    const row = backlog.locator(`tc-list-row[data-number="${number}"]`);
    await expect(row).toBeVisible();
    await expect(row.locator('[aria-haspopup="menu"]')).toBeFocused();
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
  };

  // One move, then Undo.
  const first = await moveFirstToSprint();
  await undo.click();
  await expectBackWithFocus(first);

  // Two moves on the same load (the sprint is no longer empty), then Undo of the second.
  await moveFirstToSprint();
  const second = await moveFirstToSprint();
  await undo.click();
  await expectBackWithFocus(second);
  await expectAccessible(page, 'Risen backlog after Undo');
});

/** Every visible action in `row` sits on the line of its `title`. */
async function expectOneRow(row: Locator, title: Locator): Promise<void> {
  const titleBox = await title.boundingBox();
  if (!titleBox) {
    throw new Error('the title has a box');
  }
  const boxes = await row
    .locator('tc-action-bar')
    .first()
    .evaluate((bar) =>
      [...bar.querySelectorAll('button, a')].flatMap((element) => {
        const box = element.getBoundingClientRect();
        return box.width > 0 ? [{ top: box.top, bottom: box.bottom }] : [];
      }),
    );
  expect(boxes.length).toBeGreaterThan(0);
  for (const box of boxes) {
    expect(box.top).toBeLessThan(titleBox.y + titleBox.height);
    expect(box.bottom).toBeGreaterThan(titleBox.y);
  }
}

test('the header is one row at 1024 and 1440, its overflow in «Ещё», reachable by keyboard', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name.startsWith('iphone'), 'the phone keeps its top bar');
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(BOARD);
    const head = page.locator('.space__head');
    await expect(head.getByTestId('commands-open')).toBeVisible();
    await expectOneRow(head, head.getByRole('heading', { level: 1 }));
    await expectOneRow(page.locator('.board__head'), page.locator('.board__head h2'));
  }

  // At 1024 Find and the analytics link wait in «Ещё»: Tab reaches it, Enter opens it, Enter on Find opens Find.
  const head = page.locator('.space__head');
  const more = head.getByRole('button', { name: ru('ui.more'), exact: true });
  await expect(more).toBeVisible();
  await expect(head.getByTestId('find-open')).toBeHidden();
  await head.getByTestId('commands-open').focus();
  for (let step = 0; step < 4; step += 1) {
    if (await more.evaluate((element) => element === document.activeElement)) {
      break;
    }
    await page.keyboard.press('Tab');
  }
  await expect(more).toBeFocused();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu', { name: ru('ui.moreActions') });
  await expect(menu.getByRole('menuitem', { name: ru('analytics.projectLink') })).toBeVisible();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expectAccessible(page, 'Project header «Ещё» open');
  await menu.getByRole('menuitem', { name: ru('find.title') }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel(ru('find.label'))).toBeFocused();
});

test('the run page header is one row: title, view switch and Start', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name.startsWith('iphone'), 'the phone keeps its stacked header');
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/p/${SLUG}/run`);
    const row = page.locator('.run-view__heading-row');
    const title = row.getByRole('heading', { level: 1 });
    await expect(title).toBeVisible();
    const tools = row.locator('.run-view__tools');
    await expect(tools.getByTestId('run-view-switch')).toBeVisible();
    await expect(tools.getByTestId('orchestration-action')).toBeVisible();
    // Polled: Start settles its label and reason once the run and the runners are read.
    await expect
      .poll(async () => {
        const [titleBox, toolsBox] = await Promise.all([title.boundingBox(), tools.boundingBox()]);
        return (toolsBox?.y ?? Infinity) < (titleBox?.y ?? 0) + (titleBox?.height ?? 0);
      })
      .toBe(true);
    await expect(page.getByTestId('run-analytics')).toHaveCount(0);
  }
  await expectAccessible(page, 'Run page header');
});
