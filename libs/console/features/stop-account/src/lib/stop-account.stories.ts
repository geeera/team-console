import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  inject,
  Injector,
  input,
  signal,
} from '@angular/core';
import { provideRouter } from '@angular/router';
import {
  AccountStopApi,
  AccountStopsStore,
  membershipFixture,
  resumePreviewFixture,
  stopDetailsFixture,
} from '@console/entities/account-stop';
import { ProjectsStore } from '@console/entities/project';
import { NetworkStatus } from '@console/shared/api';
import type { AccountMembershipDto, AccountStopDetailsDto } from '@shared/contracts';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { ResumeWork } from './resume-work';
import { StopEverything } from './stop-everything';

// The two confirmations of `/stop` (#1559) on the real kit dialog. No request leaves Storybook: Confirm is answered by
// `answer`, so every refusal can be read where it stands.

const now = new Date();
const PROJECTS = [
  { slug: 'storify', displayName: 'storify', tracker: 'github' },
  { slug: 'atlas', displayName: 'atlas', tracker: 'console' },
];

/** Opens one confirmation as soon as it is on the page, as a press does. */
@Component({
  selector: 'tc-stop-confirm-story',
  template: '',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class StopConfirmStory {
  private readonly injector = inject(Injector);
  readonly accounts = input.required<readonly AccountMembershipDto[]>();
  /** The stop to resume; without one the stop's own confirmation opens. */
  readonly resume = input<AccountStopDetailsDto | null>(null);

  constructor() {
    afterNextRender(() => {
      const [account] = this.accounts();
      const details = this.resume();
      this.injector.get(AccountStopsStore).memberships.set(this.accounts());
      if (details === null) {
        void this.injector.get(StopEverything).open();
      } else if (account !== undefined) {
        void this.injector.get(ResumeWork).open(account, details);
      }
    });
  }
}

interface Args {
  readonly accounts: readonly AccountMembershipDto[];
  readonly resume: AccountStopDetailsDto | null;
}
type Story = StoryObj<Args>;

const answering = (failure: 'no-answer' | 'switched-off', isOnline = true) =>
  applicationConfig({
    providers: [
      provideRouter([]),
      {
        provide: AccountStopApi,
        useValue: {
          accounts: () => Promise.resolve({ ok: false, failure }),
          read: () => Promise.resolve({ ok: false, failure }),
          stop: () => Promise.resolve({ ok: false, failure }),
          resume: () => Promise.resolve({ ok: false, failure }),
        },
      },
      { provide: NetworkStatus, useValue: { online: signal(isOnline) } },
      {
        provide: ProjectsStore,
        useValue: {
          active: () => PROJECTS,
          bySlug: (slug: string) => PROJECTS.find((project) => project.slug === slug),
        },
      },
    ],
  });

const meta: Meta<Args> = {
  title: 'Features/Stop everything',
  component: StopConfirmStory,
  parameters: { layout: 'fullscreen' },
  args: { accounts: [membershipFixture()], resume: null },
  decorators: [answering('no-answer')],
};
export default meta;

/** Confirm here gets no answer: the dialog says that nobody knows whether the work stopped. */
export const Stop: Story = {};
export const StopDark: Story = { globals: { theme: 'dark' } };
export const StopPhone: Story = { globals: { viewport: { value: 'iphone', isRotated: false } } };
export const StopSeveralAccounts: Story = {
  args: {
    accounts: [
      membershipFixture(),
      membershipFixture({ id: 'second', name: 'Личный' }),
      membershipFixture({ id: 'third', name: 'Чужой', role: 'member' }),
    ],
  },
};
/** Confirm here is refused: the console takes no new stop. */
export const StopSwitchedOff: Story = { decorators: [answering('switched-off')] };
export const Resume: Story = { args: { resume: stopDetailsFixture(now) } };
export const ResumePhone: Story = { ...Resume, ...StopPhone };
export const ResumeNothingHeld: Story = {
  args: {
    resume: stopDetailsFixture(now, {
      jobs: [],
      preview: resumePreviewFixture({
        queuedJobs: 0,
        runs: [],
        pmMessages: 0,
        pausedProjects: [],
        budgetStoppedProjects: [],
        switchedOffSchedules: [],
      }),
    }),
  },
};
