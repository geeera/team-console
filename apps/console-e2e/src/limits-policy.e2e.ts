import type { APIRequestContext, Page, Route } from '@playwright/test';
import {
  RUNNER_LIMITS_VERSION,
  type ClaimResponse,
  type JobListDto,
  type RunnerLimitsReportDto,
} from '@shared/contracts';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import {
  asRunner,
  claimStatus,
  enrolRunner,
  orchestrateDevelopers,
  runnerJwt,
  seedDeveloperItems,
  type E2eRunner,
} from './support/runner';
import { apiClient, seed } from './support/stack';
import { localD1, switchToConsoleTracker } from './support/tracker-seed';
import { pickOption } from './support/select';
import { fetchRoute, forwarded } from './support/route-body';

/**
 * The limits policy at claim time (#1326 S3) end to end on the local stack. A real runner reports a rejected
 * five-hour window on its heartbeat (as the binary does from the CLI's `rate_limit_event`), so the default policy holds
 * it at zero: the claim answers 204 with a `Retry-After` no later than the idle interval, the board says the runners
 * are limited until the reset, Run now still queues, and the queued card says why it waits. Response bodies are read
 * through `page.route` + `route.fetch()`, so the assertions are on what the API sent.
 */

const SLUG = 'team-console';
/** Two hours ahead: the reset the reading names. */
const RESET_IN_MS = 2 * 60 * 60 * 1000;

function rejectedReport(resetsAt: string): RunnerLimitsReportDto {
  return {
    v: RUNNER_LIMITS_VERSION,
    signIn: 'subscription',
    readings: [
      {
        window: 'five_hour',
        status: 'rejected',
        utilization: 1,
        resetsAt,
        limiting: true,
        observedAt: new Date().toISOString(),
      },
    ],
  };
}

/** One review job claimed by the runner, a heartbeat with the limits report, then finished. */
async function runJobReporting(
  api: APIRequestContext,
  runner: E2eRunner,
  report: RunnerLimitsReportDto,
): Promise<void> {
  const queued = await api.post(`/api/v1/projects/${SLUG}/jobs`, { data: { kind: 'review', role: 'qa' } });
  expect(queued.status(), await queued.text()).toBe(201);
  const claim = (await asRunner(api, runner, '/jobs/claim', {})) as ClaimResponse;
  await asRunner(api, runner, `/jobs/${claim.job.id}/heartbeat`, { limits: report });
  await asRunner(api, runner, `/jobs/${claim.job.id}/finish`, { result: 'finished', summary: 'Reviewed' });
}

/** The jobs list as the API sent it, the newest read. */
async function captureJobs(page: Page): Promise<() => JobListDto> {
  let seen: JobListDto | null = null;
  await page.route(
    (url) => url.pathname === `/api/v1/projects/${SLUG}/jobs`,
    async (route: Route) => {
      if (route.request().method() !== 'GET') {
        await route.fallback();
        return;
      }
      const fetched = await fetchRoute(route);
      seen = fetched.json() as JobListDto;
      await route.fulfill(forwarded(fetched));
    },
  );
  return () => {
    if (seen === null) {
      throw new Error('the jobs list was not read');
    }
    return seen;
  };
}

test.beforeEach(async ({ stack }, testInfo) => {
  requireLocalStack(stack);
  await seed(stack, [`geeera/${SLUG}`]);
  await switchToConsoleTracker(testInfo.workerIndex, SLUG, 'TC');
});

test('a rejected limit holds the runner at zero: 204 with an early Retry-After, the board says why, Run now still queues', async ({
  page,
  stack,
}, testInfo) => {
  const api = await apiClient(stack);
  try {
    const runner = await enrolRunner(api, SLUG);
    expect(await claimStatus(api, runner)).toBe(204);
    const resetsAt = new Date(Date.now() + RESET_IN_MS).toISOString().replace(/\.\d{3}Z$/, '.000Z');
    await runJobReporting(api, runner, rejectedReport(resetsAt));

    // 1. The claim: a queued job is not handed out while the reading rejects; the runner is told to poll again soon.
    const queued = await api.post(`/api/v1/projects/${SLUG}/jobs`, {
      data: { kind: 'review', role: 'security' },
    });
    expect(queued.status(), await queued.text()).toBe(201);
    const held = await api.post('/api/v1/runner/jobs/claim', {
      data: {},
      headers: { Authorization: `Bearer ${runnerJwt(runner)}` },
    });
    expect(held.status()).toBe(204);
    const retryAfter = Number(held.headers()['retry-after']);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(RESET_IN_MS / 1000);

    // 2. The board: availability `limited` until the reset, the queued card's held line, the owner's link.
    const jobs = await captureJobs(page);
    await page.goto(`/p/${SLUG}/board?tab=runs`);
    const runs = page.getByTestId('runs');
    const availability = runs.getByTestId('jobs-availability');
    await expect(availability).toHaveAttribute('data-availability', 'limited');
    await expect(availability).toContainText(/Ждёт сброса лимита (.+ )?в \d{2}:\d{2}/);
    await expect(availability.getByTestId('jobs-availability-limits')).toHaveAttribute('href', '/limits');
    expect(jobs().runnerAvailability).toBe('limited');
    expect(jobs().runnerLimitedUntil).toBe(resetsAt);

    const card = runs.getByTestId('jobs-current').getByTestId('job-card');
    await expect(card).toHaveCount(1);
    const line = card.getByTestId('job-held');
    await expect(line).toHaveAttribute('data-reason', 'limit-reset');
    await expect(line).toContainText(/Ждёт сброса лимита (.+ )?в \d{2}:\d{2}/);
    await expect(line.getByRole('link', { name: ru('jobs.hold.more') })).toHaveAttribute('href', '/limits');
    const hold = jobs().jobs.find((job) => job.state === 'queued')?.held;
    // A reset holds every runner, so it names none.
    expect(hold).toEqual({ reason: 'limit-reset', until: resetsAt, cap: 0, runnerId: null });
    await expectAccessible(page, 'Board, runners limited, a held job');
    // The whole screen at the project's viewport (1440 px on the Mac, 390 px on the phone).
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('board-limited-held.png') });

    // 3. Run now still queues while limited, and says the job starts after the reset.
    await pickOption(runs.getByRole('combobox', { name: ru('jobs.runNow.kind') }), 'digest');
    await runs.getByTestId('run-now-submit').click();
    await expect(runs.getByTestId('run-now-outcome')).toHaveText(
      ru('jobs.runNow.queuedLimited', { kind: ru('jobs.kind.digest') }),
    );
    await expect(runs.getByTestId('jobs-current').getByTestId('job-card')).toHaveCount(2);
    expect(await claimStatus(api, runner)).toBe(204);

    // 4. The owner's «Подробнее» opens «Лимиты» (#1326 S2).
    await runs.getByTestId('jobs-current').getByTestId('job-held-more').first().click();
    await expect(page).toHaveURL(/\/limits$/);
    await expect(page.getByRole('heading', { level: 1, name: ru('limits.title') })).toBeVisible();
  } finally {
    await api.dispose();
  }
});

