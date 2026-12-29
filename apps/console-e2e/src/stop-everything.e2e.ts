import type { Page, TestInfo } from '@playwright/test';
import { OWNER_ACCOUNT_ID } from '@shared/contracts';
import {
  hideStop,
  ONLINE_JOB_ID,
  OUTSIDE_PROJECT,
  reportEnded,
  seedRunningWork,
  seedRunUnderWay,
  STOP_PROJECT,
} from './support/account-stop';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { holdRead } from './support/route-body';
import { apiClient, type Stack } from './support/stack';

/**
 * «Остановить всё» (#1559) on the real local stack at 1440 px and 390 px: the owner stops running work from the last
 * row of the menu, reads on `/stop` what each computer said, sees a computer's report arrive, and resumes. The Worker's
 * own routes do the stop and the resume.
 */

const isPhone = (testInfo: TestInfo): boolean => testInfo.project.name !== 'desktop';

async function pressStop(page: Page, testInfo: TestInfo): Promise<void> {
  if (isPhone(testInfo)) {
    await page.getByRole('button', { name: ru('shell.openSwitcher') }).click();
    await page.getByTestId('sheet-stop').click();
  } else {
    await page.getByTestId('sidebar-stop').click();
  }
}

async function stopThroughApi(stack: Stack): Promise<void> {
  const api = await apiClient(stack);
  try {
    const stopped = await api.post(`/api/v1/accounts/${OWNER_ACCOUNT_ID}/stop`, { data: {} });
    expect(stopped.status(), await stopped.text()).toBe(201);
  } finally {
    await api.dispose();
  }
}

test.beforeEach(({ stack }) => {
  requireLocalStack(stack);
});

test('the owner stops everything, sees who answered, and resumes', async ({ page, stack }, testInfo) => {
  test.setTimeout(120_000);
  await seedRunningWork(stack, testInfo.workerIndex);

  await page.goto('/overview');
  await pressStop(page, testInfo);
  const confirm = page.getByRole('alertdialog', { name: ru('stop.confirm.title') });
  await expect(confirm).toBeVisible();
  await expect(confirm.getByRole('button', { name: ru('stop.confirm.cancel') })).toBeFocused();
  await expect(confirm).toContainText(ru('stop.confirm.stops'));
  await expect(confirm).toContainText(OUTSIDE_PROJECT);
  await expectAccessible(page, 'stop confirmation');
  await confirm.getByRole('button', { name: ru('stop.confirm.ok') }).click();

  await expect(page).toHaveURL(/\/stop$/);
  const heading = page.getByRole('heading', { level: 1, name: ru('stop.page.stopped.title') });
  await expect(heading).toBeFocused();
  await expect(page.getByTestId('stop-summary')).toHaveText(
    'Отменено заданий: 3. Ждём ответа: 2. В GitHub Actions: 1.',
  );
  const waiting = page.getByTestId('stop-waiting');
  await expect(waiting).toContainText('Ждём ответа от mac-studio');
  await expect(waiting).toContainText('mac-mini не на связи с');
  await expect(page.getByTestId('stop-actions').getByRole('link')).toHaveAttribute(
    'href',
    /\/actions\/runs\/1234567890$/,
  );
  await expect(page.getByTestId('stop-outside')).toContainText(OUTSIDE_PROJECT);
  // The way back is by the title: in view without scrolling, on the phone too.
  await expect(page.getByTestId('stop-resume')).toBeInViewport({ ratio: 1 });
  await expectAccessible(page, 'stop page');

  // The page asks again by itself while a computer is awaited.
  await reportEnded(testInfo.workerIndex, ONLINE_JOB_ID);
  await expect(page.getByTestId('stop-ended')).toContainText('mac-studio', { timeout: 20_000 });
  await expect(page.getByTestId('stop-news')).toHaveText(
    /^mac-studio: завершено заданий: 1\. Ждём ещё: 1\.$/,
  );

  await page.getByTestId('stop-resume').click();
  const resume = page.getByRole('alertdialog');
  await expect(resume).toContainText('2 задания из очереди.');
  await expect(resume).toContainText('Ещё не ответили: mac-mini.');
  await expectAccessible(page, 'resume confirmation');
  await resume.getByRole('button', { name: ru('stop.resume.ok') }).click();
  await expect(page.getByRole('heading', { level: 1, name: ru('stop.page.resumed.title') })).toBeFocused();
  await expect(page.getByTestId('stop-resume')).toHaveCount(0);
});

