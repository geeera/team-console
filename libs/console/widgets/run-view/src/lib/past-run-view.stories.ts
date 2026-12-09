import { provideRouter } from '@angular/router';
import {
  OrchestrationApi,
  ORCHESTRATION_FIXTURE_IDS,
  pastRunFixture,
  type OrchestrationResult,
} from '@console/entities/orchestration';
import type { OrchestrationPastRunDto } from '@shared/contracts';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { PastRunView } from './past-run-view';

// An older run as `?run=` opens it (#1242), over a fake API: no request leaves Storybook.

type Answer = OrchestrationResult<OrchestrationPastRunDto>;

const withRead = (read: Answer | 'pending') =>
  applicationConfig({
    providers: [
      provideRouter([]),
      {
        provide: OrchestrationApi,
        useValue: { getPastRun: async () => (read === 'pending' ? new Promise(() => undefined) : read) },
      },
    ],
  });

type Story = StoryObj<PastRunView>;

const meta: Meta<PastRunView> = {
  title: 'Widgets/Run view/Past run',
  component: PastRunView,
  parameters: { layout: 'fullscreen' },
  args: { slug: 'team-console', runId: ORCHESTRATION_FIXTURE_IDS.olderRun, repo: 'geeera/team-console' },
};
export default meta;

/** An earlier run: its tasks by outcome, its ending no longer recorded. */
export const Earlier: Story = { decorators: [withRead({ ok: true, value: pastRunFixture() })] };

/** The project's last run, opened by `?run=`: how it ended, in the last run's card. */
export const Latest: Story = {
  decorators: [
    withRead({
      ok: true,
      value: pastRunFixture({
        isLatest: true,
        ending: { reason: 'done', endedAt: '2026-11-28T11:40:00.000Z' },
      }),
    }),
  ],
};

export const NotFound: Story = {
  decorators: [withRead({ ok: false, failure: { kind: 'not-found', slug: 'run-not-found' } })],
};
export const LoadFailed: Story = {
  decorators: [withRead({ ok: false, failure: { kind: 'offline', slug: null } })],
};
export const Loading: Story = { decorators: [withRead('pending')] };
