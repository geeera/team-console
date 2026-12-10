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

// «До цели» (#1324, UX spec §5) on Пульт: every block state of §5.3 and the whole-screen states of §5.2, from fixed
// answers, so no request leaves Storybook. Language, theme, skin and motion stay on the toolbar; these replace the
// `design-1324` prototype of the design PR (#1386).

// The kit Storybook's toolbar globals (`.storybook/stories.ts`); repeated here rather than imported across projects.
const pult = { globals: { skin: 'pult', theme: 'light' } } satisfies Partial<Story>;
const pultNight = { globals: { skin: 'pult', theme: 'dark' } } satisfies Partial<Story>;
const phone = {
  globals: { skin: 'pult', viewport: { value: 'iphone', isRotated: false } },
} satisfies Partial<Story>;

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
export const MacFull: Story = { ...pult };
export const MacFullNight: Story = { ...pultNight };
export const PhoneFull: Story = { ...phone };
export const Refreshing: Story = { ...pult, args: { refreshing: true } };

// Block states (§5.3).
export const NoSprint: Story = { ...pult, args: { goal: noSprintGoal } };
export const PhoneNoSprint: Story = { ...phone, args: { goal: noSprintGoal } };
export const SprintEmpty: Story = {
  ...pult,
  args: {
    goal: {
      ...fullGoal,
      sprint: { ...(fullGoal.sprint as NonNullable<GoalDto['sprint']>), planned: 0, shipped: 0 },
    },
  },
};
export const PartlyRead: Story = { ...pult, args: { goal: partialGoal } };
export const PhonePartlyRead: Story = { ...phone, args: { goal: partialGoal } };
export const Unread: Story = { ...pult, args: { goal: unreadGoal } };
export const NothingInTheWayFreeze: Story = { ...pultNight, args: { goal: clearGoal } };
export const LongLists: Story = { ...pult, args: { goal: longGoal } };
export const ConsoleTracker: Story = {
  ...pult,
  args: { goal: consoleTrackerGoal, project: { ...GITHUB, keyPrefix: 'TC' } },
};
export const Empty: Story = {
  ...pult,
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
export const Loading: Story = { ...pult, args: { goal: null, status: 'loading' } };
export const PhoneLoading: Story = { ...phone, args: { goal: null, status: 'loading' } };
export const LoadError: Story = { ...pult, args: { goal: null, status: 'error', failure: failed('error') } };
export const RateLimited: Story = {
  ...pult,
  args: { goal: null, status: 'error', failure: failed('rate-limited', 180), retryAt: inMinutes(3) },
};
export const RateLimitedManual: Story = {
  ...pult,
  args: { goal: null, status: 'error', failure: failed('rate-limited') },
};
export const RateLimitedWithData: Story = {
  ...pult,
  args: { failure: failed('rate-limited', 180), retryAt: inMinutes(3) },
};
export const Stale: Story = { ...pult, args: { failure: failed('error') } };
export const OfflineWithData: Story = { ...phone, args: { isOnline: false, failure: failed('offline') } };
export const OfflineWithoutData: Story = {
  ...phone,
  args: { goal: null, status: 'error', failure: failed('offline'), isOnline: false },
};
export const Forbidden: Story = {
  ...pult,
  args: { goal: null, status: 'error', failure: failed('forbidden') },
};
export const NotInstalled: Story = {
  ...pult,
  args: { goal: null, status: 'error', failure: failed('not-installed') },
};
