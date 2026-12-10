import { provideHttpClient } from '@angular/common/http';
import { Component, inject } from '@angular/core';
import { provideRouter } from '@angular/router';
import { AnalyticsApi, analyticsFixture, type AnalyticsResult } from '@console/entities/analytics';
import {
  accountLimitsFixture,
  apiKeyRunnerFixture,
  limitReadingFixture,
  RunnerLimitsApi,
  RunnerLimitsStore,
  subscriptionRunnerFixture,
  type LimitPolicySaveResult,
  type LimitsReadResult,
} from '@console/entities/runner-limits';
import { applicationConfig, componentWrapperDecorator, type Meta, type StoryObj } from '@storybook/angular';
import { LimitsPanel } from './limits-panel';

// «Лимиты» (#1326, UX spec §10) from fixed answers, so no request leaves Storybook: the page states at the Mac and
// phone widths, day and night. Language, theme, skin and motion stay on the toolbar.

const pult = { globals: { skin: 'pult', theme: 'light' } } satisfies Partial<Story>;
const pultNight = { globals: { skin: 'pult', theme: 'dark' } } satisfies Partial<Story>;
const phone = {
  globals: { skin: 'pult', viewport: { value: 'iphone', isRotated: false } },
} satisfies Partial<Story>;

const NOW = new Date();
const inHours = (hours: number): string => new Date(NOW.getTime() + hours * 3_600_000).toISOString();

interface Args {
  readonly read: LimitsReadResult;
}

type Story = StoryObj<Args>;

/** Starts the page's store, as `LimitsPage` does once it knows the account. */
@Component({
  selector: 'tc-limits-story',
  imports: [LimitsPanel],
  template: '<tc-limits-panel />',
})
class LimitsStory {
  constructor() {
    void inject(RunnerLimitsStore).start('acc-1');
  }
}

const never = new Promise<never>(() => undefined);

/** The panel with its store started on a fixed answer (or one that never comes, for the skeleton). */
function panelWith(read: LimitsReadResult | 'pending'): Partial<Story> {
  return {
    decorators: [
      applicationConfig({
        providers: [
          provideHttpClient(),
          provideRouter([]),
          RunnerLimitsStore,
          {
            provide: RunnerLimitsApi,
            useValue: {
              get: () => (read === 'pending' ? never : Promise.resolve(read)),
              savePolicy: (): Promise<LimitPolicySaveResult> =>
                Promise.resolve({ ok: false, failure: 'stale' }),
            },
          },
          {
            provide: AnalyticsApi,
            useValue: {
              get: (): Promise<AnalyticsResult> => Promise.resolve({ ok: true, value: analyticsFixture() }),
            },
          },
        ],
      }),
      componentWrapperDecorator(
        (story) => `<main style="padding: var(--space-5); max-width: var(--cards-max)">${story}</main>`,
      ),
    ],
    render: () => ({ moduleMetadata: { imports: [LimitsStory] }, template: '<tc-limits-story />' }),
  };
}

const ready = accountLimitsFixture(NOW, {
  runners: [
    subscriptionRunnerFixture(NOW),
    subscriptionRunnerFixture(NOW, {
      runnerId: 'runner-mac-studio',
      name: 'mac-studio',
      running: 0,
      windows: [limitReadingFixture(NOW, { utilization: null, status: 'rejected', resetsAt: inHours(4) })],
      trend: subscriptionRunnerFixture(NOW).trend.map((day, index) => ({
        ...day,
        fiveHour: null,
        sevenDay: null,
        worst: index % 3 === 0 ? 'allowed_warning' : index === 6 ? 'rejected' : 'allowed',
      })),
      cap: { cap: 0, basis: 'status', window: 'five_hour', until: inHours(4) },
    }),
    apiKeyRunnerFixture(NOW),
  ],
});

const meta: Meta<Args> = {
  title: 'Widgets/Limits panel',
  component: LimitsPanel,
  parameters: { layout: 'fullscreen' },
};

export default meta;

/** Windows with percentages, a status-only runner at its limit, an API-key runner's spend. */
export const Ready: Story = { ...pult, ...panelWith({ ok: true, value: ready }) };
export const ReadyNight: Story = { ...pultNight, ...panelWith({ ok: true, value: ready }) };
export const ReadyPhone: Story = { ...phone, ...panelWith({ ok: true, value: ready }) };
/** No runner yet: the rule can still be set in advance. */
export const NoRunners: Story = {
  ...pult,
  ...panelWith({ ok: true, value: accountLimitsFixture(NOW, { runners: [] }) }),
};
/** A runner below the reporting release. */
export const BelowVersion: Story = {
  ...pult,
  ...panelWith({
    ok: true,
    value: accountLimitsFixture(NOW, {
      runners: [
        subscriptionRunnerFixture(NOW, { reports: false, windows: [], trend: [], signIn: 'unknown' }),
      ],
    }),
  }),
};
export const Loading: Story = { ...pult, ...panelWith('pending') };
export const Forbidden: Story = {
  ...pult,
  ...panelWith({ ok: false, failure: 'forbidden', retryAfterSeconds: null }),
};
export const Failed: Story = {
  ...pult,
  ...panelWith({ ok: false, failure: 'error', retryAfterSeconds: null }),
};
