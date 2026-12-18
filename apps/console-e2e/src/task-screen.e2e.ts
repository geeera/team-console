import type { Page } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { expectAccessibleInPult, pseudoBackgroundOf, startOnPaperDesk, tokenColorOf } from './support/skin';
import { ru } from './support/i18n';
import { apiClient, seed } from './support/stack';
import { createItem, createSprint, patchItem, switchToConsoleTracker } from './support/tracker-seed';
import { fetchRoute } from './support/route-body';

/**
 * The task screen (#435, #409 §2.1): read, edit title and details, status and kind pickers, History, comments, the
 * conflict when someone changed the task meanwhile, and the write failures. team-console is moved onto the console
 * tracker (key TC) for these specs; its items are created through the owner's API.
 */

const SLUG = 'team-console';
let number = 0;

let sprint = 0;

test.beforeAll(async ({ stack }, testInfo) => {
  requireLocalStack(stack);
  await seed(stack, ['geeera/team-console']);
  await switchToConsoleTracker(testInfo.workerIndex, SLUG, 'TC');
  const api = await apiClient(stack);
  try {
    sprint = await createSprint(api, SLUG, '2030-01-15');
  } finally {
    await api.dispose();
  }
});

// A fresh task per test, so each test reads its own History; it is the newest, so the last in its lane.
test.beforeEach(async ({ stack }) => {
  const api = await apiClient(stack);
  try {
    number = await createItem(api, SLUG, {
      title: 'Answer not saved on a slow network',
      body: 'On a slow network the answer goes out twice.',
      kind: 'bug',
      status: 'approved',
      sprint,
    });
  } finally {
    await api.dispose();
  }
});

async function openTask(page: Page): Promise<void> {
  await page.goto(`/p/${SLUG}/t/${String(number)}`);
  await expect(
    page.getByRole('heading', { level: 2, name: 'Answer not saved on a slow network' }),
  ).toBeFocused();
}

test('opens the task with its fields, details and history, focused on the title', async ({ page }) => {
  await startOnPaperDesk(page);
  await openTask(page);
  await expect(page.getByText(`TC-${String(number)}`).first()).toBeVisible();
  await expect(
    page.getByRole('button', { name: `${ru('item.status')}: ${ru('board.status.approved')}` }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: `${ru('item.kind')}: ${ru('board.kind.bug')}` }),
  ).toBeVisible();
  await expect(page.getByTestId('pick-sprint')).toHaveAccessibleName(/^Спринт: Sprint 01 — текущий/);
  await expect(page.getByTestId('task-queue')).toHaveText(/^(\d+)-я из \1 в «Одобрено»$/);
  await expect(page.getByTestId('task-details')).toHaveText('On a slow network the answer goes out twice.');
  await expect(page.getByTestId('task-history')).toContainText(ru('item.ev.created'));
  await expectAccessible(page, 'task loaded');

  // #1259: no role has touched a new task, so «Исполнитель» names nobody and «Автор» carries no glyph.
  await expect(page.getByTestId('task-assignee')).toHaveText(ru('item.noAssignee'));
  await expect(page.getByTestId('task-from-glyph')).toHaveCount(0);
  await expectAccessibleInPult(page, 'task loaded', () => page.getByTestId('task-assignee'));
});

// #1259: «Исполнитель» is the role a runner holds on the task now, with its glyph under «Пульт»; History's dots take
// their author's family hue. The running job is added to the real jobs answer, since a local stack runs no runner.
test('names the role working the task with its glyph, and hues the History dots under «Пульт»', async ({
  page,
}) => {
  await page.route(`**/api/v1/projects/${SLUG}/jobs?*`, async (route) => {
    const fetched = await fetchRoute(route);
    const body = fetched.json() as { jobs: unknown[] };
    const now = new Date().toISOString();
    const running = {
      id: '01M6YSNJ00000000000001259A',
      projectSlug: SLUG,
      kind: 'task',
      role: 'reviewer',
      state: 'running',
      items: [number],
      priority: 1,
      requestedBy: 'owner',
      needsLocal: false,
      dispatch: 'pull',
      runnerId: null,
      attempt: 1,
      maxMinutes: 90,
      createdAt: now,
      claimedAt: now,
      leaseUntil: now,
      startedAt: now,
      finishedAt: null,
      result: null,
    };
    await route.fulfill({ response: fetched.response, json: { ...body, jobs: [running, ...body.jobs] } });
  });
  // «Пульт» is the default skin (#1253): no switch and reload, which raced the console's own state write.
  await openTask(page);
  await expect(page.locator('html')).toHaveAttribute('data-skin', 'pult');
  await expect(page.getByTestId('task-assignee')).toHaveText(ru('teamConfig.role.name.reviewer'));
  await expect(page.getByTestId('task-assignee-when')).toHaveText(ru('item.assigneeNow'));
  await expect(page.getByTestId('task-assignee-glyph')).toBeVisible();
  await expect(page.getByTestId('task-from-glyph')).toHaveCount(0);

  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme);
    await expect(page.getByTestId('task-assignee-glyph')).toHaveCSS(
      'color',
      await tokenColorOf(page, 'var(--role-check)'),
    );
    // The owner created the task: its History dot is in the intake hue, «you»'s family.
    const created = page.getByTestId('task-history').locator('li').first();
    expect(await pseudoBackgroundOf(created, '::before')).toBe(
      await tokenColorOf(page, 'var(--role-intake)'),
    );
  }
});