test('the run view says why a task waits: the child’s note and one summary line, «Лимиты» for the owner', async ({
  page,
  stack,
}, testInfo) => {
  const api = await apiClient(stack);
  try {
    const runner = await enrolRunner(api, SLUG);
    expect(await claimStatus(api, runner)).toBe(204);
    await seedDeveloperItems(testInfo.workerIndex, SLUG);
    const started = await api.post(`/api/v1/projects/${SLUG}/orchestration/start`, { data: {} });
    expect(started.status(), await started.text()).toBe(201);
    // The step mints two developer tasks; the runner takes the first and reports a rejected window while on it.
    const first = await orchestrateDevelopers(api, runner, SLUG, 'Two tasks for the developers.');
    const task = (await asRunner(api, runner, '/jobs/claim', {})) as ClaimResponse;
    expect(task.job.id).toBe(first.id);
    const resetsAt = new Date(Date.now() + RESET_IN_MS).toISOString().replace(/\.\d{3}Z$/, '.000Z');
    await asRunner(api, runner, `/jobs/${task.job.id}/heartbeat`, { limits: rejectedReport(resetsAt) });

    await page.goto(`/p/${SLUG}/run`);
    const view = page.getByTestId('run-view');
    await view
      .getByTestId('run-view-switch')
      .getByRole('radio', { name: ru('teamGraph.view.steps') })
      .click();
    const summary = view.getByTestId('run-held');
    await expect(summary).toContainText(/^1 ждёт сброса лимита (.+ )?в \d{2}:\d{2}/);
    await expect(summary.getByRole('link', { name: ru('run.limitsLink') })).toHaveAttribute(
      'href',
      '/limits',
    );

    const children = view.getByTestId('run-step').first().getByTestId('run-child');
    await expect(children).toHaveCount(2);
    // The running task keeps its row; the queued one carries the reason in its note slot.
    await expect(children.first().getByTestId('run-child-held')).toHaveCount(0);
    const note = children.nth(1).getByTestId('run-child-held');
    await expect(note.getByTestId('job-held')).toHaveAttribute('data-reason', 'limit-reset');
    await expect(note).toContainText(/Ждёт сброса лимита (.+ )?в \d{2}:\d{2}/);
    await expect(children.nth(1)).toHaveAttribute('data-state', 'queued');
    // The run's cost (UX §9), the owner's: a task still runs, so the sum so far.
    await expect(view.getByTestId('run-cost')).toContainText(ru('cost.run', { usd: '' }).trim());
    await expectAccessible(page, 'Run view, a task held by the limits');
    await page.screenshot({ path: testInfo.outputPath('run-view-limited-held.png') });
  } finally {
    await api.dispose();
  }
});

test('a newer allowed reading frees the same runner: the hold is worked out from readings, never stored', async ({
  stack,
}, testInfo) => {
  const api = await apiClient(stack);
  try {
    const runner = await enrolRunner(api, SLUG);
    expect(await claimStatus(api, runner)).toBe(204);
    await runJobReporting(api, runner, rejectedReport(new Date(Date.now() + RESET_IN_MS).toISOString()));
    const queued = await api.post(`/api/v1/projects/${SLUG}/jobs`, {
      data: { kind: 'review', role: 'security' },
    });
    expect(queued.status(), await queued.text()).toBe(201);
    expect(await claimStatus(api, runner)).toBe(204);

    // A held runner gets no job to beat on, so its next reading is written where the heartbeat writes it.
    await allowedReading(testInfo.workerIndex, runner.id);
    const freed = (await asRunner(api, runner, '/jobs/claim', {})) as ClaimResponse;
    expect(freed.job.role).toBe('security');
  } finally {
    await api.dispose();
  }
});

/** A newer `allowed` five-hour reading of the owner's runner at 10 % (the default policy's top tier). */
async function allowedReading(workerIndex: number, runnerId: string): Promise<void> {
  if (!/^[0-9A-HJKMNP-TV-Z]{26}$/.test(runnerId)) {
    throw new Error('runner id is not a ULID');
  }
  const at = new Date(Date.now() + 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  await localD1(
    workerIndex,
    `INSERT INTO runner_limit_readings (runner_id, account_id, limit_window, status, utilization, resets_at, limiting, observed_at, received_at)
     SELECT id, account_id, 'five_hour', 'allowed', 0.1, NULL, 0, '${at}', '${at}' FROM runners WHERE id = '${runnerId}'`,
  );
}
