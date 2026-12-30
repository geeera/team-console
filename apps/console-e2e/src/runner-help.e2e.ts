import type { Locator, Page } from '@playwright/test';
import { OWNER_ACCOUNT_ID } from '@shared/contracts';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { pressTopBarAction } from './support/top-bar';
import { claimCheck, claimStatus, enrolRunner, type E2eRunner } from './support/runner';
import { apiClient, seed, type Stack } from './support/stack';

/**
 * The runner help (#1552): when no runner takes the account's work, the console says why once per state and session,
 * with the exact commands, and keeps a quiet entry in the shell. This stack names release 0.3.0 with minimum 0.2.0, so
 * a runner enrolled as 0.1.0 is below it until it declares the smoke check (what 0.2.0 and later do).
 */

test.use({ runnerHelp: 'fresh' });

test.beforeEach(async ({ stack }) => {
  requireLocalStack(stack);
  await seed(stack, ['geeera/team-console']);
});

async function withApi<T>(
  stack: Stack,
  work: (api: Awaited<ReturnType<typeof apiClient>>) => Promise<T>,
): Promise<T> {
  const api = await apiClient(stack);
  try {
    return await work(api);
  } finally {
    await api.dispose();
  }
}

/** A runner enrolled for the seeded project; `seen` makes its first authenticated call, so it is on line. */
async function runner(stack: Stack, options: { version?: string; seen?: boolean } = {}): Promise<E2eRunner> {
  return withApi(stack, async (api) => {
    const enrolled = await enrolRunner(
      api,
      'team-console',
      options.version ? { version: options.version } : {},
    );
    if (options.seen ?? true) {
      expect(await claimStatus(api, enrolled)).toBeLessThan(300);
    }
    return enrolled;
  });
}

const help = (page: Page): Locator =>
  page.getByRole('dialog').filter({ has: page.locator('tc-runner-help-dialog') });
/** The shell's entry: the sidebar row on a wide screen, the top bar's button (or its «Ещё» item) on the phone. */
function entry(page: Page, isMobile: boolean): Locator {
  return page.getByTestId(isMobile ? 'bar-runner-help' : 'sidebar-runner-help');
}

async function pressEntry(page: Page, isMobile: boolean): Promise<void> {
  if (isMobile) {
    // The phone's top bar: the button while it fits, else the same action from «Ещё».
    await pressTopBarAction(page, 'bar-runner-help', 'runners.help.entry.outdated');
    return;
  }
  await entry(page, false).click();
}

test('no runner: the add-runner wizard opens by itself once, with the reason above its first step', async ({
  page,
}) => {
  await page.goto('/needs-you');
  const wizard = page.getByRole('dialog', { name: ru('runners.enrol.title') });
  await expect(wizard.getByTestId('wizard-help-lead')).toHaveText(ru('runners.help.noRunner.lead'));
  await expectAccessible(page, 'Runner help, no runner');
  await page.keyboard.press('Escape');
  await expect(wizard).toHaveCount(0);

  await page.goto('/overview');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(wizard).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem('tc.runner-help.v1'))).toBe(
    JSON.stringify({ shown: ['no-runner'] }),
  );
});

