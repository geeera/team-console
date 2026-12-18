import type { OrchestrationDto, ScheduleDto } from '@shared/contracts';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { claimStatus, enrolRunner } from './support/runner';
import { seedSessionMember, signIn } from './support/session-owners';
import { apiClient, runCron, seed } from './support/stack';
import { localD1, sqlText } from './support/tracker-seed';

/**
 * The scheduled start (#1037, #633 slice 4) on the real local stack. The owner sets a schedule in Settings › Team
 * and, on a Claude subscription, consents to unattended runs (the tick is required). The api's Cron, fired by
 * Miniflare at the slot's time, starts a real console run, requested by the schedule. A paused team's slot is skipped,
 * and the run view says why. A member reads the times and gets no control. Runs at 390 px (iphone) and 1440 px
 * (desktop), light and dark.
 */

const SLUG = 'team-console';
const TEAM = `/settings/projects/${SLUG}/team`;
const SCHEDULE = `/api/v1/projects/${SLUG}/schedule`;
const ORCHESTRATION = `/api/v1/projects/${SLUG}/orchestration`;
const EVERY_DAY = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

/** The whole UTC minute `minutesAgo` before `now`, as a slot and as its `HH:MM`. */
function slotBefore(now: Date, minutesAgo: number): { readonly at: Date; readonly time: string } {
  const at = new Date(Math.floor(now.getTime() / 60_000) * 60_000 - minutesAgo * 60_000);
  const time = `${String(at.getUTCHours()).padStart(2, '0')}:${String(at.getUTCMinutes()).padStart(2, '0')}`;
  return { at, time };
}

/** Backdates the last save, so a slot a minute ago counts as due (a save never fires a slot already past). */
async function backdateSave(workerIndex: number, now: Date): Promise<void> {
  await localD1(
    workerIndex,
    `UPDATE schedules SET updated_at = ${sqlText(new Date(now.getTime() - 3_600_000).toISOString())}
     WHERE project_slug = ${sqlText(SLUG)};`,
  );
}

test.beforeEach(({ stack }) => {
  requireLocalStack(stack);
});

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`${colorScheme} theme`, () => {
    test.use({ colorScheme });

    test('the owner sets a schedule with the consent, and the Cron starts a run at its time', async ({
      page,
      stack,
    }, testInfo) => {
      await seed(stack, ['geeera/team-console']);
      const api = await apiClient(stack);
      try {
        const runner = await enrolRunner(api, SLUG);
        // One poll makes the runner ready: a scheduled start needs one.
        expect(await claimStatus(api, runner)).toBe(204);

        await page.goto(TEAM);
        await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme);
        const section = page.getByTestId('schedule');
        await expect(section.getByRole('heading', { level: 2, name: ru('schedule.title') })).toBeVisible();
        await expect(section.getByTestId('schedule-risk')).toHaveText(ru('schedule.subscriptionNote'));
        await expect(section.getByTestId('schedule-entry')).toHaveCount(0);
        await expectAccessible(page, `Settings › Team, schedule off (${colorScheme})`);

        // Add the prefilled time (Mon–Fri 23:15), switch on, save: the consent comes first.
        await section.getByTestId('schedule-add').click();
        await expect(section.getByTestId('schedule-time')).toHaveValue('23:15');
        // AC 7: the prefilled entry is Mon–Fri; a weekday is a kit toggle chip (#1423 S7), pressed when chosen.
        for (const day of ['mon', 'tue', 'wed', 'thu', 'fri']) {
          await expect(section.getByTestId(`schedule-day-${day}`)).toHaveAttribute('aria-pressed', 'true');
        }
        for (const day of ['sat', 'sun']) {
          await expect(section.getByTestId(`schedule-day-${day}`)).toHaveAttribute('aria-pressed', 'false');
        }
        // #1439: the stored zone shows even where the browser lists it by an older name (Chromium: Europe/Kiev).
        const zone = section.getByTestId('schedule-timezone');
        await expect(zone).toHaveAttribute('data-value', 'Europe/Kyiv');
        await expect(zone).toHaveText('Europe/Kyiv');
        await section.getByTestId('schedule-enabled').click();
        await section.getByTestId('schedule-save').click();
        const consent = page.getByRole('alertdialog', { name: ru('schedule.consent.title') });
        await expect(consent).toContainText(ru('schedule.consent.body'));
        await expectAccessible(page, `Schedule consent (${colorScheme})`);
        await consent.getByTestId('schedule-consent-ok').click();
        await expect(consent.getByRole('alert')).toHaveText(ru('schedule.consent.missing'));
        await consent.getByTestId('schedule-consent-tick').check();
        const saved = page.waitForResponse(
          (response) => response.request().method() === 'PUT' && response.url().endsWith(SCHEDULE),
        );
        await consent.getByTestId('schedule-consent-ok').click();
        expect((await saved).status()).toBe(200);
        await expect(page.getByTestId('schedule-announcement')).toHaveText(ru('schedule.saved'));
        await expect(section.getByTestId('schedule-status')).toBeVisible();
        const stored = (await (await api.get(SCHEDULE)).json()) as ScheduleDto;
        expect(stored).toMatchObject({
          enabled: true,
          timezone: 'Europe/Kyiv',
          accessSource: 'subscription',
        });
        expect(stored.acceptedRiskAt).not.toBeNull();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
          true,
        );
        await expectAccessible(page, `Settings › Team, schedule on (${colorScheme})`);

        // A slot a minute ago, in UTC; the Cron fired as if at now starts a run.
        const now = new Date();
        const slot = slotBefore(now, 1);
        const due = await api.put(SCHEDULE, {
          data: { enabled: true, timezone: 'UTC', entries: [{ days: [...EVERY_DAY], time: slot.time }] },
        });
        expect(due.status()).toBe(200);
        await backdateSave(testInfo.workerIndex, now);
        await runCron(stack, now);

        const run = (await (await api.get(ORCHESTRATION)).json()) as OrchestrationDto;
        expect(run.state).toBe('running');
        const after = (await (await api.get(SCHEDULE)).json()) as ScheduleDto;
        expect(after.last).toMatchObject({ outcome: 'started', slotAt: slot.at.toISOString() });

        // The run view shows the run and the next scheduled start.
        await page.goto(`/p/${SLUG}/run`);
        const view = page.getByTestId('run-view');
        await expect(view.getByTestId('run-chip')).toHaveText(ru('run.boardLine', { n: 1, max: 20 }));
        await expect(view.getByTestId('schedule-line')).toHaveAttribute('data-kind', 'next');
        await expectAccessible(page, `Run view, started by the schedule (${colorScheme})`);
      } finally {
        await api.dispose();
      }
    });
  });
}

