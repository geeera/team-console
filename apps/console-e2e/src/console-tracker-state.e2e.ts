import type { Locator, Page } from '@playwright/test';
import { addDays, calendarDayOf } from '@shared/contracts';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { apiClient, seed } from './support/stack';
import { createItem, createSprint, switchToConsoleTracker } from './support/tracker-seed';

/**
 * One state per console-tracker project (#1545, UX audit S10): All projects, Questions, the commands pane and the
 * board say the same thing about a project whose team runs on runners. The stack has no runner, so the team is
 * "no runner" everywhere and never "at work"; the pane offers the board instead of routine-token setup; Move demo
 * writes the tracker's sprint; the board shows a task by its key and without a tier mark until it is sized.
 */

const SLUG = 'team-console';
const TODAY = calendarDayOf(Date.now());
const DUE = addDays(TODAY, 9);
let task = 0;

const dialog = (page: Page) => page.getByRole('alertdialog');
/** The kit DatePicker's typed form (#307): day.month.year. */
const shown = (day: string): string => day.split('-').reverse().join('.');

async function typeDate(field: Locator, day: string): Promise<void> {
  await field.fill(shown(day));
  await field.blur();
}

async function openPanel(page: Page): Promise<void> {
  await page.goto(`/p/${SLUG}/questions`);
  await page.getByTestId('commands-open').click();
  await expect(page.getByTestId('status-sprint')).toContainText('Sprint 01');
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ stack }, testInfo) => {
  requireLocalStack(stack);
  await seed(stack, ['geeera/team-console']);
  await switchToConsoleTracker(testInfo.workerIndex, SLUG, 'TC');
  const api = await apiClient(stack);
  try {
    const sprint = await createSprint(api, SLUG, DUE);
    task = await createItem(api, SLUG, { title: 'Board reads the tracker', status: 'in-progress', sprint });
  } finally {
    await api.dispose();
  }
});

test('All projects says the team has no runner, not at work (P1-1)', async ({ page }) => {
  await page.goto('/overview');
  const tile = page.locator(`[data-testid="overview-row"][data-project="${SLUG}"]`);
  await expect(tile.getByTestId('team')).toHaveText(ru('overview.team.no-runner'));
  await expect(tile.getByTestId('team')).toHaveAttribute('data-team', 'no-runner');
  await expectAccessible(page, 'All projects with a console-tracker project');
});

test('Questions with nothing waiting names the missing runner, never the teams-at-work hint (P1-1)', async ({
  page,
}) => {
  await page.goto(`/p/${SLUG}/questions`);
  const empty = page.getByTestId('empty');
  await expect(empty).toHaveAttribute('data-health', 'noRunner');
  await expect(empty).toContainText(ru('questions.empty.noRunnerTitle'));
  await expect(empty).not.toContainText(ru('needsYou.emptyHint'));
  await expect(empty).not.toContainText(ru('questions.empty.hint'));
  await expect(empty.getByTestId('empty-hold-action')).toHaveAttribute('href', '/settings/runners');
  await expectAccessible(page, 'Questions of a console-tracker project without a runner');
});

test('the commands pane offers the board’s runs and the schedule, never the routine setup (P1-2)', async ({
  page,
}) => {
  await openPanel(page);
  await expect(page.getByTestId('team-state')).toHaveText(ru('commands.status.noRunner'));
  await expect(page.getByTestId('setup-card')).toHaveCount(0);
  await expect(page.locator('[data-slot]')).toHaveCount(0);
  await expect(page.getByTestId('tracker-board-runs')).toHaveAttribute('href', `/p/${SLUG}/board?tab=runs`);
  await expect(page.getByTestId('tracker-schedule')).toHaveAttribute(
    'href',
    `/settings/projects/${SLUG}/team`,
  );
  await expectAccessible(page, 'Commands pane of a console-tracker project');
});

test('Move demo writes the tracker sprint’s demo day (P1-3)', async ({ page, stack }) => {
  await openPanel(page);
  await page.getByTestId('sprint-demo').click();
  const field = dialog(page).getByLabel(ru('commands.demo.field'));
  await expect(field).toHaveValue(shown(DUE));
  const moved = addDays(TODAY, 11);
  await typeDate(field, moved);
  await dialog(page).locator('.tc-confirm__ok').click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.locator('.cp-result')).toContainText(
    ru('commands.demo.done', { sprint: 'Sprint 01', date: '' }).trim(),
  );

  const api = await apiClient(stack);
  try {
    const sprint = (await (await api.get(`/api/v1/projects/${SLUG}/sprints/1`)).json()) as { dueOn: string };
    expect(sprint.dueOn).toBe(moved);
  } finally {
    await api.dispose();
  }
});

test('the board shows the task by its key and with no tier mark until it is sized (P2-2, P2-3)', async ({
  page,
}) => {
  await page.goto(`/p/${SLUG}/board`);
  const row = page.locator(`[data-number="${String(task)}"]`).first();
  await expect(row.getByTestId('item-ref')).toHaveText(`TC-${String(task)}`);
  await expect(row.getByTestId('tier')).toHaveCount(0);
  await expect(page.getByTestId('tier-unset')).toBeVisible();
  await expectAccessible(page, 'Board of a console-tracker project');
});
