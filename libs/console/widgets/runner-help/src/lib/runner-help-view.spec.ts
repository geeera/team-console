import { RUNNER_FIXTURE_IDS, runnerFixture, type RunnerHelp } from '@console/entities/runner';
import {
  followHelp,
  helpViewOf,
  isWaitingView,
  OUTDATED_OFFLINE_GRACE_MS,
  problemOfView,
  type HelpFollow,
} from './runner-help-view';

const mac = runnerFixture({ belowMinimum: true, version: '0.1.0' });
const outdated: RunnerHelp = { kind: 'outdated', subject: mac, others: 0 };
const offline: RunnerHelp = {
  kind: 'offline',
  subject: { ...mac, belowMinimum: false, online: false },
  others: 0,
};
const start = (help: RunnerHelp): HelpFollow => {
  const view = helpViewOf(help, true);
  if (view === null) {
    throw new Error('no view');
  }
  return { view, offlineSince: null };
};

describe('helpViewOf (#1552)', () => {
  it('shows outdated and offline itself, and no projects only when the picker cannot fix it (D3)', () => {
    expect(helpViewOf(outdated, false)?.kind).toBe('outdated');
    expect(helpViewOf(offline, false)?.kind).toBe('offline');
    const noProjects: RunnerHelp = { kind: 'no-projects', subject: mac, others: 1 };
    expect(helpViewOf(noProjects, false)).toBeNull();
    expect(helpViewOf(noProjects, true)).toEqual({ kind: 'held', subject: mac, others: 1 });
    expect(helpViewOf({ kind: 'no-runner' }, true)).toBeNull();
    expect(helpViewOf({ kind: 'sign-in', subject: mac, others: 0 }, true)).toBeNull();
  });
});

describe('followHelp (#1552 UX §4.6)', () => {
  it('turns into fixed in place when the problem is gone, with the runner as last read', () => {
    const updated = { ...mac, belowMinimum: false, version: '0.2.0' };
    const next = followHelp(start(outdated), { kind: 'healthy' }, [updated], 0);
    expect(next.view).toEqual({ kind: 'fixed', subject: updated });
  });

  it('keeps the view on a failed read, and once fixed or changed waits for the owner', () => {
    const current = start(outdated);
    expect(followHelp(current, null, [], 0)).toBe(current);
    const fixed: HelpFollow = { view: { kind: 'fixed', subject: mac }, offlineSince: null };
    expect(followHelp(fixed, outdated, [mac], 0)).toBe(fixed);
    const changed: HelpFollow = { view: { kind: 'changed', problem: 'sign-in' }, offlineSince: null };
    expect(followHelp(changed, { kind: 'healthy' }, [], 0)).toBe(changed);
  });

  it('gives outdated → offline a grace of a minute, then swaps', () => {
    const first = followHelp(start(outdated), offline, [], 1_000);
    expect(first.view.kind).toBe('outdated');
    expect(first.offlineSince).toBe(1_000);
    const still = followHelp(first, offline, [], 1_000 + OUTDATED_OFFLINE_GRACE_MS - 1);
    expect(still.view.kind).toBe('outdated');
    const swapped = followHelp(still, offline, [], 1_000 + OUTDATED_OFFLINE_GRACE_MS);
    expect(swapped.view.kind).toBe('offline');
    expect(swapped.offlineSince).toBeNull();
  });

  it('ends the grace when the runner comes back on the old version', () => {
    const first = followHelp(start(outdated), offline, [], 0);
    const back = followHelp(first, outdated, [mac], 10_000);
    expect(back).toEqual({ view: { kind: 'outdated', subject: mac, others: 0 }, offlineSince: null });
  });

  it('swaps offline → outdated at once, and a problem with its own dialog to the changed view', () => {
    expect(followHelp(start(offline), outdated, [], 0).view.kind).toBe('outdated');
    expect(followHelp(start(offline), { kind: 'sign-in', subject: mac, others: 0 }, [], 0).view).toEqual({
      kind: 'changed',
      problem: 'sign-in',
    });
    expect(followHelp(start(offline), { kind: 'no-runner' }, [], 0).view).toEqual({
      kind: 'changed',
      problem: 'no-runner',
    });
  });

  it('follows a new subject of the same problem silently (a revoked subject, a rename)', () => {
    const other = runnerFixture({ id: RUNNER_FIXTURE_IDS.vps, name: 'VPS', belowMinimum: true });
    const next = followHelp(start(outdated), { kind: 'outdated', subject: other, others: 0 }, [other], 0);
    expect(next.view).toEqual({ kind: 'outdated', subject: other, others: 0 });
  });
});

describe('problemOfView / isWaitingView', () => {
  it('names the state each view stands for, and waits only on outdated and offline', () => {
    expect(problemOfView({ kind: 'held', subject: mac, others: 0 })).toBe('no-projects');
    expect(problemOfView({ kind: 'changed', problem: 'sign-in' })).toBe('sign-in');
    expect(problemOfView({ kind: 'fixed', subject: mac })).toBeNull();
    expect(isWaitingView({ kind: 'offline', subject: mac, others: 0 })).toBe(true);
    expect(isWaitingView({ kind: 'held', subject: mac, others: 0 })).toBe(false);
  });
});
