import { provideHttpClient } from '@angular/common/http';
import { Component, inject } from '@angular/core';
import {
  accountLimitsFixture,
  RunnerLimitsApi,
  RunnerLimitsStore,
  subscriptionRunnerFixture,
  type LimitPolicySaveResult,
  type LimitsReadResult,
} from '@console/entities/runner-limits';
import { applicationConfig, componentWrapperDecorator, type Meta, type StoryObj } from '@storybook/angular';
import { LimitPolicyEditor } from './limit-policy-editor';

// «Правило параллельности» (#1326, UX §7) on a fixed read; a save answers «stale», so the dialog's retry shows.

const NOW = new Date();
const READ: LimitsReadResult = {
  ok: true,
  value: accountLimitsFixture(NOW, { runners: [subscriptionRunnerFixture(NOW)] }),
};

/** Starts the store as the page does, so the editor has a stored rule. */
@Component({
  selector: 'tc-limit-policy-story',
  imports: [LimitPolicyEditor],
  template: '<tc-limit-policy-editor [runners]="runners" />',
})
class LimitPolicyStory {
  protected readonly runners = [subscriptionRunnerFixture(NOW)];

  constructor() {
    void inject(RunnerLimitsStore).start('acc-1');
  }
}

const meta: Meta = {
  title: 'Features/Limit policy editor',
  decorators: [
    applicationConfig({
      providers: [
        provideHttpClient(),
        RunnerLimitsStore,
        {
          provide: RunnerLimitsApi,
          useValue: {
            get: (): Promise<LimitsReadResult> => Promise.resolve(READ),
            savePolicy: (): Promise<LimitPolicySaveResult> =>
              Promise.resolve({ ok: false, failure: 'stale' }),
          },
        },
      ],
    }),
    componentWrapperDecorator((story) => `<main style="max-width: var(--log-max)">${story}</main>`),
  ],
  render: () => ({ moduleMetadata: { imports: [LimitPolicyStory] }, template: '<tc-limit-policy-story />' }),
};

export default meta;

export const Default: StoryObj = {};
export const Night: StoryObj = { globals: { skin: 'pult', theme: 'dark' } };
export const Phone: StoryObj = { globals: { viewport: { value: 'iphone', isRotated: false } } };