test('while work is stopped every screen says so and nothing can be started', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(120_000);
  await seedRunningWork(stack, testInfo.workerIndex);
  await stopThroughApi(stack);

  await page.goto(`/p/${STOP_PROJECT}/board?tab=runs`);
  const banner = page.getByTestId('stopped-banner');
  await expect(banner).toContainText('Работа остановлена сегодня в');
  const start = page.getByTestId('run-now-submit');
  await expect(start).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByTestId('run-now-reason')).toContainText(ru('stop.off.owner'));
  // The queued jobs wait for the resume, the cancelled ones say why they ended.
  await expect(page.getByTestId('jobs-current')).toContainText(ru('jobs.hold.accountStopped'));
  await expect(page.getByTestId('job-stopped').first()).toContainText('Отменено: работа остановлена');
  await expectAccessible(page, 'board while stopped');

  await page.goto(`/p/${STOP_PROJECT}/chat`);
  await expect(banner).toBeVisible();
  await expect(page.getByTestId('chat-stopped')).toContainText(ru('chat.stopped.note'));
  await expectAccessible(page, 'chat while stopped');

  await banner.getByRole('link').click();
  await expect(page).toHaveURL(/\/stop$/);
});

test('a run under way waits for the resume: no screen names its step as running', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(120_000);
  await seedRunningWork(stack, testInfo.workerIndex);
  await seedRunUnderWay(stack, testInfo.workerIndex);
  const going = ru('run.boardLine', { n: 1, max: 20 });
  const waiting = ru('run.boardLineStopped', { n: 1, max: 20 });

  await page.goto(`/p/${STOP_PROJECT}/run`);
  const chip = page.getByTestId('run-chip');
  await expect(chip).toHaveText(going);

  await stopThroughApi(stack);
  await page.reload();
  await expect(chip).toHaveText(waiting);
  await expect(chip.locator('tc-live-dot')).toHaveCount(0);
  await expect(page.getByTestId('run-stopped')).toBeVisible();
  await expect(page.getByTestId('run-view')).not.toContainText(/идёт/i);
  await expectAccessible(page, 'run while stopped');
  await testInfo.attach('run-stopped', { body: await page.screenshot(), contentType: 'image/png' });

  await page.goto(`/p/${STOP_PROJECT}/board?tab=runs`);
  const line = page.getByTestId('run-board-line-state');
  await expect(line).toHaveText(waiting);

  await page.getByTestId('stopped-banner').getByRole('link').click();
  await page.getByTestId('stop-resume').click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: ru('stop.resume.ok') })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: ru('stop.page.resumed.title') })).toBeFocused();
  await page.goto(`/p/${STOP_PROJECT}/run`);
  await expect(chip).toContainText(/^\s*Идёт · шаг/);
});

test('without the switch there is no control, but stopped work still leads to its page', async ({
  page,
  stack,
}, testInfo) => {
  test.setTimeout(90_000);
  await seedRunningWork(stack, testInfo.workerIndex);
  await hideStop(page);
  const row = page.getByTestId(isPhone(testInfo) ? 'sheet-stop' : 'sidebar-stop');
  const openMenu = async (): Promise<void> => {
    const accounts = page.waitForResponse((answer) => new URL(answer.url()).pathname === '/api/v1/accounts');
    await page.goto('/overview');
    await accounts;
    if (isPhone(testInfo)) {
      await page.getByRole('button', { name: ru('shell.openSwitcher') }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
    }
  };
  await openMenu();
  await expect(row).toHaveCount(0);

  await stopThroughApi(stack);

  await openMenu();
  await expect(row).toContainText(ru('stop.entry.stopped'));
  await row.click();
  await expect(page).toHaveURL(/\/stop$/);
  await expect(page.getByRole('heading', { level: 1, name: ru('stop.page.stopped.title') })).toBeVisible();
});

test('on a return visit the control’s arrival moves no other row, so a press under way is not lost', async ({
  page,
  stack,
}, testInfo) => {
  test.skip(isPhone(testInfo), 'the phone’s menu opens on a tap, over what has been read');
  await seedRunningWork(stack, testInfo.workerIndex);
  // The first visit teaches the device that the row is there (#1689).
  await page.goto('/overview');
  await expect(page.getByTestId('sidebar-stop')).toBeVisible();
  const release = await holdRead(page, 'accounts');
  await page.goto('/overview');
  const settings = page.getByRole('link', { name: ru('shell.settings'), exact: true });
  await expect(page.getByTestId('sidebar-limits')).toBeVisible();
  await expect(page.getByTestId('sidebar-stop')).toHaveCount(0);

  await settings.hover();
  await page.mouse.down();
  release();
  await expect(page.getByTestId('sidebar-stop')).toBeVisible();
  await page.mouse.up();
  await expect(page).toHaveURL(/\/settings/);
});
