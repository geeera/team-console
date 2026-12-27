import { provideRouter } from '@angular/router';
import { chatStatusFixture, type ChatFailure } from '@console/entities/chat';
import type { ChatStatusDto } from '@shared/contracts';
import { applicationConfig, moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import type { ChatTurnClock } from './chat-turn';
import { ChatWakeLine } from './chat-wake-line';

interface Args {
  readonly status: ChatStatusDto | null;
  readonly wakeFailure: ChatFailure | null;
  readonly isWaking: boolean;
  readonly clock: ChatTurnClock | null;
}

const queued = (overrides: Partial<ChatStatusDto> = {}): ChatStatusDto =>
  chatStatusFixture({ wake: 'queued', pending: 1, ...overrides });

const meta: Meta<Args> = {
  title: 'Widgets/Chat wake line',
  decorators: [
    moduleMetadata({ imports: [ChatWakeLine] }),
    applicationConfig({ providers: [provideRouter([])] }),
  ],
  render: (args) => ({
    props: args,
    template: `
      <div style="max-width: var(--log-max)">
        <tc-chat-wake
          [status]="status"
          [wakeFailure]="wakeFailure"
          [isWaking]="isWaking"
          [clock]="clock"
          name="Storify"
          slug="storify"
          repo="acme/storify"
          [canManage]="true"
        />
      </div>
    `,
  }),
  args: { status: queued(), wakeFailure: null, isWaking: false, clock: null },
};

export default meta;
type Story = StoryObj<Args>;

/** A runner is ready; the job waits its turn (S1), and the line says what happens next (#1644). */
export const Queued: Story = {};
/**
 * The PM is working (S2, #1644): the same line with other words, the only dot that breathes, and the seconds counting
 * from when this page saw the turn start. Under reduced motion the dot stands still and the seconds still count.
 */
export const Working: Story = {
  args: {
    status: chatStatusFixture({ wake: 'running', pending: 1 }),
    clock: { jobId: null, runningSince: Date.now() - 14_000, sawStart: true, seenAt: Date.now() },
  },
};
/** A turn already running when the page opened (a reload): the count is a lower bound and says so. */
export const WorkingSinceReload: Story = {
  args: {
    status: chatStatusFixture({ wake: 'running', pending: 1 }),
    clock: { jobId: null, runningSince: Date.now() - 74_000, sawStart: false, seenAt: Date.now() },
  },
};
/** The runner is offline (S3). */
export const RunnerOffline: Story = { args: { status: queued({ runnerAvailability: 'offline' }) } };
/** The runner is paused on a limit (S5). */
export const RunnerPaused: Story = { args: { status: queued({ runnerAvailability: 'paused' }) } };
/** #1559: the account's work is stopped; the message is kept until the resume. */
export const AccountStopped: Story = { args: { status: queued({ accountStopped: true }) } };
/** No runner serves the project (S4), with the link to Settings › Runners. */
export const NoRunner: Story = { args: { status: queued({ runnerAvailability: 'none' }) } };
/** The owner paused the team (S7, the approved paused line). */
export const TeamPaused: Story = {
  args: { status: queued({ runnerAvailability: 'team-paused', pausedBy: 'owner' }) },
};
/** The month's budget is used up (S8). */
export const BudgetStop: Story = {
  args: { status: queued({ runnerAvailability: 'team-paused', pausedBy: 'system:budget' }) },
};
/** The PM did not answer; Retry wakes it once more (S6). */
export const NoAnswer: Story = { args: { status: chatStatusFixture({ wake: 'failed', pending: 1 }) } };
/** The PM's calls got a sign-in page instead of the console (#1616). */
export const ConsoleBlocked: Story = {
  args: { status: chatStatusFixture({ wake: 'failed', failure: 'console-blocked', pending: 1 }) },
};
/** The runner refused a changed repository (#1612): what to check, the exact command, no Retry. */
export const RepositoryRefused: Story = {
  args: { status: chatStatusFixture({ wake: 'failed', failure: 'repository-changed', pending: 1 }) },
};
/** The runner's computer may not read the repository, such as a private one (#1612). */
export const RepositoryNoAccess: Story = {
  args: { status: chatStatusFixture({ wake: 'failed', failure: 'repository-no-access', pending: 1 }) },
};
/** The team stopped itself after three failures (#1612): what failed last, and Resume for the owner. */
export const FailureStreak: Story = {
  args: {
    status: queued({
      runnerAvailability: 'team-paused',
      pausedBy: 'system:failure-streak',
      pauseCause: { kind: 'chat', failure: 'credential-missing' },
    }),
  },
};
/** The team configuration has the PM switched off. */
export const RoleDisabled: Story = {
  args: { status: chatStatusFixture({ wake: 'role-disabled', pending: 1 }) },
};
/** The wake itself was refused by a rate limit: the existing line, never retried by itself (S10). */
export const WakeRateLimited: Story = {
  args: {
    status: chatStatusFixture({ wake: 'stale', pending: 1 }),
    wakeFailure: { kind: 'rate-limited', slug: 'rate-limited', field: null, retryAfterSeconds: 60 },
  },
};