test('a paused team’s slot is skipped, and the run view says why', async ({ page, stack }, testInfo) => {
  await seed(stack, ['geeera/team-console']);
  const api = await apiClient(stack);
  try {
    const runner = await enrolRunner(api, SLUG);
    expect(await claimStatus(api, runner)).toBe(204);
    const now = new Date();
    const slot = slotBefore(now, 1);
    const saved = await api.put(SCHEDULE, {
      data: {
        enabled: true,
        timezone: 'UTC',
        entries: [{ days: [...EVERY_DAY], time: slot.time }],
        acceptUnattendedRisk: true,
      },
    });
    expect(saved.status()).toBe(200);
    await backdateSave(testInfo.workerIndex, now);
    // The owner's pause as `team_state` holds it (team-console is on the GitHub tracker here, whose pause is the run log).
    await localD1(
      testInfo.workerIndex,
      `INSERT INTO team_state (project_slug, paused_at, paused_by, failed_streak, updated_at)
       VALUES (${sqlText(SLUG)}, ${sqlText(now.toISOString())}, 'owner', 0, ${sqlText(now.toISOString())})
       ON CONFLICT (project_slug) DO UPDATE SET paused_at = excluded.paused_at, paused_by = 'owner';`,
    );
    await runCron(stack, now);

    const after = (await (await api.get(SCHEDULE)).json()) as ScheduleDto;
    expect(after.last?.outcome).toBe('paused');
    const run = (await (await api.get(ORCHESTRATION)).json()) as OrchestrationDto;
    expect(run.runId).toBeNull();

    await page.goto(`/p/${SLUG}/run`);
    const line = page.getByTestId('run-view').getByTestId('schedule-line');
    await expect(line).toHaveAttribute('data-kind', 'skipped');
    await expect(line).toContainText(ru('schedule.outcome.paused'));
    await expectAccessible(page, 'Run view, a skipped scheduled start');
  } finally {
    await api.dispose();
  }
});

test('a member reads the schedule as text, with no control', async ({ page, stack, context }, testInfo) => {
  await seed(stack, ['geeera/team-console']);
  const api = await apiClient(stack);
  try {
    await enrolRunner(api, SLUG);
    const saved = await api.put(SCHEDULE, {
      data: {
        enabled: true,
        timezone: 'Europe/Kyiv',
        entries: [{ days: ['mon', 'wed'], time: '04:21' }],
        acceptUnattendedRisk: true,
      },
    });
    expect(saved.status()).toBe(200);
  } finally {
    await api.dispose();
  }
  const member = await seedSessionMember(testInfo.workerIndex, 'teammate');
  await signIn(context, member);

  await page.goto(TEAM);
  const readOnly = page.getByTestId('schedule-readonly');
  await expect(readOnly).toContainText('04:21');
  await expect(page.getByTestId('schedule-enabled')).toHaveCount(0);
  await expect(page.getByTestId('schedule-save')).toHaveCount(0);
  await expectAccessible(page, 'Settings › Team, schedule as a member');
});
