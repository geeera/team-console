import type { ClaimResponse } from '@shared/contracts';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { asRunner, claimStatus, enrolRunner } from './support/runner';
import { apiClient, seed } from './support/stack';
import { switchToConsoleTracker } from './support/tracker-seed';
import { pickOption } from './support/select';

/**
 * Run now, the job view and the board's Run-log tile (#464, ADR 0008 row 2-E part B) end to end on a console-tracker
 * project: the owner queues a dev slot from the board, a repeat is refused while it is live, a real runner (enrolled
 * through the owner's one-time code, its own Ed25519 key) claims it and reports events, and the board shows the job
 * with that runner by name and its events, then the finished job with its summary. The runner's calls are the
 * runner's own HTTP API, no browser.
 */

const SLUG = 'team-console';

test.beforeEach(({ stack }) => {
  requireLocalStack(stack);
});

test('Run now queues a job, a runner claims it, and the board shows it with the runner, its events and the outcome', async ({
  page,
  stack,
}, testInfo) => {
  await seed(stack, ['geeera/team-console']);
  await switchToConsoleTracker(testInfo.workerIndex, SLUG, 'TC');
  const api = await apiClient(stack);
  try {
    const runner = await enrolRunner(api, SLUG);
    // #775: one poll with nothing queued makes the runner ready, so Run now says «queued», not «waits for the runner».
    expect(await claimStatus(api, runner)).toBe(204);

    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto(`/p/${SLUG}/board`);
    const tile = page.getByTestId('team-stat');
    const runs = page.getByTestId('runs');
    await expect(tile).toHaveAttribute('data-jobs', 'none');
    await expect(tile).toContainText(ru('jobs.tile.none'));
    await expect(runs.getByTestId('jobs-empty')).toContainText(ru('jobs.view.empty'));
    await expectAccessible(page, 'Board, console tracker, no jobs');

    // 1. Run now: the dev slot, queued; the card waits for a runner and the tile counts the queue.
    await pickOption(runs.getByRole('combobox', { name: ru('jobs.runNow.kind') }), 'slot-dev');
    await runs.getByTestId('run-now-submit').click();
    const kind = ru('jobs.kind.slot-dev');
    await expect(runs.getByTestId('run-now-outcome')).toHaveText(ru('jobs.runNow.queued', { kind }));
    const card = runs.getByTestId('jobs-current').getByTestId('job-card');
    await expect(card).toHaveAttribute('data-state', 'queued');
    await expect(card.getByTestId('job-runner')).toHaveText(ru('jobs.card.waitingForRunner'));
    await expect(tile).toContainText(ru('jobs.tile.queued', { n: '1' }));

    // 2. A repeat while it is live is the API's 409 job-exists, said under the button.
    await runs.getByTestId('run-now-submit').click();
    await expect(runs.getByTestId('run-now-error')).toHaveText(ru('jobs.err.exists'));
    await expect(runs.getByTestId('jobs-current').getByTestId('job-card')).toHaveCount(1);
    await expectAccessible(page, 'Board, one queued job, a refused repeat');

    // 3. The runner claims it and reports; Refresh shows it running on that runner with its events.
    const claim = (await asRunner(api, runner, '/jobs/claim', {})) as ClaimResponse;
    expect(claim.job.kind).toBe('slot-dev');
    await asRunner(api, runner, `/jobs/${claim.job.id}/events`, {
      events: [
        { level: 'info', kind: 'started', payload: { skill: 'slot-dev' } },
        { level: 'info', kind: 'log', payload: { line: 'Picked TC-1: Run now on the board' } },
      ],
    });
    await runs.getByTestId('jobs-refresh').click();
    await expect(card).toHaveAttribute('data-state', 'running');
    await expect(card.getByTestId('job-runner')).toHaveText('E2E Mac');
    await expect(card.getByTestId('job-event')).toHaveCount(3);
    await expect(card.getByTestId('job-events')).toContainText('Picked TC-1: Run now on the board');
    await expect(tile).toHaveAttribute('data-jobs', 'running');
    await expect(tile).toContainText(ru('jobs.tile.running', { kind }));
    await expectAccessible(page, 'Board, a running job with events');

    // 4. It finishes: the ended job moves to the recent list with its summary; the tile says how it ended.
    await asRunner(api, runner, `/jobs/${claim.job.id}/finish`, {
      result: 'finished',
      summary: 'Opened PR #512',
    });
    await runs.getByTestId('jobs-refresh').click();
    const recent = runs.getByTestId('jobs-recent').getByTestId('job-card');
    await expect(recent).toHaveAttribute('data-state', 'finished');
    await expect(recent.getByTestId('job-summary')).toHaveText('Opened PR #512');
    await expect(recent.getByTestId('job-runner')).toHaveText('E2E Mac');
    await expect(runs.getByTestId('jobs-empty')).toBeVisible();
    await expect(tile).toContainText(ru('jobs.tile.finished', { kind }));
  } finally {
    await api.dispose();
  }
});

// #810: the claim takes nothing while the team is paused, so the jobs list no longer says `ready`; the paused banner
// names the pause, the tile adds no line of its own, and Run now says the job waits for the pause to lift.
test('with the team paused the tile is team-paused, Run now says the job waits, and resuming lets it be claimed', async ({
  page,
  stack,
}, testInfo) => {
  await seed(stack, ['geeera/team-console']);
  await switchToConsoleTracker(testInfo.workerIndex, SLUG, 'TC');
  const api = await apiClient(stack);
  try {
    const runner = await enrolRunner(api, SLUG);
    expect(await claimStatus(api, runner)).toBe(204);
    const paused = await api.post(`/api/v1/projects/${SLUG}/team/pause`, { data: { reason: 'e2e' } });
    expect(paused.status(), await paused.text()).toBe(201);

    await page.goto(`/p/${SLUG}/board?tab=runs`);
    const runs = page.getByTestId('runs');
    await expect(page.getByTestId('paused-banner')).toBeVisible();
    const availability = runs.getByTestId('jobs-availability');
    await expect(availability).toHaveAttribute('data-availability', 'team-paused');
    await expect(availability).toHaveText('');

    await pickOption(runs.getByRole('combobox', { name: ru('jobs.runNow.kind') }), 'digest');
    await runs.getByTestId('run-now-submit').click();
    await expect(runs.getByTestId('run-now-outcome')).toHaveText(
      ru('jobs.runNow.queuedTeamPaused', { kind: ru('jobs.kind.digest') }),
    );
    await expectAccessible(page, 'Board, team paused, a queued job waits');
    // The claim agrees: nothing is handed out while the pause holds.
    expect(await claimStatus(api, runner)).toBe(204);

    const resumed = await api.post(`/api/v1/projects/${SLUG}/team/resume`, { data: {} });
    expect(resumed.status(), await resumed.text()).toBe(201);
    await page.reload();
    await expect(availability).toHaveAttribute('data-availability', 'ready');
    expect(await claimStatus(api, runner)).toBe(200);
  } finally {
    await api.dispose();
  }
});
