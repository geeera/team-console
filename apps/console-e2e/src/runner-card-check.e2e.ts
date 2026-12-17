import type { Page } from '@playwright/test';
import { withApi } from './support/add-runner';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { claimCheck, enrolRunner, finishCheck, type E2eRunner } from './support/runner';
import { startOnPaperDesk } from './support/skin';
import { seed, type Stack } from './support/stack';
import { fetchRoute } from './support/route-body';

/**
 * «Проверить» on the runner card in Settings › Runners (#1062): the #1059 check, its routes and its panel, started
 * from an enrolled runner's card instead of the wizard. The runner is played over its HTTP API against the stack's
 * real API (the declaration in the claim, the check handed out, its `finish`). «Пульт» is the default skin; Paper Desk
 * is the classic look.
 */

const CHECKS_PATH = /\/api\/v1\/accounts\/[^/]+\/runners\/[^/]+\/checks$/;

test.beforeEach(async ({ stack }) => {
  requireLocalStack(stack);
  await seed(stack, ['geeera/team-console']);
});

/** An enrolled Mac whose first claim declares the check, so it is on line and able to take one. */
async function enrolledRunner(stack: Stack): Promise<E2eRunner> {
  return withApi(stack, async (api) => {
    const runner = await enrolRunner(api, 'all');
    expect(await claimCheck(api, runner)).toBeNull();
    return runner;
  });
}

/** Settings › Runners, then «Проверить» on the runner's card: the sheet opens and the check starts by itself. */
async function openCheck(page: Page) {
  await page.goto('/settings/runners');
  const open = page.getByRole('button', { name: ru('runners.check.aria', { name: 'E2E Mac' }) });
  await expect(open).toHaveText(ru('runners.check.open'));
  const started = page.waitForRequest(
    (request) => request.method() === 'POST' && CHECKS_PATH.test(request.url()),
  );
  await open.click();
  const post = await started;
  expect(post.postDataJSON()).toEqual({ kind: 'smoke' });
  const dialog = page.getByRole('dialog', { name: ru('runners.check.dialogTitle', { name: 'E2E Mac' }) });
  const panel = dialog.getByTestId('runner-check');
  await expect(panel).toHaveAttribute('data-state', 'queued');
  return { dialog, panel, open };
}

async function expectAccessibleDayAndNight(page: Page, screen: string): Promise<void> {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme);
    await expectAccessible(page, `${screen}, ${colorScheme === 'light' ? 'день' : 'ночь'}`);
  }
}

test('under «Пульт» the card’s «Проверить» starts a check that passes, accessible by day and by night', async ({
  page,
  stack,
}) => {
  const runner = await enrolledRunner(stack);
  const { dialog, panel, open } = await openCheck(page);
  await expect(page.locator('html')).toHaveAttribute('data-skin', 'pult');
  await expect(panel).toHaveAttribute('aria-busy', 'true');
  await expect(dialog.getByRole('heading', { level: 3, name: ru('runners.check.heading') })).toBeVisible();
  await expectAccessibleDayAndNight(page, 'Runner card check, waiting for pickup, «Пульт»');

  await withApi(stack, async (api) => {
    const handed = await claimCheck(api, runner);
    expect(handed).not.toBeNull();
    await finishCheck(api, runner, handed?.id ?? '', { result: 'passed', claudeVersion: '2.1.4' });
  });
  await expect(panel).toHaveAttribute('data-state', 'passed');
  await expect(dialog.getByTestId('runner-check-version')).toHaveText('2.1.4');
  await expect(panel).toContainText(ru('runners.check.passed.title'));
  await expect(panel).not.toContainText(/вход проверен|всё работает|готов к заданиям/i);
  await expectAccessibleDayAndNight(page, 'Runner card check, passed, «Пульт»');

  // «Закрыть» closes at once and gives focus back to the card's button.
  await dialog.getByTestId('runner-check-close').click();
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
});

test('on Paper Desk a failed check gives the Mac fix, and «Проверить снова» checks it again', async ({
  page,
  stack,
}) => {
  await startOnPaperDesk(page);
  const runner = await enrolledRunner(stack);
  const { dialog, panel } = await openCheck(page);
  await expect(page.locator('html')).not.toHaveAttribute('data-skin', 'pult');
  await withApi(stack, async (api) => {
    const first = await claimCheck(api, runner);
    expect(first).not.toBeNull();
    await finishCheck(api, runner, first?.id ?? '', { result: 'failed', reason: 'credential-missing' });
  });
  await expect(panel).toHaveAttribute('data-state', 'credential');
  await expect(dialog.getByTestId('runner-check-title')).toContainText(
    ru('runners.check.credential.titleMac'),
  );
  await expect(dialog.getByTestId('runner-check-setup')).toContainText('setup --only credential,check');
  await expectAccessibleDayAndNight(page, 'Runner card check, sign-in missing, Paper Desk');

  await panel.getByTestId('runner-check-start').click();
  await expect(panel).toHaveAttribute('aria-busy', 'true');
  await withApi(stack, async (api) => {
    const second = await claimCheck(api, runner);
    expect(second).not.toBeNull();
    await finishCheck(api, runner, second?.id ?? '', { result: 'passed', claudeVersion: '2.1.6' });
  });
  await expect(panel).toHaveAttribute('data-state', 'passed');
  await expectAccessibleDayAndNight(page, 'Runner card check, passed, Paper Desk');
});

test('a runner below the minimum version shows C8 in the card’s check and starts none', async ({
  page,
  stack,
}) => {
  await withApi(stack, async (api) => {
    const runner = await enrolRunner(api, 'all');
    expect(await claimCheck(api, runner)).toBeNull();
  });
  let starts = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && CHECKS_PATH.test(request.url())) {
      starts += 1;
    }
  });
  // The stack's minimum is above nothing a real runner reports; the list says this one is below it.
  await page.route(/\/api\/v1\/accounts\/[^/]+\/runners$/, async (route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    const fetched = await fetchRoute(route);
    const body = fetched.json() as { runners: { belowMinimum: boolean }[] };
    await route.fulfill({
      response: fetched.response,
      json: { ...body, runners: body.runners.map((row) => ({ ...row, belowMinimum: true })) },
    });
  });
  await page.goto('/settings/runners');
  await page.getByRole('button', { name: ru('runners.check.aria', { name: 'E2E Mac' }) }).click();
  const dialog = page.getByRole('dialog', { name: ru('runners.check.dialogTitle', { name: 'E2E Mac' }) });
  await expect(dialog.getByTestId('runner-check')).toHaveAttribute('data-state', 'outdated');
  await expect(dialog.getByTestId('runner-check-start')).toHaveCount(0);
  expect(starts).toBe(0);
});
