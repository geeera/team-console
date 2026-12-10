import type { ClaimResponse, ChildJobListDto, JobWatchDto, OrchestrationDto } from '@shared/contracts';
import type { Locator, Page } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { asRunner, claimStatus, enrolRunner, runnerJwt, type E2eRunner } from './support/runner';
import { seedSessionMember, signIn } from './support/session-owners';
import { apiClient, seed } from './support/stack';
import type { APIRequestContext } from '@playwright/test';

/**
 * The runner's watch on the run view and on Needs you (#1320 S3, UX addendum S16/S17 to #1036) on the real local stack:
 * a runner holds the step and reports its watch on the heartbeat, as the context and stall watchers do (#1320 S1/S2),
 * and finishes with the watcher's metrics. The step's line shows the meter, the numbers and one chip, outside the
 * toggle and outside the live region; a child's line sits after its elapsed time on a Mac and wraps under it on the
 * phone; a finished step shows its history and the danger chip; Needs you shows the stall sentence on the run's wait
 * and the stalled Run-now job's row, with «Запустить снова», to the owner and to nobody else. Runs at 390 px (iphone)
 * and 1440 px (desktop).
 */

const SLUG = 'team-console';
const RUN = `/p/${SLUG}/run`;
const ORCHESTRATION = `/api/v1/projects/${SLUG}/orchestration`;

test.beforeEach(({ stack }) => {
  requireLocalStack(stack);
});

function watchOf(overrides: Partial<JobWatchDto>): JobWatchDto {
  return {
    v: 1,
    state: 'ok',
    contextTokens: 186_000,
    contextLimit: 300_000,
    sessions: 1,
    restarts: 0,
    nudges: 0,
    compactions: 0,
    silentForSeconds: null,
    at: new Date().toISOString(),
    ...overrides,
  };
}

async function heartbeat(
  api: APIRequestContext,
  runner: E2eRunner,
  jobId: string,
  watch: JobWatchDto,
): Promise<void> {
  await asRunner(api, runner, `/jobs/${jobId}/heartbeat`, { watch });
}

async function openSteps(page: Page): Promise<Locator> {
  await page.goto(RUN);
  const view = page.getByTestId('run-view');
  const steps = view.getByTestId('run-view-switch').getByRole('radio', { name: ru('teamGraph.view.steps') });
  if (!(await steps.isChecked())) {
    await steps.click();
  }
  await expect(view.getByTestId('run-step').first()).toBeVisible();
  return view;
}

type Box = NonNullable<Awaited<ReturnType<Locator['boundingBox']>>>;

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  expect(box, 'the element has a box').not.toBeNull();
  return box as Box;
}

/** 390 px: the meter full width above the text; 1440 px: a short meter on the text's own row. */
async function expectLineLayout(line: Locator, isPhone: boolean): Promise<void> {
  const meter = await boxOf(line.locator('tc-meter'));
  const text = await boxOf(line.getByTestId('run-watch-context'));
  const whole = await boxOf(line);
  if (isPhone) {
    // The step's line is indented to its body; the meter fills what is left.
    const inner = await line.evaluate((element) => {
      const style = getComputedStyle(element);
      return element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    });
    expect(meter.width).toBeGreaterThanOrEqual(inner - 1);
    expect(meter.y + meter.height).toBeLessThanOrEqual(text.y + 1);
  } else {
    expect(meter.width).toBeLessThan(whole.width / 4);
    const middle = meter.y + meter.height / 2;
    expect(middle).toBeGreaterThan(text.y);
    expect(middle).toBeLessThan(text.y + text.height);
  }
}

