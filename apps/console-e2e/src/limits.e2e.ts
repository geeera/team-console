import type { Page, TestInfo } from '@playwright/test';
import { OWNER_ACCOUNT_ID } from '@shared/contracts';
import { seedConsoleProjects } from './support/console-project';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { enrolRunner } from './support/runner';
import { seedSessionMember, signIn } from './support/session-owners';
import { apiClient, type Stack } from './support/stack';
import { localD1, sqlText } from './support/tracker-seed';
import { observeRoute } from './support/route-body';

/**
 * «Лимиты» (#1326 S2) on the real local stack at 1440 px and 390 px. A runner enrolled through the owner's code has
 * reported its 5-hour window (as the job heartbeat writes it); the owner reaches the page from the account nav, reads
 * the window as words and a meter, changes the concurrency rule through the review dialog, and Settings › Runners
 * links back to the runner's card. A task's cost shows on its screen at API prices; a member gets neither the entry,
 * the page nor the figure. Every state checked passes axe.
 */

const SLUG = 'design-board';
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const iso = (msFromNow: number): string => new Date(Date.now() + msFromNow).toISOString();
const isPhone = (testInfo: TestInfo): boolean => testInfo.project.name !== 'desktop';
const ZONE = 'Europe/Kyiv';
/** One reset instant for the whole spec, seeded and worded from the same value. */
const RESET_AT = new Date(Date.now() + 3 * HOUR_MS);

/**
 * The page's wording of `RESET_AT` in the browser's zone: «сброс в HH:MM» on the same local day, «сброс <день> в
 * HH:MM» past midnight. Derived from the seeded instant, so the spec reads the same at noon and at 23:00 (#1406 QA).
 */
function resetWords(): string {
  const dayOf = (at: Date): string => at.toLocaleDateString('ru-RU', { timeZone: ZONE });
  const time = RESET_AT.toLocaleTimeString('ru-RU', { timeZone: ZONE, hour: '2-digit', minute: '2-digit' });
  if (dayOf(RESET_AT) === dayOf(new Date())) {
    return `сброс в ${time}`;
  }
  const weekday = new Intl.DateTimeFormat('ru-RU', { timeZone: ZONE, weekday: 'short' }).format(RESET_AT);
  return `сброс ${weekday} в ${time}`;
}

/** One console-tracker project on a subscription, a reporting runner, and a task whose two jobs cost 3 + 0.4 $. */
async function seedLimits(stack: Stack, workerIndex: number): Promise<string> {
  await seedConsoleProjects(stack, workerIndex, {
    repos: [`geeera/${SLUG}`],
    consoleProjects: [{ slug: SLUG, prefix: 'DB' }],
  });
  const api = await apiClient(stack);
  let runnerId: string;
  try {
    runnerId = (await enrolRunner(api, SLUG)).id;
  } finally {
    await api.dispose();
  }
  const job = (id: string, role: string, usd: number): string =>
    `INSERT INTO jobs (id, account_id, project_slug, kind, role, payload, requested_by, state, runner_id, created_at,
       started_at, finished_at, result)
     VALUES (${[id, OWNER_ACCOUNT_ID, SLUG, 'task', role, '{"items":[1]}', 'owner', 'finished', runnerId]
       .map(sqlText)
       .join(
         ', ',
       )}, ${sqlText(iso(-3 * HOUR_MS))}, ${sqlText(iso(-3 * HOUR_MS))}, ${sqlText(iso(-2 * HOUR_MS))},
       ${sqlText(JSON.stringify({ metrics: { total_cost_usd: usd } }))});`;
  await localD1(
    workerIndex,
    [
      `INSERT INTO runner_limit_readings
         (runner_id, account_id, limit_window, status, utilization, resets_at, limiting, observed_at, received_at)
       VALUES (${sqlText(runnerId)}, ${sqlText(OWNER_ACCOUNT_ID)}, 'five_hour', 'allowed', 0.62,
         ${sqlText(RESET_AT.toISOString())}, 1, ${sqlText(iso(-60_000))}, ${sqlText(iso(-60_000))});`,
      `INSERT INTO items (project_slug, number, kind, status, tier, title, created_by_kind, created_by, created_at,
         updated_at, approved_at)
       VALUES (${sqlText(SLUG)}, 1, ${['feature', 'approved', 'standard', 'Canvas grid', 'owner', 'owner']
         .map(sqlText)
         .join(', ')}, ${sqlText(iso(-DAY_MS))}, ${sqlText(iso(-DAY_MS))}, ${sqlText(iso(-DAY_MS))});`,
      job('01E2E1326JB000000000000001', 'dev', 3),
      job('01E2E1326JB000000000000002', 'qa', 0.4),
    ].join('\n'),
  );
  return runnerId;
}

async function openLimits(page: Page, testInfo: TestInfo): Promise<void> {
  await page.goto('/overview');
  if (isPhone(testInfo)) {
    // No wait for the first notices read: the sheet follows the live owner signal (#1493).
    await page.getByRole('button', { name: ru('shell.openSwitcher') }).click();
    await page
      .getByRole('dialog')
      .getByRole('link', { name: ru('shell.limits') })
      .click();
  } else {
    await page.getByTestId('sidebar-limits').click();
  }
  await expect(page).toHaveURL(/\/limits$/);
  await expect(page.getByRole('heading', { level: 1, name: ru('limits.title') })).toBeVisible();
}

test.beforeEach(({ stack }) => {
  requireLocalStack(stack);
});

