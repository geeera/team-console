import type { ClaimResponse, OrchestrationDto } from '@shared/contracts';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { asRunner, claimStatus, enrolRunner, runnerJwt } from './support/runner';
import { apiClient, seed } from './support/stack';

/**
 * #1734 on the real local stack: the owner starts the team on a runner whose release runs the chat alone. The runner
 * refuses the step as the released binary does; the run says why it waits, nothing is started again, and the chat
 * keeps working. When the runner starts again, as after an update, the way is open. Runs at 390 px and 1440 px.
 */

const SLUG = 'team-console';
const ORCHESTRATION = `/api/v1/projects/${SLUG}/orchestration`;

test.beforeEach(({ stack }) => {
  requireLocalStack(stack);
});

test('a runner that runs no team steps: said on the board, the run page and the schedule, until it is updated', async ({
  page,
  stack,
}) => {
  await seed(stack, ['geeera/team-console']);
  const api = await apiClient(stack);
  try {
    const runner = await enrolRunner(api, SLUG);
    expect(await claimStatus(api, runner)).toBe(204);

    await page.goto(`/p/${SLUG}/board?tab=runs`);
    const controls = page.getByTestId('runs').getByTestId('orchestration');
    const start = controls.getByRole('button', { name: ru('orchestration.start') });
    await start.click();
    await expect(controls).toHaveAttribute('data-state', 'running');
    const claim = (await asRunner(api, runner, '/jobs/claim', {})) as ClaimResponse;
    expect(claim.job.kind).toBe('orchestrate');
    await asRunner(api, runner, `/jobs/${claim.job.id}/finish`, {
      result: 'failed',
      summary: 'orchestrate jobs are not enabled in this runner release',
      metrics: { reason: 'kind-not-run' },
    });

    // The run waits with its reason; the runner is handed nothing more.
    await page.reload();
    const wait = ru('orchestration.wait.kindNotRun', { step: '1' });
    await expect(controls.getByTestId('orchestration-state')).toHaveText(wait);
    await expect(controls.getByTestId('run-board-line-state')).toHaveText(
      ru('run.boardLineWaiting', { n: '1', max: '20' }),
    );
    await expect(page.getByTestId('runs').getByTestId('job-state').first()).toHaveText(
      ru('jobs.state.notStarted'),
    );
    await expectAccessible(page, 'Board, a run waits for a runner that runs steps');
    expect(await claimStatus(api, runner)).toBe(204);
    await page.goto(`/p/${SLUG}/run`);
    await expect(page.getByText(wait).first()).toBeVisible();
    await expect(page.getByTestId('orchestration-wait-open-runners')).toBeVisible();
    await expectAccessible(page, 'Run page, a run waits for a runner that runs steps');

    // With the run stopped, Start is held back and says what to do; so does the schedule.
    expect((await api.post(`${ORCHESTRATION}/stop`, { data: {} })).status()).toBe(200);
    await page.goto(`/p/${SLUG}/board?tab=runs`);
    await expect(start).toHaveAttribute('aria-disabled', 'true');
    await expect(start).toHaveAccessibleDescription(ru('orchestration.reason.kindNotRun'));
    await expect(controls.getByTestId('orchestration-open-runners')).toHaveAttribute(
      'href',
      '/settings/runners',
    );
    await expectAccessible(page, 'Board, Start held back for the runner');
    expect((await api.post(`${ORCHESTRATION}/start`, { data: {} })).status()).toBe(409);
    await page.goto(`/settings/projects/${SLUG}/team`);
    await expect(page.getByTestId('schedule-start-refused')).toHaveText(ru('schedule.startRefused'));
    await expectAccessible(page, 'Settings › Team, scheduled runs are skipped');

    // The chat is untouched: a message is queued and handed to the same runner.
    const sent = await api.post(`/api/v1/projects/${SLUG}/chat`, {
      data: { body: 'Привет', clientKey: `owner-${crypto.randomUUID()}` },
    });
    expect(sent.status(), await sent.text()).toBe(201);
    const chat = (await asRunner(api, runner, '/jobs/claim', {})) as ClaimResponse;
    expect(chat.job.kind).toBe('chat');

    // The runner starts again: Start is offered with nothing done in the console.
    const self = await api.get('/api/v1/runner/self', {
      headers: { Authorization: `Bearer ${runnerJwt(runner)}` },
    });
    expect(self.status()).toBe(200);
    await page.goto(`/p/${SLUG}/board?tab=runs`);
    await expect(start).toBeEnabled();
    await expect(start).not.toHaveAttribute('aria-disabled', 'true');
    const run = (await (await api.get(ORCHESTRATION)).json()) as OrchestrationDto;
    expect(run.state).toBe('idle');
  } finally {
    await api.dispose();
  }
});
