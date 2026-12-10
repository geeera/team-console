import { provideRouter } from '@angular/router';
import { JobsApi, queuedJobFixture, type JobResult } from '@console/entities/job';
import type { JobDto, JobKind } from '@shared/contracts';
import { applicationConfig, moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { StalledJob } from './stalled-job';

type Answer = JobResult<JobDto>;

interface Args {
  readonly kind: JobKind;
  readonly nudges: number;
}

/** The row over a fake `JobsApi`: no request leaves Storybook. */
function withEnqueue(answer: Answer | 'pending') {
  return applicationConfig({
    providers: [
      provideRouter([]),
      {
        provide: JobsApi,
        useValue: {
          enqueue: async () => (answer === 'pending' ? new Promise<Answer>(() => undefined) : answer),
        },
      },
    ],
  });
}

const meta: Meta<Args> = {
  title: 'Features/Stalled job (Needs you)',
  decorators: [
    moduleMetadata({ imports: [StalledJob] }),
    withEnqueue({ ok: true, value: queuedJobFixture({ kind: 'slot-dev' }) }),
  ],
  render: (args) => ({
    props: {
      job: {
        project: { slug: 'team-console', name: 'Team Console' },
        since: new Date(Date.now() - 42 * 60_000).toISOString(),
        ...args,
      },
    },
    template: `
      <div style="max-width: calc(var(--card-min-w) * 2)">
        <tc-stalled-job [job]="job" />
      </div>
    `,
  }),
  args: { kind: 'slot-dev', nudges: 2 },
  argTypes: {
    kind: { control: 'select', options: ['slot-pm', 'slot-dev', 'slot-qa', 'burn', 'kickoff'] },
  },
};

export default meta;
type Story = StoryObj<Args>;

/** A dev slot the runner reminded twice: «Запустить снова» and the way to the team jobs. */
export const SlotDev: Story = {};

/** A project's kickoff: Run now never starts a project, so the link alone. */
export const Kickoff: Story = { args: { kind: 'kickoff', nudges: 1 } };

/** «Запустить снова» pressed and not answered yet: the spinner, a second press does nothing. */
export const Pending: Story = {
  decorators: [withEnqueue('pending')],
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /Запустить снова|Run again/ }));
  },
};

/** No network: the reason under the button, the row stays, focus stays on the button. */
export const Offline: Story = {
  decorators: [withEnqueue({ ok: false, failure: { kind: 'offline', slug: null } })],
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /Запустить снова|Run again/ }));
  },
};