test('edits the title and details together and records it in History', async ({ page }) => {
  await openTask(page);
  await page.getByRole('button', { name: ru('item.editAria') }).click();
  const title = page.getByTestId('edit-title');
  await expect(title).toBeFocused();
  await title.fill('Answer saved once on a slow network');
  await page.getByTestId('edit-body').fill('Retry reuses the idempotency key.');
  await expectAccessible(page, 'task editing');
  await page.getByTestId('edit-save').click();
  await expect(
    page.getByRole('heading', { level: 2, name: 'Answer saved once on a slow network' }),
  ).toBeFocused();
  await expect(page.getByTestId('task-details')).toHaveText('Retry reuses the idempotency key.');
  await expect(page.getByTestId('task-history')).toContainText(ru('item.ev.edit'));
});

test('keeps an unsaved edit on the device across a reload, and asks before discarding it', async ({
  page,
}) => {
  await openTask(page);
  await page.getByRole('button', { name: ru('item.editAria') }).click();
  await page.getByTestId('edit-title').fill('A draft title');
  await page.reload();
  await page.getByRole('button', { name: ru('item.editAria') }).click();
  await expect(page.getByTestId('edit-title')).toHaveValue('A draft title');
  await expect(page.getByTestId('edit-draft')).toBeVisible();
  await page.getByTestId('edit-cancel').click();
  const dialog = page.getByRole('alertdialog', { name: ru('item.discard.title') });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: ru('item.discard.ok') }).click();
  await expect(
    page.getByRole('heading', { level: 2, name: 'Answer not saved on a slow network' }),
  ).toBeVisible();
});

test('Escape in the editor cancels only the edit, asking first when the text changed (#1517 P1-7)', async ({
  page,
}) => {
  await openTask(page);
  const edit = page.getByRole('button', { name: ru('item.editAria') });
  const taskUrl = new RegExp(`/t/${String(number)}$`);

  // Nothing typed: Escape closes the editor at once, focus back on «Изменить», the pane stays.
  await edit.click();
  await expect(page.getByTestId('edit-title')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(edit).toBeFocused();
  await expect(page).toHaveURL(taskUrl);

  // Typed: Escape asks; keeping the edit returns to the field with the text.
  await edit.click();
  await page.getByTestId('edit-title').fill('A title typed in passing');
  await page.keyboard.press('Escape');
  const dialog = page.getByRole('alertdialog', { name: ru('item.discard.title') });
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(taskUrl);
  await dialog.getByRole('button', { name: ru('item.discard.keep') }).click();
  await expect(page.getByTestId('edit-title')).toBeFocused();
  await expect(page.getByTestId('edit-title')).toHaveValue('A title typed in passing');

  // Discarding goes back to the task as saved, focus on «Изменить».
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: ru('item.discard.ok') }).click();
  await expect(edit).toBeFocused();
  await expect(page).toHaveURL(taskUrl);
  await expect(
    page.getByRole('heading', { level: 2, name: 'Answer not saved on a slow network' }),
  ).toBeVisible();
  await expectAccessible(page, 'task after a cancelled edit');
});

test('Escape outside a field closes the pane and focus returns to the board row (#1517 P1-7, P2-7)', async ({
  page,
}) => {
  test.skip((page.viewportSize()?.width ?? 0) < 900, 'the phone shows the task as a page with Back');
  // Opened from the board, as an owner would: the first task row (a lane shows five, so a newer task may be folded).
  await page.goto(`/p/${SLUG}/board`);
  const row = page.locator(`#tc-main a[href^="/p/${SLUG}/t/"]`).first();
  const href = await row.getAttribute('href');
  await row.click();
  await expect(page).toHaveURL(new RegExp(`${String(href)}$`));
  await page.getByRole('button', { name: ru('item.editAria') }).focus();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(new RegExp(`/p/${SLUG}/board$`));
  await expect(page.locator(`#tc-main a[href="${String(href)}"]`)).toBeFocused();
});

