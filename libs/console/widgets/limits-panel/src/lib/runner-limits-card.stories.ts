import { provideRouter } from '@angular/router';
import {
  apiKeyRunnerFixture,
  limitReadingFixture,
  subscriptionRunnerFixture,
} from '@console/entities/runner-limits';
import type { LimitsRunnerDto } from '@shared/contracts';
import { applicationConfig, componentWrapperDecorator, type Meta, type StoryObj } from '@storybook/angular';
import { RunnerLimitsCard } from './runner-limits-card';

// One runner's card on «Лимиты» (#1326, UX §3–§5): each window state and both sign-ins, from fixtures.

const NOW = new Date();
const inHours = (hours: number): string => new Date(NOW.getTime() + hours * 3_600_000).toISOString();
const NO_CAP = { cap: null, basis: 'none', window: null, until: null } as const;

interface Args {
  readonly runner: LimitsRunnerDto;
  readonly now: Date;
}

type Story = StoryObj<Args>;

const meta: Meta<Args> = {
  title: 'Widgets/Limits panel/Runner card',
  component: RunnerLimitsCard,
  decorators: [
    applicationConfig({ providers: [provideRouter([])] }),
    componentWrapperDecorator((story) => `<main style="max-width: var(--log-max)">${story}</main>`),
  ],
  args: { now: NOW, runner: subscriptionRunnerFixture(NOW) },
};

export default meta;

export const Known: Story = {};
export const KnownNight: Story = { globals: { skin: 'pult', theme: 'dark' } };
export const Warning: Story = {
  args: {
    runner: subscriptionRunnerFixture(NOW, {
      windows: [limitReadingFixture(NOW, { utilization: 0.86, status: 'allowed_warning' })],
      cap: { cap: 1, basis: 'utilization', window: 'five_hour', until: inHours(3) },
    }),
  },
};
export const AtLimit: Story = {
  args: {
    runner: subscriptionRunnerFixture(NOW, {
      running: 0,
      windows: [limitReadingFixture(NOW, { utilization: null, status: 'rejected', resetsAt: inHours(4) })],
      cap: { cap: 0, basis: 'status', window: 'five_hour', until: inHours(4) },
    }),
  },
};
export const Stale: Story = {
  args: {
    runner: subscriptionRunnerFixture(NOW, {
      presence: 'offline',
      windows: [limitReadingFixture(NOW, { observedAt: inHours(-30), resetsAt: inHours(-20) })],
      cap: NO_CAP,
    }),
  },
};
export const BelowVersion: Story = {
  args: {
    runner: subscriptionRunnerFixture(NOW, {
      reports: false,
      signIn: 'unknown',
      windows: [],
      trend: [],
      cap: NO_CAP,
    }),
  },
};
export const ApiKey: Story = { args: { runner: apiKeyRunnerFixture(NOW) } };
