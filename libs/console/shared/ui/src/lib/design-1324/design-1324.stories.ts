import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { phoneViewport, pultDay, pultNight, reducedMotion } from '../../../.storybook/stories';
import type { GoalDto, OverviewGoalDto } from './goal.contract';
import {
  clearGoal,
  consoleTrackerGoal,
  fullGoal,
  longGoal,
  noSprintGoal,
  partialGoal,
  unreadGoal,
} from './goal.mock';
import {
  GoalOverviewProto,
  GoalScreenProto,
  GoalShellProto,
  type GoalBanner,
  type GoalDevice,
  type GoalScreenState,
  type GoalTracker,
} from './goal-proto';

// #1324 «До цели»: the UI design for the owner's approval (draft PR, not for merge). Every story is the whole space
// section on «Пульт» (day or night), Mac or iPhone; language and motion stay on the toolbar.

interface Args {
  readonly device: GoalDevice;
  readonly data: GoalDto | null;
  readonly state: GoalScreenState;
  readonly banner: GoalBanner;
  readonly tracker: GoalTracker;
  readonly refreshing: boolean;
}

type Story = StoryObj<Args>;

const meta: Meta<Args> = {
  title: 'Design/1324 Goal',
  decorators: [moduleMetadata({ imports: [GoalShellProto, GoalScreenProto, GoalOverviewProto] })],
  parameters: { layout: 'fullscreen' },
  args: { device: 'mac', data: fullGoal, state: 'ready', banner: null, tracker: 'github', refreshing: false },
  render: (args) => ({
    props: args,
    template: `
      <tc-goal-shell [device]="device">
        <tc-goal-proto [data]="data" [state]="state" [banner]="banner" [tracker]="tracker" [refreshing]="refreshing" />
      </tc-goal-shell>`,
  }),
};
export default meta;

const mac = { ...pultDay };
const macDark = { ...pultNight };
const phone = { globals: { ...pultDay.globals, ...phoneViewport.globals } };
const phoneDark = { globals: { ...pultNight.globals, ...phoneViewport.globals } };

// Mac, day
export const MacFull: Story = { ...mac };
export const MacNoSprint: Story = { ...mac, args: { data: noSprintGoal } };
export const MacPartlyRead: Story = { ...mac, args: { data: partialGoal } };
export const MacUnreadSources: Story = { ...mac, args: { data: unreadGoal } };
export const MacNothingInTheWay: Story = { ...mac, args: { data: clearGoal } };
export const MacLongLists: Story = { ...mac, args: { data: longGoal } };
export const MacConsoleTracker: Story = { ...mac, args: { data: consoleTrackerGoal, tracker: 'console' } };
export const MacRefreshing: Story = { ...mac, args: { refreshing: true } };
export const MacLoading: Story = { ...mac, args: { data: null, state: 'loading' } };
export const MacError: Story = { ...mac, args: { data: null, state: 'error' } };
export const MacRateLimited: Story = { ...mac, args: { data: null, state: 'rate-limited' } };
export const MacRateLimitedWithData: Story = { ...mac, args: { banner: 'rate-limited' } };
export const MacStale: Story = { ...mac, args: { banner: 'stale' } };
export const MacOffline: Story = { ...mac, args: { data: null, state: 'offline' } };
export const MacOfflineWithData: Story = { ...mac, args: { banner: 'offline' } };
export const MacForbidden: Story = { ...mac, args: { data: null, state: 'forbidden' } };
export const MacReducedMotion: Story = { ...mac, globals: { ...mac.globals, ...reducedMotion.globals } };

// Mac, night
export const MacFullNight: Story = { ...macDark };
export const MacPartlyReadNight: Story = { ...macDark, args: { data: partialGoal } };
export const MacNothingInTheWayNight: Story = { ...macDark, args: { data: clearGoal } };
export const MacLoadingNight: Story = { ...macDark, args: { data: null, state: 'loading' } };
export const MacRateLimitedNight: Story = { ...macDark, args: { data: null, state: 'rate-limited' } };

// iPhone
export const PhoneFull: Story = { ...phone, args: { device: 'phone' } };
export const PhoneFullNight: Story = { ...phoneDark, args: { device: 'phone' } };
export const PhoneNoSprint: Story = { ...phone, args: { device: 'phone', data: noSprintGoal } };
export const PhonePartlyRead: Story = { ...phone, args: { device: 'phone', data: partialGoal } };
export const PhoneUnreadSourcesNight: Story = { ...phoneDark, args: { device: 'phone', data: unreadGoal } };
export const PhoneNothingInTheWay: Story = { ...phone, args: { device: 'phone', data: clearGoal } };
export const PhoneLongLists: Story = { ...phone, args: { device: 'phone', data: longGoal } };
export const PhoneLoading: Story = { ...phone, args: { device: 'phone', data: null, state: 'loading' } };
export const PhoneError: Story = { ...phone, args: { device: 'phone', data: null, state: 'error' } };
export const PhoneRateLimited: Story = { ...phone, args: { device: 'phone', data: null, state: 'rate-limited' } };
export const PhoneStaleNight: Story = { ...phoneDark, args: { device: 'phone', banner: 'stale' } };

// The overview card's goal line, its five variants (UX spec §2.2).
const OVERVIEW_VARIANTS: readonly { readonly name: string; readonly goal: OverviewGoalDto }[] = [
  { name: 'shop', goal: { inTheWay: 3, complete: true } },
  { name: 'blog', goal: { inTheWay: 0, complete: true } },
  { name: 'crm', goal: { inTheWay: 3, complete: false } },
  { name: 'docs', goal: { inTheWay: 0, complete: false } },
  { name: 'landing', goal: null },
];

const overview: Partial<Story> = {
  render: () => ({
    props: { variants: OVERVIEW_VARIANTS },
    template: `<main style="padding: var(--space-6); background: var(--bg); min-block-size: 100dvh; box-sizing: border-box">
      <tc-goal-overview-proto [variants]="variants" /></main>`,
  }),
};

export const OverviewCard: Story = { ...overview, ...mac };
export const OverviewCardNight: Story = { ...overview, ...macDark };
export const PhoneOverviewCard: Story = { ...overview, ...phone };
