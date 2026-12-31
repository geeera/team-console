import { provideRouter } from '@angular/router';
import {
  OrchestrationApi,
  runningOrchestrationFixture,
  type OrchestrationResult,
} from '@console/entities/orchestration';
import type { OrchestrationDto, OrchestrationWaitReason } from '@shared/contracts';
import { applicationConfig, moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { OrchestrationWait } from './orchestration-wait';

type Answer = OrchestrationResult<OrchestrationDto>;

interface Args {
  readonly reason: OrchestrationWaitReason;
  readonly steps: number;
  readonly stall?: { readonly nudges: number };
}

/** The row over a fake `OrchestrationApi`: no request leaves Storybook. */
function withContinue(answer: Answer | 'pending') {
  return applicationConfig({
    providers: [
      provideRouter([]),
      {
        provide: OrchestrationApi,
        useValue: {
          continue: async () => (answer === 'pending' ? new Promise<Answer>(() => undefined) : answer),
        },
      },
    ],
  });
}

const meta: Meta<Args> = {
  title: 'Features/Orchestration wait (Needs you)',
  decorators: [
    moduleMetadata({ imports: [OrchestrationWait] }),
    withContinue({ ok: true, value: runningOrchestrationFixture({ steps: 4 }) }),
  ],
  render: (args) => ({
    props: { wait: { project: { slug: 'team-console', name: 'Team Console' }, ...args } },
    template: `
      <div style="max-width: calc(var(--card-min-w) * 2)">
        <tc-orchestration-wait [wait]="wait" />
      </div>
    `,
  }),
  args: { reason: 'owner', steps: 3 },
  argTypes: {
    reason: {
      control: 'select',
      options: ['owner', 'next-missing', 'step-lost', 'step-cancelled', 'item-not-workable'],
    },
  },
};

export default meta;
type Story = StoryObj<Args>;

/** The step asked the owner (`next: owner`). */
export const Owner: Story = {};

/** The step ended without a plan (an older runner, or a step that wrote no `next:` line). */
export const NextMissing: Story = { args: { reason: 'next-missing' } };

/** The runner reminded the step twice and still got no plan (#1320 S3): the stall sentence and «Открыть прогон». */
export const NextMissingStalled: Story = { args: { reason: 'next-missing', stall: { nudges: 2 } } };

/** Two lost steps in a row: the run waits rather than retry again. */
export const StepLost: Story = { args: { reason: 'step-lost', steps: 6 } };

/** The owner cancelled the step themselves. */
export const StepCancelled: Story = { args: { reason: 'step-cancelled' } };

/** The step found an item it cannot work on (`next: blocked`, #1126). */
export const ItemNotWorkable: Story = { args: { reason: 'item-not-workable' } };

/** #1734: the connected runner's release runs no team steps yet. */
export const KindNotRun: Story = { args: { reason: 'kind-not-run', steps: 1 } };

/** Continue pressed and not answered yet: the spinner, a second press does nothing. */
export const Pending: Story = {
  decorators: [withContinue('pending')],
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /Продолжить|Continue/ }));
  },
};

/** No network: the reason under the button, the row stays. */
export const Offline: Story = {
  decorators: [withContinue({ ok: false, failure: { kind: 'offline', slug: null } })],
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /Продолжить|Continue/ }));
  },
};