test('below the minimum: the update commands for 0.1.0, «Позже», the entry reopens it, and it turns «готов»', async ({
  page,
  stack,
  isMobile,
}) => {
  const old = await runner(stack, { version: '0.1.0' });
  await page.goto('/needs-you');
  const dialog = help(page);
  const title = ru('runners.help.outdated.title', { name: 'E2E Mac' });
  await expect(dialog.getByRole('heading', { level: 2, name: title })).toBeFocused();
  await expect(dialog.getByTestId('runner-help-steps').locator('[data-step]')).toHaveCount(4);
  await expect(dialog.locator('[data-step="moveService"]')).toBeVisible();
  await expect(dialog.getByTestId('runner-help-command-download')).toContainText(
    'gh release download v0.3.0',
  );
  await expect(dialog.getByTestId('runner-help-command-download')).toContainText('darwin-arm64');
  await expect(dialog.getByTestId('runner-help-command-apply')).toContainText('sleep 5');
  // The unpack block checks the file again itself: pasting it after a failed step 1 never reaches `sudo tar`.
  await expect(dialog.getByTestId('runner-help-command-unpack')).toContainText(
    /gh attestation verify .+ && grep .+ \| shasum -a 256 -c && sudo tar /,
  );
  if (isMobile) {
    await expect(dialog.getByTestId('runner-help-phone-note')).toBeVisible();
  } else {
    await expect(dialog.getByTestId('runner-help-phone-note')).toHaveCount(0);
  }
  await expectAccessible(page, 'Runner help, outdated');

  // «Позже» closes it; nothing opens again by itself, and focus is not lost.
  await dialog.getByTestId('runner-help-later').click();
  await expect(dialog).toHaveCount(0);
  await page.goto('/overview');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(dialog).toHaveCount(0);

  // The quiet entry reopens it and gets focus back when it closes by Escape.
  await pressEntry(page, isMobile);
  await expect(dialog.getByRole('heading', { level: 2, name: title })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  if (!isMobile) {
    await expect(entry(page, false).locator('button')).toBeFocused();
  }

  // Fixed while open: the runner declares the smoke check (as 0.2.0 does), the next read shows «готов».
  await pressEntry(page, isMobile);
  await expect(dialog.getByRole('heading', { level: 2, name: title })).toBeFocused();
  await withApi(stack, async (api) => {
    await claimCheck(api, old);
  });
  await expect(dialog.getByTestId('runner-help-fixed')).toBeVisible({ timeout: 20_000 });
  // 0.2.0 is inferred from the smoke check, so it is never stated as the exact version.
  await expect(dialog.getByTestId('runner-help-fixed')).toContainText(
    ru('runners.help.fixed.bodyVersionAtLeast', { version: '0.2.0' }),
  );
  await expect(
    dialog.getByRole('heading', { level: 2, name: ru('runners.help.fixed.title', { name: 'E2E Mac' }) }),
  ).toBeFocused();
  await expectAccessible(page, 'Runner help, fixed');
  await dialog.getByTestId('runner-help-done').click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#tc-main')).toBeFocused();
  await expect(entry(page, isMobile)).toHaveCount(0);
});

test('offline: since when, the restart steps, and it turns «готов» once the runner reports in', async ({
  page,
  stack,
}) => {
  const silent = await runner(stack, { seen: false });
  await page.goto('/needs-you');
  const dialog = help(page);
  await expect(
    dialog.getByRole('heading', {
      level: 2,
      name: ru('runners.help.offline.titleNever', { name: 'E2E Mac' }),
    }),
  ).toBeFocused();
  await expect(dialog.getByTestId('runner-help-body')).toContainText('ни разу не выходил на связь');
  await expect(dialog.locator('[data-step]')).toHaveCount(4);
  await expect(dialog.getByTestId('runner-help-command-kickstart')).toContainText('launchctl kickstart -k');
  await expect(dialog.getByTestId('runner-help-waiting')).toBeVisible();
  await expectAccessible(page, 'Runner help, offline');

  await withApi(stack, async (api) => {
    expect(await claimStatus(api, silent)).toBeLessThan(300);
  });
  await expect(dialog.getByTestId('runner-help-fixed')).toBeVisible({ timeout: 20_000 });
});

// #1649: on a wide screen the entry is a sidebar row like «Добавить проект»; more than a «!» tells it apart: its
// weight and the warning chip's glyph.
test('offline: the sidebar entry stands apart from the rows around it', async ({ page, stack, isMobile }) => {
  test.skip(isMobile, 'the sidebar: the phone has the top bar');
  await runner(stack, { seen: false });
  await page.goto('/needs-you');
  await page.keyboard.press('Escape');
  await expect(help(page)).toBeHidden();
  const row = entry(page, false);
  await expect(row).toContainText(ru('runners.help.entry.offline'));
  await expect(row.locator('tc-chip tc-icon svg')).toBeVisible();
  const weightOf = (locator: Locator) =>
    locator.locator('[tc-row-title]').evaluate((title) => Number(getComputedStyle(title).fontWeight));
  expect(await weightOf(row)).toBeGreaterThan(await weightOf(page.getByTestId('sidebar-add-project')));
});

test('a healthy runner opens nothing and shows no entry', async ({ page, stack, isMobile }) => {
  await runner(stack);
  // The help reads the runners right after the first screen; give it that read before judging.
  const answered = page.waitForResponse((response) =>
    response.url().endsWith(`/accounts/${OWNER_ACCOUNT_ID}/runners`),
  );
  await page.goto('/needs-you');
  await answered;
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(entry(page, isMobile)).toHaveCount(0);
});

test('a failed runner read opens nothing and shows no entry, never «no runner»', async ({
  page,
  isMobile,
}) => {
  await page.route(`**/api/v1/accounts/${OWNER_ACCOUNT_ID}/runners`, (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/problem+json',
      body: '{"type":"about:blank","status":503}',
    }),
  );
  const answered = page.waitForResponse((response) =>
    response.url().endsWith(`/accounts/${OWNER_ACCOUNT_ID}/runners`),
  );
  await page.goto('/needs-you');
  await answered;
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(entry(page, isMobile)).toHaveCount(0);
});

test('never opens by itself on Settings › Runners, where the entry still reopens it', async ({
  page,
  stack,
  isMobile,
}) => {
  await runner(stack, { version: '0.1.0' });
  await page.goto('/settings/runners');
  await expect(page.getByTestId('runner-card')).toBeVisible();
  await expect(help(page)).toHaveCount(0);
  await pressEntry(page, isMobile);
  await expect(help(page)).toBeVisible();
  await expect(page.evaluate(() => sessionStorage.getItem('tc.runner-help.v1'))).resolves.toBeNull();
});
