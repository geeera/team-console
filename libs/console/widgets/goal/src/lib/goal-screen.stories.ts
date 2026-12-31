import { provideRouter } from '@angular/router';
import {
  clearGoal,
  consoleTrackerGoal,
  fullGoal,
  GOAL_FIXTURE_REPO,
  longGoal,
  noSprintGoal,
  partialGoal,
  unreadGoal,
  type GoalReadFailure,
  type GoalStatus,
} from '@console/entities/goal';
import type { GoalDto } from '@shared/contracts';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { GoalScreen, type GoalScreenProject } from './goal-screen';

// «До цели» (#1324, UX spec §5): every block state of §5.3 and the whole-screen states of §5.2, from fixed answers,
// so no request leaves Storybook. Language, theme and motion stay on the toolbar; these replace the `design-1324`
// prototype of the design PR (#1386).

// The kit Storybook's toolbar globals (`.storybook/stories.ts`); repeated here rather than imported across projects.
const darkTheme = { globals: { theme: 'dark' } } satisfies Partial<Story>;
const phone = { globals: { viewport: { value: 'iphone', isRotated: false } } } satisfies Partial<Story>;

interface Args {
  readonly goal: GoalDto | null;
  readonly status: GoalStatus;
  readonly failure: GoalReadFailure | null;
  readonly retryAt: number | null;
  readonly isOnline: boolean;
  readonly refreshing: boolean;
  readonly project: GoalScreenProject;
}

type Story = StoryObj<Args>;

const GITHUB: GoalScreenProject = { slug: 'shop', repo: GOAL_FIXTURE_REPO, keyPrefix: null };
const failed = (
  failure: GoalReadFailure['failure'],
  retryAfterSeconds: number | null = null,
): GoalReadFailure => ({
  failure,
  retryAfterSeconds,
  settingsUrl: null,
});
const inMinutes = (n: number): number => Date.now() + n * 60_000;

const meta: Meta<Args> = {
  title: 'Widgets/Goal',
  component: GoalScreen,
  decorators: [applicationConfig({ providers: [provideRouter([])] })],
  parameters: { layout: 'padded' },
  args: {
    goal: fullGoal,
    status: 'ready',
    failure: null,
    retryAt: null,
    isOnline: true,
    refreshing: false,
    project: GITHUB,
  },
  render: (args) => ({
    props: args,
    template: `
      <tc-goal-screen
        [project]="project"
        [goal]="goal"
        [status]="status"
        [failure]="failure"
        [retryAt]="retryAt"
        [isOnline]="isOnline"
        [refreshing]="refreshing"
      />`,
  }),
};
export default meta;

// Ready, every block with data.
export const MacFull: Story = {};
export const MacFullDark: Story = { ...darkTheme };
export const PhoneFull: Story = { ...phone };
export const Refreshing: Story = { args: { refreshing: true } };

// Block states (§5.3).
export const NoSprint: Story = { args: { goal: noSprintGoal } };
export const PhoneNoSprint: Story = { ...phone, args: { goal: noSprintGoal } };
export const SprintEmpty: Story = {
  args: {
    goal: {
      ...fullGoal,
      sprint: { ...(fullGoal.sprint as NonNullable<GoalDto['sprint']>), planned: 0, shipped: 0 },
    },
  },
};
export const PartlyRead: Story = { args: { goal: partialGoal } };
export const PhonePartlyRead: Story = { ...phone, args: { goal: partialGoal } };
export const Unread: Story = { args: { goal: unreadGoal } };
export const NothingInTheWayFreeze: Story = { ...darkTheme, args: { goal: clearGoal } };
export const LongLists: Story = { args: { goal: longGoal } };
export const ConsoleTracker: Story = {
  args: { goal: consoleTrackerGoal, project: { ...GITHUB, keyPrefix: 'TC' } },
};
export const Empty: Story = {
  args: {
    goal: {
      ...clearGoal,
      sprint: null,
      epics: { items: [], complete: true },
      now: { run: null, jobs: [], complete: true },
      next: { items: [], mode: 'normal', complete: true },
    },
  },
};

// Whole-screen states (§5.2).
export const Loading: Story = { args: { goal: null, status: 'loading' } };
export const PhoneLoading: Story = { ...phone, args: { goal: null, status: 'loading' } };
export const LoadError: Story = { args: { goal: null, status: 'error', failure: failed('error') } };
export const RateLimited: Story = {
  args: { goal: null, status: 'error', failure: failed('rate-limited', 180), retryAt: inMinutes(3) },
};
export const RateLimitedManual: Story = {
  args: { goal: null, status: 'error', failure: failed('rate-limited') },
};
export const RateLimitedWithData: Story = {
  args: { failure: failed('rate-limited', 180), retryAt: inMinutes(3) },
};
export const Stale: Story = { args: { failure: failed('error') } };
export const OfflineWithData: Story = { ...phone, args: { isOnline: false, failure: failed('offline') } };
export const OfflineWithoutData: Story = {
  ...phone,
  args: { goal: null, status: 'error', failure: failed('offline'), isOnline: false },
};
export const Forbidden: Story = {
  args: { goal: null, status: 'error', failure: failed('forbidden') },
};
export const NotInstalled: Story = {
  args: { goal: null, status: 'error', failure: failed('not-installed') },
};