test('the owner reads a runner’s window and changes the concurrency rule through the review', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(90_000);
  await seedLimits(stack, testInfo.workerIndex);
  const saves: number[] = [];
  await page.route(
    (url) => url.pathname === `/api/v1/accounts/${OWNER_ACCOUNT_ID}/limit-policy`,
    async (route) => {
      await observeRoute(route, (fetched) => {
        saves.push(fetched.response.status());
      });
    },
  );

  await openLimits(page, testInfo);
  const card = page.getByTestId('limits-runner');
  await expect(card).toHaveCount(1);
  const window = card.locator('[data-window="five_hour"]');
  await expect(window.locator('.tc-sr-only')).toHaveText(`5 часов: занято 62 %, В норме, ${resetWords()}.`);
  await expect(page.getByTestId('limits-hero')).toBeVisible();
  // #1547 P1-4: the account's run limits are not a project's money budget; this project's own one is one click away.
  await expect(page.getByRole('heading', { name: ru('limits.projectsBudget.title') })).toBeVisible();
  const budgetLink = page.getByTestId('limits-project-entry').getByRole('link');
  await expect(budgetLink).toHaveAttribute('href', `/settings/projects/${SLUG}/team?focus=budget`);
  await expectAccessible(page, 'limits ready');

  // 62 % is in the default rule's middle band (50–75 %, two sessions): one more, then the review dialog.
  const middle = page.getByTestId('limit-policy-sessions-1');
  await expect(middle.getByTestId('stepper-value')).toHaveAttribute('aria-valuenow', '2');
  await middle.getByTestId('stepper-increase').click();
  const review = page.getByRole('button', { name: ru('limits.policy.bar.review') });
  await expect(review).toBeVisible();
  await review.click();
  const dialog = page.getByRole('alertdialog', { name: ru('limits.policy.confirm.title') });
  await expect(dialog).toBeVisible();
  await expectAccessible(page, 'limits review');
  await dialog.getByRole('button', { name: ru('limits.policy.confirm.ok') }).click();
  await expect(dialog).toBeHidden();
  expect(saves).toContain(200);
  await expect(review).toHaveCount(0);
  await expect(page.getByTestId('limit-policy-changed')).toContainText('Изменено');
  await expect(middle.getByTestId('stepper-value')).toHaveAttribute('aria-valuenow', '3');
});

test('Settings › Runners names the window and opens the runner’s card; the task shows its cost at API prices', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(90_000);
  const runnerId = await seedLimits(stack, testInfo.workerIndex);

  await page.goto('/settings/runners');
  const line = page.getByTestId('runner-limits-line');
  await expect(line).toContainText('62');
  await line.getByRole('link', { name: ru('limits.open') }).click();
  await expect(page).toHaveURL(new RegExp(`/limits\\?runner=${runnerId}$`));
  await expect(page.locator(`#tc-limits-runner-${runnerId}`)).toBeVisible();

  await page.goto(`/p/${SLUG}/t/1`);
  const cost = page.getByTestId('task-cost');
  await expect(cost.getByTestId('cost-value')).toContainText(/3,40\s\$ по ценам API/);
  // Jobs that ended before any weekly reading: their share is unknown, not zero (#1562).
  await expect(cost.getByTestId('cost-second')).toHaveText(ru('cost.limit.unknown'));
  await cost.getByText(ru('cost.details')).click();
  await expect(cost.getByTestId('cost-stages')).toBeVisible();
  await expectAccessible(page, 'task cost');
});

test('a member sees no «Лимиты» entry, is told the page is the owner’s, and never asks for a cost', async ({
  page,
  stack,
  context,
}, testInfo) => {
  test.setTimeout(60_000);
  await seedLimits(stack, testInfo.workerIndex);
  const member = await seedSessionMember(testInfo.workerIndex, 'teammate');
  await signIn(context, member);
  const answers: { path: string; status: number }[] = [];
  await page.route(
    (url) => url.pathname.endsWith('/limits') || url.pathname.endsWith('/cost'),
    async (route) => {
      await observeRoute(route, (fetched) => {
        answers.push({ path: new URL(route.request().url()).pathname, status: fetched.response.status() });
      });
    },
  );

  const notices = isPhone(testInfo)
    ? page.waitForResponse((response) => new URL(response.url()).pathname === '/api/v1/notices')
    : undefined;
  await page.goto('/overview');
  await expect(page.getByTestId('sidebar-limits')).toHaveCount(0);
  if (isPhone(testInfo)) {
    // The sidebar never renders on the phone, so the check above proves nothing there (#1494). Wait for the
    // member's notices read (403) to land before asserting absence, so a future regression that shows
    // «Лимиты» only once that read resolves could not slip past (QA follow-up on #1495).
    await notices!;
    await page.getByRole('button', { name: ru('shell.openSwitcher') }).click();
    const sheet = page.getByRole('dialog');
    await expect(sheet.getByRole('link', { name: ru('shell.analytics') })).toBeVisible();
    await expect(sheet.getByTestId('sheet-limits')).toHaveCount(0);
    await page.keyboard.press('Escape');
  }
  await page.goto('/limits');
  await expect(page.getByTestId('limits-forbidden')).toBeVisible();
  await expectAccessible(page, 'limits forbidden');

  // The task screen's last read is its jobs; by then an owner's screen would have asked for the cost too.
  const jobsRead = page.waitForResponse((response) => new URL(response.url()).pathname.endsWith('/jobs'));
  await page.goto(`/p/${SLUG}/t/1`);
  await expect(page.getByRole('heading', { level: 2, name: 'Canvas grid' })).toBeVisible();
  await jobsRead;
  await expect(page.getByTestId('task-assignee')).toBeVisible();
  expect(answers.filter((answer) => answer.path.endsWith('/cost'))).toEqual([]);
  await expect(page.getByTestId('task-cost')).toHaveCount(0);
});
