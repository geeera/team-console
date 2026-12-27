import { provideRouter } from '@angular/router';
import type { JobHeldDto } from '@shared/contracts';
import { applicationConfig, moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { JobHeldLine } from './job-held-line';

interface Args {
  readonly held: JobHeldDto;
  readonly isOwner: boolean;
  readonly runnerName: string;
  readonly nowMs: number;
}

const NOW = new Date(2026, 11, 10, 12, 0).getTime();
const RUNNER = '01KC0000000000000000000RA1';

const meta: Meta<Args> = {
  title: 'Entities/Job held line',
  decorators: [
    applicationConfig({ providers: [provideRouter([])] }),
    moduleMetadata({ imports: [JobHeldLine] }),
  ],
  render: (args) => ({
    props: { ...args, limitsLink: ['/limits'] },
    template: `<tc-job-held-line [held]="held" [isOwner]="isOwner" [runnerName]="runnerName" [nowMs]="nowMs" [limitsLink]="limitsLink" />`,
  }),
  args: {
    held: {
      reason: 'limit-reset',
      until: new Date(2026, 11, 10, 18, 0).toISOString(),
      cap: 0,
      runnerId: null,
    },
    isOwner: true,
    runnerName: 'mac-mini',
    nowMs: NOW,
  },
};

export default meta;
type Story = StoryObj<Args>;

/** #1326 §6.1: every eligible runner is at cap 0 until the reset; the owner gets «Подробнее». */
export const LimitReset: Story = {};
/** The same hold as a member reads it: the time, no link. */
export const LimitResetMember: Story = { args: { isOwner: false } };
export const LimitResetTomorrow: Story = {
  args: {
    held: {
      reason: 'limit-reset',
      until: new Date(2026, 11, 11, 9, 0).toISOString(),
      cap: 0,
      runnerId: null,
    },
  },
};
export const PolicyCap: Story = {
  args: { held: { reason: 'policy-cap', until: null, cap: 2, runnerId: RUNNER } },
};
export const RunnerCap: Story = {
  args: { held: { reason: 'runner-cap', until: null, cap: 1, runnerId: RUNNER } },
};
/** A member never sees the runner or the number (the server sends neither). */
export const RunnerCapMember: Story = {
  args: { isOwner: false, held: { reason: 'runner-cap', until: null, cap: null, runnerId: null } },
};
export const TeamCap: Story = {
  args: { held: { reason: 'team-cap', until: null, cap: 2, runnerId: null } },
};
export const PlanCap: Story = {
  args: { held: { reason: 'plan-cap', until: null, cap: 4, runnerId: null } },
};
/** #1559: all the account's work is stopped; the same line for every member, and no way to the limits. */
export const AccountStopped: Story = {
  args: { held: { reason: 'account-stopped', until: null, cap: null, runnerId: null } },
};