test('a held step and child show their context fill and state; a finished step its history', async ({
  page,
  stack,
}, testInfo) => {
  test.slow();
  const isPhone = testInfo.project.name !== 'desktop';
  await seed(stack, ['geeera/team-console']);
  const api = await apiClient(stack);
  try {
    const runner = await enrolRunner(api, SLUG);
    expect(await claimStatus(api, runner)).toBe(204);
    expect((await api.post(`${ORCHESTRATION}/start`, { data: {} })).status()).toBe(201);
    const step = (await asRunner(api, runner, '/jobs/claim', {})) as ClaimResponse;
    expect(step.job.kind).toBe('orchestrate');

    // S16b: the second session, near its limit.
    await heartbeat(
      api,
      runner,
      step.job.id,
      watchOf({ state: 'near-limit', contextTokens: 251_000, sessions: 2, restarts: 1 }),
    );
    const view = await openSteps(page);
    const stepRow = view.getByTestId('run-step').first();
    const toggle = stepRow.getByTestId('run-step-toggle');
    const name = await toggle.getAttribute('aria-expanded');
    const line = stepRow.locator('tc-run-watch-line');
    await expect(line.getByTestId('run-watch-context')).toHaveText(
      `${ru('run.watch.context', { used: '251 тыс.', limit: '300 тыс.' })} · ${ru('run.watch.session', { n: 2 })}`,
    );
    await expect(line.locator('tc-meter')).toHaveAttribute('aria-hidden', 'true');
    const chip = line.getByTestId('run-watch-chip');
    await expect(chip).toHaveText(ru('run.watch.state.near-limit'));
    await expect(chip).toHaveClass(/tc-chip--warning/);
    // Outside the toggle: its name stays the step's, and the line stays while the step is collapsed.
    await expect(toggle).not.toContainText(ru('run.watch.state.near-limit'));
    await expectLineLayout(line, isPhone);
    if (name === 'true') {
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    }
    await expect(chip).toBeVisible();
    await expectAccessible(page, 'Run view, a step near its context limit');

    // S17c: the stall watcher gave up while the step is still held; the next poll says so, unannounced.
    await heartbeat(api, runner, step.job.id, watchOf({ state: 'escalated', nudges: 2 }));
    await view.getByTestId('run-refresh').click();
    await expect(chip).toHaveText(ru('run.watch.state.escalated'));
    await expect(chip).toHaveClass(/tc-chip--danger/);
    await expect(view.getByTestId('run-announcement')).not.toContainText(ru('run.watch.state.escalated'));
    await expect(view.getByTestId('run-announcement')).not.toContainText('тыс.');

    // The step mints a developer task and finishes after a restart and a reminder: S16e on the step.
    const minted = await api.post(`/api/v1/projects/${SLUG}/jobs/${step.job.id}/children`, {
      data: { role: 'dev', items: [1] },
      headers: { Authorization: `Bearer ${step.jobToken}`, 'X-Runner-Jwt': runnerJwt(runner) },
    });
    expect(minted.status(), await minted.text()).toBe(201);
    await asRunner(api, runner, `/jobs/${step.job.id}/finish`, {
      result: 'finished',
      summary: 'One task for the developers.',
      metrics: { next: 'children', sessions: 2, restarts: 1, nudges: 1, stall: 'nudged' },
    });
    const [task] = ((await minted.json()) as ChildJobListDto).jobs;
    const held = (await asRunner(api, runner, '/jobs/claim', {})) as ClaimResponse;
    expect(held.job.id).toBe(task?.id);
    await heartbeat(api, runner, held.job.id, watchOf({ state: 'silent', silentForSeconds: 720 }));

    await view.getByTestId('run-refresh').click();
    await expect(stepRow.getByTestId('run-watch-finished')).toHaveText(
      ru('run.watch.finished', { sessions: 2, restarts: 1, nudges: 1 }),
    );
    await expect(stepRow.locator('tc-run-watch-line').getByTestId('run-watch-chip')).toHaveCount(0);

    // The child's line: after «идёт …» on a Mac, under the row on the phone; S17a «Молчит 12 мин».
    if ((await stepRow.getByTestId('run-step-toggle').getAttribute('aria-expanded')) !== 'true') {
      await stepRow.getByTestId('run-step-toggle').click();
    }
    const child = stepRow.getByTestId('run-child').first();
    const childLine = child.locator('tc-run-watch-line');
    await expect(childLine.getByTestId('run-watch-chip')).toHaveText(
      ru('run.watch.state.silent', { duration: '12 мин' }),
    );
    await expect(childLine.getByTestId('run-watch-context')).toHaveText(
      ru('run.watch.context', { used: '186 тыс.', limit: '300 тыс.' }),
    );
    await expectLineLayout(childLine, isPhone);
    const title = await boxOf(child.locator('.run-child__title'));
    const childMeter = await boxOf(childLine.locator('tc-meter'));
    if (isPhone) {
      expect(childMeter.y).toBeGreaterThanOrEqual(title.y + title.height - 1);
    } else {
      expect(childMeter.y).toBeLessThan(title.y + title.height);
    }
    await expectAccessible(page, 'Run view, a silent developer and a step with its history');

    // No horizontal scroll at 320 px with the lines shown.
    await page.setViewportSize({ width: 320, height: 720 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  } finally {
    await api.dispose();
  }
});

test('a step the runner gave up on: the danger chip, the stall sentence on Needs you; a member sees the line, not the row', async ({
  page,
  context,
  stack,
}, testInfo) => {
  test.slow();
  await seed(stack, ['geeera/team-console']);
  const api = await apiClient(stack);
  try {
    const runner = await enrolRunner(api, SLUG);
    expect(await claimStatus(api, runner)).toBe(204);
    expect((await api.post(`${ORCHESTRATION}/start`, { data: {} })).status()).toBe(201);
    const step = (await asRunner(api, runner, '/jobs/claim', {})) as ClaimResponse;
    await asRunner(api, runner, `/jobs/${step.job.id}/finish`, {
      result: 'finished',
      summary: 'Waiting for CI.',
      metrics: { sessions: 1, restarts: 0, nudges: 2, stall: 'escalated' },
    });
    const waiting = (await (await api.get(ORCHESTRATION)).json()) as OrchestrationDto;
    expect(waiting).toMatchObject({ state: 'waiting-owner', waitReason: 'next-missing' });

    // Needs you: the stall sentence instead of «обновите раннер», then Continue and the way to the run.
    await page.goto('/needs-you');
    const row = page.getByTestId('orchestration-wait');
    await expect(row.getByTestId('orchestration-wait-body')).toHaveText(
      ru('orchestration.wait.nextMissingStalled', { step: 1, nudges: 2 }),
    );
    const actions = row.locator('.orchestration-wait__actions').locator('button, a');
    await expect(actions).toHaveText([ru('orchestration.wait.continue'), ru('run.openRun')]);
    await expectAccessible(page, 'Needs you, a run whose step the runner gave up on');
    await row.getByRole('link', { name: ru('run.openRun') }).click();
    await expect(page).toHaveURL(new RegExp(`${RUN}$`));

    // S17d on the step: its history and the danger chip.
    const view = await openSteps(page);
    const line = view.getByTestId('run-step').first().locator('tc-run-watch-line');
    await expect(line.getByTestId('run-watch-finished')).toHaveText(
      ru('run.watch.finished', { sessions: 1, restarts: 0, nudges: 2 }),
    );
    await expect(line.getByTestId('run-watch-chip')).toHaveText(ru('run.watch.state.escalated'));
    await expect(line.getByTestId('run-watch-chip')).toHaveClass(/tc-chip--danger/);
    await expectAccessible(page, 'Run view, a step that stopped without its report');

    // A member reads the same line, and Needs you has no row for them.
    const member = await seedSessionMember(testInfo.workerIndex, 'teammate');
    await signIn(context, member);
    const memberView = await openSteps(page);
    const memberLine = memberView.getByTestId('run-step').first().locator('tc-run-watch-line');
    await expect(memberLine.getByTestId('run-watch-finished')).toHaveText(
      ru('run.watch.finished', { sessions: 1, restarts: 0, nudges: 2 }),
    );
    await expect(memberLine.getByTestId('run-watch-chip')).toHaveText(ru('run.watch.state.escalated'));
    await page.goto('/needs-you');
    // The seeded questions are a member's to read too; the rows above them are not.
    await expect(page.getByTestId('lead')).toBeVisible();
    await expect(page.getByTestId('orchestration-wait')).toHaveCount(0);
  } finally {
    await api.dispose();
  }
});

test('a stalled Run-now job: the owner runs it again from Needs you; a member never gets the row', async ({
  page,
  context,
  stack,
}, testInfo) => {
  test.slow();
  await seed(stack, ['geeera/team-console']);
  const api = await apiClient(stack);
  try {
    const runner = await enrolRunner(api, SLUG);
    expect(await claimStatus(api, runner)).toBe(204);
    const queued = await api.post(`/api/v1/projects/${SLUG}/jobs`, { data: { kind: 'slot-dev' } });
    expect(queued.status(), await queued.text()).toBe(201);
    const slot = (await asRunner(api, runner, '/jobs/claim', {})) as ClaimResponse;
    expect(slot.job.kind).toBe('slot-dev');
    await asRunner(api, runner, `/jobs/${slot.job.id}/finish`, {
      result: 'finished',
      summary: 'Waiting for CI.',
      metrics: { nudges: 2, stall: 'escalated' },
    });

    // A member first: the Worker sends the row to an owner only.
    const member = await seedSessionMember(testInfo.workerIndex, 'teammate');
    await signIn(context, member);
    await page.goto('/needs-you');
    await expect(page.getByTestId('lead')).toBeVisible();
    await expect(page.getByTestId('stalled-job')).toHaveCount(0);
    await context.setExtraHTTPHeaders({});

    await page.goto('/needs-you');
    const row = page.getByTestId('stalled-job');
    await expect(row).toHaveAttribute('data-project', SLUG);
    await expect(row.getByRole('heading', { level: 2 })).toHaveText(SLUG);
    await expect(row.getByTestId('stalled-job-body')).toContainText(
      `${ru('jobs.kind.slot-dev')} остановился без отчёта. Напоминаний раннера: 2. Закончился`,
    );
    const again = row.getByRole('button', { name: ru('needsYou.stalledJob.again') });
    const open = row.getByRole('link', { name: ru('needsYou.stalledJob.open') });
    await expect(open).toHaveAttribute('href', `/p/${SLUG}/board?tab=runs`);
    await expectAccessible(page, 'Needs you, a stalled dev slot');

    const enqueued = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' && response.url().endsWith(`/api/v1/projects/${SLUG}/jobs`),
    );
    await again.click();
    expect((await enqueued).status()).toBe(201);
    await expect(page.getByTestId('stalled-job')).toHaveCount(0);
    await expect(page.getByTestId('announcement')).toHaveText(
      ru('jobs.runNow.queued', { kind: ru('jobs.kind.slot-dev') }),
    );
    const next = (await asRunner(api, runner, '/jobs/claim', {})) as ClaimResponse;
    expect(next.job.kind).toBe('slot-dev');
    expect(next.job.id).not.toBe(slot.job.id);
    await expectAccessible(page, 'Needs you, the stalled slot queued again');
  } finally {
    await api.dispose();
  }
});
