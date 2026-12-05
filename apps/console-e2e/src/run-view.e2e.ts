import type { ChildJobListDto, ClaimResponse } from '@shared/contracts';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { asRunner, claimStatus, enrolRunner, runnerJwt } from './support/runner';
import { apiClient, seed } from './support/stack';

/**
 * The team run view (#1036, UX spec on the issue) on the real local stack: the board's «Открыть прогон» opens
 * `/p/:slug/run`, «Команда», on the team graph (#1155); «Шаги» shows the run's story (a pane beside the board on a Mac,
 * its own page on the iPhone), and the choice is kept for the device. The owner starts the team there; a
 * runner claims the step, mints two developer tasks with the step's own token and finishes asking for them; the page
 * shows the step with its children, the running task's event tail and the tally; Stop from the page ends the run and
 * «Прошлый прогон» says so, with «Запустить команду снова». A second case: a step that asks the owner puts the
 * waiting block first, with the way to the questions. Runs at 390 px (iphone) and 1440 px (desktop), light and dark.
 */

const SLUG = 'team-console';
const RUN = `/p/${SLUG}/run`;
const ORCHESTRATION = `/api/v1/projects/${SLUG}/orchestration`;

test.beforeEach(({ stack }) => {
  requireLocalStack(stack);
});

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`${colorScheme} theme`, () => {
    test.use({ colorScheme });

    test('the owner opens the run from the board, starts it, follows its step and tasks, and stops it', async ({
      page,
      stack,
    }, testInfo) => {
      await seed(stack, ['geeera/team-console']);
      const api = await apiClient(stack);
      try {
        const runner = await enrolRunner(api, SLUG);
        expect(await claimStatus(api, runner)).toBe(204);

        // 1. The board's team card leads to the run view.
        await page.goto(`/p/${SLUG}/board?tab=runs`);
        await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme);
        await page.getByTestId('runs').getByTestId('run-open').click();
        await expect(page).toHaveURL(new RegExp(`${RUN}$`));
        const view = page.getByTestId('run-view');
        await expect(view.getByRole('heading', { level: 1 })).toHaveText(ru('teamGraph.title'));
        if (testInfo.project.name !== 'desktop') {
          await expect(view.getByRole('heading', { level: 1 })).toBeFocused();
        }
        // «Схема» is the default: the team graph, then «Шаги» for the run's story.
        await expect(page.getByTestId('team-graph')).toBeVisible();
        await expect(page.getByRole('group', { name: ru('teamGraph.a11y.graph') })).toBeVisible();
        await expectAccessible(page, `Team graph, never ran (${colorScheme})`);
        await view
          .getByTestId('run-view-switch')
          .getByRole('radio', { name: ru('teamGraph.view.steps') })
          .click();
        await expect(page.getByTestId('team-graph')).toHaveCount(0);
        if (testInfo.project.name === 'desktop') {
          // A pane beside the board, like a task.
          await expect(page.locator('tc-run-section-page tc-board-section-page')).toHaveCount(1);
        }
        await expect(view.getByTestId('run-now')).toHaveText(ru('orchestration.state.idle'));
        await expectAccessible(page, `Run view, never ran (${colorScheme})`);

        // 2. Start from the page.
        await view.getByRole('button', { name: ru('orchestration.start') }).click();
        await expect(view.getByTestId('run-now')).toHaveText(ru('run.state.starting'));
        await expect(view.getByTestId('run-chip')).toHaveText(ru('run.boardLine', { n: 1, max: 20 }));

        // 3. A runner claims the step; it mints two tasks with its own token and finishes asking for them.
        const step = (await asRunner(api, runner, '/jobs/claim', {})) as ClaimResponse;
        expect(step.job.kind).toBe('orchestrate');
        const minted = await api.post(`/api/v1/projects/${SLUG}/jobs/${step.job.id}/children`, {
          data: { role: 'dev', items: [1, 2] },
          headers: { Authorization: `Bearer ${step.jobToken}`, 'X-Runner-Jwt': runnerJwt(runner) },
        });
        expect(minted.status(), await minted.text()).toBe(201);
        const [first] = ((await minted.json()) as ChildJobListDto).jobs;
        await asRunner(api, runner, `/jobs/${step.job.id}/finish`, {
          result: 'finished',
          summary: 'Передал две задачи разработчикам.',
          metrics: { next: 'children' },
        });
        const task = (await asRunner(api, runner, '/jobs/claim', {})) as ClaimResponse;
        expect(task.job.id).toBe(first?.id);
        await asRunner(api, runner, `/jobs/${task.job.id}/events`, {
          events: [
            { level: 'info', kind: 'started', payload: { skill: 'dev' } },
            { level: 'info', kind: 'log', payload: { message: 'pnpm test: 41 passed' } },
          ],
        });

        await view.getByTestId('run-refresh').click();
        await expect(view.getByTestId('run-now')).toHaveText(
          ru('run.state.children', { running: 1, queued: 1, finished: 0 }),
        );
        await expect(view.getByTestId('run-tally')).toContainText(
          ru('run.tally.text', { running: 1, queued: 1, finished: 0, failed: 0 }),
        );
        const stepRow = view.getByTestId('run-step').first();
        await expect(stepRow.getByTestId('run-step-toggle')).toHaveAttribute('aria-expanded', 'true');
        await expect(stepRow.getByTestId('run-step-toggle')).toContainText(ru('run.step.next.children'));
        await expect(stepRow.getByTestId('run-summary')).toHaveText('Передал две задачи разработчикам.');
        const children = stepRow.getByTestId('run-child');
        await expect(children).toHaveCount(2);
        await expect(children.first()).toContainText(ru('run.child.task', { item: 1 }));
        await expect(children.first()).toHaveAttribute('data-state', 'running');
        await expect(children.first().getByTestId('job-event').last()).toContainText('pnpm test: 41 passed');
        await expect(children.nth(1)).toHaveAttribute('data-state', 'queued');
        await expectAccessible(page, `Run view, developers working (${colorScheme})`);
        // A log is read, not announced: the live region never carries the event tail.
        await expect(view.getByTestId('run-announcement')).not.toContainText('41 passed');

        // The disclosure closes and opens again, focus kept on its toggle.
        const toggle = stepRow.getByTestId('run-step-toggle');
        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await expect(toggle).toBeFocused();
        await expect(stepRow.getByTestId('run-child')).toHaveCount(0);
        await toggle.click();
        await expect(stepRow.getByTestId('run-child')).toHaveCount(2);

        // 4. Stop from the page: the run ends, its tasks stay listed as cancelled, the last run says so.
        const stopped = page.waitForResponse(
          (response) =>
            response.request().method() === 'POST' && response.url().endsWith(`${ORCHESTRATION}/stop`),
        );
        await view.getByRole('button', { name: ru('orchestration.stop') }).click();
        await page.getByTestId('orchestration-stop-now').click();
        expect((await stopped).status()).toBe(200);
        const last = view.getByTestId('run-last');
        await expect(last).toHaveAttribute('data-reason', 'stopped');
        await expect(last).toContainText(ru('run.last.title'));
        await expect(view.getByRole('button', { name: ru('run.last.again') })).toBeEnabled();
        await expect(view.getByTestId('run-child').first()).toHaveAttribute('data-state', 'cancelled');
        await expectAccessible(page, `Run view, stopped by the owner (${colorScheme})`);
      } finally {
        await api.dispose();
      }
    });

    test('a step that asks the owner puts the waiting block first, with the way to the questions', async ({
      page,
      stack,
    }) => {
      await seed(stack, ['geeera/team-console']);
      const api = await apiClient(stack);
      try {
        const runner = await enrolRunner(api, SLUG);
        expect(await claimStatus(api, runner)).toBe(204);
        expect((await api.post(`${ORCHESTRATION}/start`, { data: {} })).status()).toBe(201);
        const step = (await asRunner(api, runner, '/jobs/claim', {})) as ClaimResponse;
        await asRunner(api, runner, `/jobs/${step.job.id}/finish`, {
          result: 'finished',
          summary: 'One question for the owner.',
          metrics: { next: 'owner' },
        });

        await page.goto(RUN);
        await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme);
        const waiting = page.getByTestId('run-waiting');
        await expect(waiting).toHaveAttribute('role', 'alert');
        await expect(waiting).toContainText(ru('run.waiting.title'));
        await expect(waiting).toContainText(ru('run.state.waiting'));
        await expect(page.getByTestId('run-chip')).toHaveText(ru('run.waiting.title'));
        await expectAccessible(page, `Run view, waiting for the owner (${colorScheme})`);
        await waiting.getByTestId('run-waiting-cta').click();
        await expect(page).toHaveURL(new RegExp(`/p/${SLUG}/questions$`));
      } finally {
        await api.dispose();
      }
    });
  });
}

test('reflows at 320 px with no horizontal scroll (UX spec #1036 §6)', async ({ page, stack }) => {
  await seed(stack, ['geeera/team-console']);
  const api = await apiClient(stack);
  try {
    const runner = await enrolRunner(api, SLUG);
    expect(await claimStatus(api, runner)).toBe(204);
    expect((await api.post(`${ORCHESTRATION}/start`, { data: {} })).status()).toBe(201);
    await page.setViewportSize({ width: 320, height: 720 });
    await page.goto(RUN);
    await expect(page.getByTestId('run-now')).toHaveText(ru('run.state.starting'));
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  } finally {
    await api.dispose();
  }
});
