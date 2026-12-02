import type { ClaimResponse, OrchestrationDto } from '@shared/contracts';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { asRunner, claimStatus, enrolRunner } from './support/runner';
import { apiClient, seed } from './support/stack';

/**
 * The graceful stop (#1035, owner decision 2026-11-30) on the real local stack: with a step running on a runner, the
 * owner presses Stop and picks «Завершить текущую задачу»; the controls say the team stops after the current job and
 * offer «Остановить сейчас»; the runner finishes the step and the run ends with no further step. Runs at 390 px
 * (iphone) and 1440 px (desktop), light and dark.
 */

const SLUG = 'team-console';
const BOARD = `/p/${SLUG}/board?tab=runs`;
const ORCHESTRATION = `/api/v1/projects/${SLUG}/orchestration`;

test.beforeEach(({ stack }) => {
  requireLocalStack(stack);
});

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`${colorScheme} theme`, () => {
    test.use({ colorScheme });

    test('Stop › «Завершить текущую задачу» lets the running step finish, then the run ends', async ({
      page,
      stack,
    }) => {
      await seed(stack, ['geeera/team-console']);
      const api = await apiClient(stack);
      try {
        const runner = await enrolRunner(api, SLUG);
        expect(await claimStatus(api, runner)).toBe(204);
        expect((await api.post(`${ORCHESTRATION}/start`, { data: {} })).status()).toBe(201);
        const claim = (await asRunner(api, runner, '/jobs/claim', {})) as ClaimResponse;
        expect(claim.job.kind).toBe('orchestrate');

        await page.goto(BOARD);
        await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme);
        const controls = page.getByTestId('runs').getByTestId('orchestration');
        await expect(controls).toHaveAttribute('data-state', 'running');
        await controls.getByRole('button', { name: ru('orchestration.stop') }).click();

        const sheet = page.getByRole('alertdialog', { name: ru('orchestration.confirm.title') });
        await expect(sheet).toContainText(ru('orchestration.confirm.gracefulNote'));
        await expect(sheet.getByRole('button', { name: ru('orchestration.confirm.now') })).toBeVisible();
        await expectAccessible(page, `Board, how to stop the team (${colorScheme})`);
        await sheet.getByRole('button', { name: ru('orchestration.confirm.graceful') }).click();
        await expect(sheet).toHaveCount(0);

        await expect(controls).toHaveAttribute('data-state', 'stopping');
        await expect(controls.getByTestId('orchestration-state')).toHaveText(
          ru('orchestration.state.stopping'),
        );
        await expect(controls.getByRole('button', { name: ru('orchestration.confirm.now') })).toBeEnabled();
        await expectAccessible(page, `Board, team stopping (${colorScheme})`);

        // The step was claimed before the stop, so it runs to its end; its finish ends the run, no step after it.
        await asRunner(api, runner, `/jobs/${claim.job.id}/finish`, {
          result: 'finished',
          summary: 'Done.',
          metrics: { next: 'children' },
        });
        const after = (await (await api.get(ORCHESTRATION)).json()) as OrchestrationDto;
        expect(after.state).toBe('idle');
        await page.reload();
        await expect(controls).toHaveAttribute('data-state', 'idle');
        await expect(controls.getByRole('button', { name: ru('orchestration.start') })).toBeEnabled();
      } finally {
        await api.dispose();
      }
    });
  });
}
