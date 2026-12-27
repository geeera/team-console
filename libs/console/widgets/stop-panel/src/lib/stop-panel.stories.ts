import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import {
  AccountStopApi,
  membershipFixture,
  minutesFrom,
  stopDetailsFixture,
  stopJobFixture,
  stopStatusFixture,
  type AccountStopResult,
} from '@console/entities/account-stop';
import { ProjectsStore } from '@console/entities/project';
import { ResumeWork, StopEverything } from '@console/features/stop-account';
import { NetworkStatus } from '@console/shared/api';
import type { AccountMembershipDto, AccountStopDetailsDto, AccountStopStatusDto } from '@shared/contracts';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { StopPanel } from './stop-panel';

// `/stop` (#1559): one account's stop in every state, from fixed answers, so no request leaves Storybook and the
// buttons open nothing. Language, theme and skin stay on the toolbar.

interface Args {
  readonly account: AccountMembershipDto;
  readonly named: boolean;
}
type Story = StoryObj<Args>;

const now = new Date();
const stopped = membershipFixture({ stoppedAt: stopDetailsFixture(now).stoppedAt });

const answering = (read: () => Promise<AccountStopResult<AccountStopStatusDto>>, isOnline = true) =>
  applicationConfig({
    providers: [
      provideRouter([]),
      { provide: AccountStopApi, useValue: { read } },
      { provide: NetworkStatus, useValue: { online: signal(isOnline) } },
      { provide: ProjectsStore, useValue: { bySlug: () => undefined } },
      { provide: StopEverything, useValue: { open: () => Promise.resolve(false) } },
      { provide: ResumeWork, useValue: { open: () => Promise.resolve(false) } },
    ],
  });
const showing = (change: Partial<AccountStopDetailsDto> = {}, isOnline = true) => [
  answering(() => Promise.resolve({ ok: true, value: stopStatusFixture(now, change) }), isOnline),
];

const meta: Meta<Args> = {
  title: 'Widgets/Stop everything',
  component: StopPanel,
  parameters: { layout: 'padded' },
  args: { account: stopped, named: false },
};
export default meta;

/** A job in every state: awaited, silent, in GitHub Actions, ended with and without a cost, not started. */
export const Stopped: Story = { decorators: showing() };
export const StoppedDark: Story = { ...Stopped, globals: { theme: 'dark' } };
export const StoppedPhone: Story = {
  ...Stopped,
  globals: { viewport: { value: 'iphone', isRotated: false } },
};
export const NothingRan: Story = { decorators: showing({ jobs: [], outside: [] }) };
/** After a reload too, while a cancelled job may still be running. */
export const Resumed: Story = {
  args: { account: membershipFixture() },
  decorators: showing({
    resumedAt: now.toISOString(),
    resumedBy: { you: true, name: null },
    preview: null,
  }),
};
export const StoppedByAnotherOwner: Story = {
  decorators: showing({ stoppedBy: { you: false, name: 'Анна К.' }, jobs: [stopJobFixture(now)] }),
};
/** The time limit passed and the computer never answered: the row says so and claims no end. */
export const LimitPassed: Story = {
  decorators: showing({
    jobs: [
      stopJobFixture(now, {
        runner: { id: 'runner-2', name: 'mac-mini', lastSeenAt: minutesFrom(now, -200) },
        deadlineAt: minutesFrom(now, -10),
      }),
    ],
  }),
};
export const MoreThanListed: Story = { decorators: showing({ jobCount: 240 }) };
export const Offline: Story = { decorators: showing({}, false) };
export const OneOfSeveralAccounts: Story = { args: { named: true }, decorators: showing() };
export const Running: Story = {
  args: { account: membershipFixture() },
  decorators: showing({
    resumedAt: minutesFrom(now, -1),
    resumedBy: { you: true, name: null },
    preview: null,
  }),
};
export const Loading: Story = { decorators: [answering(() => new Promise(() => undefined))] };
export const CouldNotRead: Story = {
  decorators: [answering(() => Promise.resolve({ ok: false, failure: 'unknown' }))],
};