test('a status pick saves at once, keeps focus on the picker and lands in History', async ({ page }) => {
  await openTask(page);
  const status = page.getByRole('button', { name: `${ru('item.status')}: ${ru('board.status.approved')}` });
  await status.click();
  const menu = page.getByRole('menu');
  await expect(
    menu.getByRole('menuitemradio', { name: new RegExp(ru('board.status.approved')) }),
  ).toBeFocused();
  await expectAccessible(page, 'status picker open');
  await menu.getByRole('menuitemradio', { name: new RegExp(`^${ru('board.status.qa')}`) }).click();
  const changed = page.getByRole('button', { name: `${ru('item.status')}: ${ru('board.status.qa')}` });
  await expect(changed).toBeFocused();
  await expect(page.getByTestId('task-history')).toContainText('Статус: Одобрено → Проверка');
});

test('a comment that reads like /approve is only a comment, and says so', async ({ page }) => {
  await openTask(page);
  const box = page.getByLabel(ru('item.comment'));
  await box.fill('/approve please');
  await expect(page.getByTestId('comment-command-note')).toHaveText(ru('item.commentCmdNoDecision'));
  await page.getByTestId('comment-send').click();
  await expect(box).toHaveValue('');
  await expect(box).toBeFocused();
  await expect(page.getByTestId('task-history')).toContainText('/approve please');
  // The status is untouched: a comment never approves anything.
  await expect(
    page.getByRole('button', { name: `${ru('item.status')}: ${ru('board.status.approved')}` }),
  ).toBeVisible();
});

test('a save over a newer version keeps the owner’s text and can save it over theirs', async ({
  page,
  stack,
}) => {
  await openTask(page);
  await page.getByRole('button', { name: ru('item.editAria') }).click();
  await page.getByTestId('edit-body').fill('My details');
  const api = await apiClient(stack);
  try {
    await patchItem(api, SLUG, number, { body: 'The PM’s details' });
  } finally {
    await api.dispose();
  }
  await page.getByTestId('edit-save').click();
  await expect(page.getByTestId('edit-conflict')).toContainText(ru('item.err.conflict.title'));
  await expect(page.getByTestId('edit-body')).toHaveValue('My details');
  await page.getByRole('button', { name: ru('item.err.conflict.see') }).click();
  await expect(page.getByTestId('edit-theirs')).toContainText('The PM’s details');
  await expectAccessible(page, 'task conflict');
  await page.getByRole('button', { name: ru('item.err.conflict.mine') }).click();
  await expect(page.getByTestId('task-details')).toHaveText('My details');
});

test('a dropped write is retried with the same idempotency key, a 403 says only the owner may', async ({
  page,
}) => {
  await openTask(page);
  const keys: string[] = [];
  let calls = 0;
  await page.route(`**/api/v1/projects/${SLUG}/items/${String(number)}/comments`, async (route) => {
    if (route.request().method() !== 'POST') {
      await route.fallback();
      return;
    }
    keys.push(route.request().headers()['idempotency-key'] ?? '');
    calls += 1;
    if (calls === 1) {
      await route.abort('internetdisconnected');
      return;
    }
    await route.fallback();
  });
  await page.getByLabel(ru('item.comment')).fill('Retry me');
  await page.getByTestId('comment-send').click();
  const failure = page.getByTestId('tracker-failure');
  await expect(failure).toContainText(ru('item.err.network.title'));
  await expect(failure.getByRole('button', { name: ru('item.err.retry') })).toBeFocused();
  await failure.getByRole('button', { name: ru('item.err.retry') }).click();
  await expect(page.getByTestId('task-history')).toContainText('Retry me');
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);

  await page.route(`**/api/v1/projects/${SLUG}/items/${String(number)}`, async (route) => {
    if (route.request().method() !== 'PATCH') {
      await route.fallback();
      return;
    }
    await route.fulfill({
      status: 403,
      contentType: 'application/problem+json',
      body: JSON.stringify({
        type: 'https://team-console/problems/owner-only',
        title: 'Owner only',
        status: 403,
      }),
    });
  });
  await page.getByRole('button', { name: `${ru('item.kind')}: ${ru('board.kind.bug')}` }).click();
  await page.getByRole('menuitemradio', { name: new RegExp(`^${ru('board.kind.chore')}`) }).click();
  await expect(page.getByTestId('tracker-failure')).toContainText(ru('item.err.forbidden.title'));
  await expect(page.getByTestId('tracker-retry')).toHaveCount(0);
});

test('an unknown number says there is no such task', async ({ page }) => {
  await page.goto(`/p/${SLUG}/t/999`);
  await expect(page.getByTestId('task-not-found')).toContainText('Задачи #999 нет в team-console');
  await expectAccessible(page, 'task not found');
});
