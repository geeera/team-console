import type { ClaimResponse, OrchestrationDto } from '@shared/contracts';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { asRunner, claimStatus, enrolRunner } from './support/runner';
import { apiClient, seed } from './support/stack';

/**
 * A console run that waits for the owner (#1035, ADR 0010 amendment) on the real local stack: the owner starts the
 * team, a runner claims the step and finishes it with `next: owner`, Needs you shows the run's row in the owner's
 * approved words, and «Продолжить» wakes the run with its next step — the row goes, the Worker reads `running`. The
 * board's controls word the same wait. Runs at 390 px (iphone) and 1440 px (desktop), light and dark.
 */

const SLUG = 'team-console';
const ORCHESTRATION = `/api/v1/projects/${SLUG}/orchestration`;

test.beforeEach(({ stack }) => {
  requireLocalStack(stack);
});

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`${colorScheme} theme`, () => {
    test.use({ colorScheme });

    test('a step that asks the owner shows its row on Needs you, and Continue takes the next step', async ({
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
        await asRunner(api, runner, `/jobs/${claim.job.id}/finish`, {
          result: 'finished',
          summary: 'One question for the owner.',
          metrics: { next: 'owner' },
        });
        const waiting = (await (await api.get(ORCHESTRATION)).json()) as OrchestrationDto;
        expect(waiting).toMatchObject({ state: 'waiting-owner', waitReason: 'owner', steps: 1 });

        // The board's controls say why the run waits, in the row's words.
        await page.goto(`/p/${SLUG}/board?tab=runs`);
        await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme);
        await expect(page.getByTestId('orchestration-state')).toHaveText(
          ru('orchestration.wait.owner', { step: '1' }),
        );

        await page.goto('/needs-you');
        const row = page.getByTestId('orchestration-wait');
        await expect(row).toHaveAttribute('data-project', SLUG);
        await expect(row).toHaveAttribute('data-reason', 'owner');
        await expect(row.getByTestId('orchestration-wait-body')).toHaveText(
          ru('orchestration.wait.owner', { step: '1' }),
        );
        const proceed = row.getByRole('button', { name: ru('orchestration.wait.continue') });
        await expect(proceed).toBeEnabled();
        await expectAccessible(page, `Needs you, a run waiting for the owner (${colorScheme})`);

        const continued = page.waitForResponse(
          (response) =>
            response.request().method() === 'POST' && response.url().endsWith(`${ORCHESTRATION}/continue`),
        );
        await proceed.click();
        expect((await continued).status()).toBe(200);
        await expect(page.getByTestId('orchestration-wait')).toHaveCount(0);

        const after = (await (await api.get(ORCHESTRATION)).json()) as OrchestrationDto;
        expect(after).toMatchObject({ state: 'running', steps: 2, waitReason: null });
        expect(after.liveStepId).not.toBeNull();
        await expectAccessible(page, `Needs you, the run continued (${colorScheme})`);
      } finally {
        await api.dispose();
      }
    });
  });
}
