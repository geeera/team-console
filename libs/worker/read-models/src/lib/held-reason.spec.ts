import type { LimitCap } from '@shared/contracts';
import { heldForViewerOf, heldReasonsOf, type HeldJobFacts, type HeldRunnerFacts } from './held-reason';

// #1326 §4.3: why a queued job waits, judged in the claim's order over the facts the server read.

const RUNNER_A = '01KC0000000000000000000RA1';
const RUNNER_B = '01KC0000000000000000000RB1';
const EARLY = '2026-12-10T15:00:00.000Z';
const LATE = '2026-12-10T18:00:00.000Z';

const job = (overrides: Partial<HeldJobFacts> = {}): HeldJobFacts => ({
  id: 'job',
  needsLocal: false,
  isAccountStopped: false,
  isAdmitted: true,
  roleLive: 0,
  roleMaxParallel: 2,
  accountInFlight: 0,
  entitledConcurrency: 3,
  ...overrides,
});

const cap = (value: number | null, until: string | null = LATE): LimitCap => ({
  cap: value,
  basis: value === null ? 'none' : 'utilization',
  window: value === null ? null : 'five_hour',
  until: value === null ? null : until,
});

const runner = (overrides: Partial<HeldRunnerFacts> = {}): HeldRunnerFacts => ({
  id: RUNNER_A,
  isLocal: true,
  maxConcurrency: 2,
  live: 0,
  cap: undefined,
  ...overrides,
});

const heldOf = (facts: HeldJobFacts, runners: readonly HeldRunnerFacts[]) =>
  heldReasonsOf([facts], runners).get(facts.id);

describe('heldReasonsOf', () => {
  it('the account at its entitled concurrency → plan-cap with the plan’s number', () => {
    expect(heldOf(job({ accountInFlight: 3 }), [runner()])).toEqual({
      reason: 'plan-cap',
      until: null,
      cap: 3,
      runnerId: null,
    });
  });

  it('a plan of zero is not a hold: the Needs-you row says it', () => {
    expect(heldOf(job({ entitledConcurrency: 0 }), [runner()])).toBeNull();
  });

  it('the role at max_parallel → team-cap, before any runner is judged', () => {
    expect(heldOf(job({ roleLive: 2 }), [runner({ cap: cap(0) })])).toEqual({
      reason: 'team-cap',
      until: null,
      cap: 2,
      runnerId: null,
    });
  });

  it('every runner held at zero → limit-reset with the earliest reset among them', () => {
    const held = heldOf(job(), [runner({ cap: cap(0, LATE) }), runner({ id: RUNNER_B, cap: cap(0, EARLY) })]);
    expect(held).toEqual({ reason: 'limit-reset', until: EARLY, cap: 0, runnerId: null });
  });

  it('a nonzero policy cap that is full → policy-cap naming the runner and the cap', () => {
    expect(heldOf(job(), [runner({ maxConcurrency: 4, live: 1, cap: cap(1, EARLY) })])).toEqual({
      reason: 'policy-cap',
      until: EARLY,
      cap: 1,
      runnerId: RUNNER_A,
    });
  });

  it('the runner’s own cap full with no lower policy → runner-cap', () => {
    expect(heldOf(job(), [runner({ maxConcurrency: 1, live: 1, cap: cap(4) })])).toEqual({
      reason: 'runner-cap',
      until: null,
      cap: 1,
      runnerId: RUNNER_A,
    });
  });

  it('precedence across runners: limit-reset over policy-cap over runner-cap', () => {
    const full = runner({ id: RUNNER_B, maxConcurrency: 1, live: 1 });
    const policy = runner({ maxConcurrency: 4, live: 2, cap: cap(2, EARLY) });
    expect(heldOf(job(), [full, policy])?.reason).toBe('policy-cap');
    expect(heldOf(job(), [full, policy, runner({ id: 'z', cap: cap(0) })])?.reason).toBe('limit-reset');
  });

  it('any runner with a free slot → not held: the job waits for a poll', () => {
    expect(heldOf(job(), [runner({ cap: cap(0) }), runner({ id: RUNNER_B, live: 1 })])).toBeNull();
  });

  it('no eligible runner, or none local for a needs_local job → not held (availability says it)', () => {
    expect(heldOf(job(), [])).toBeNull();
    expect(heldOf(job({ needsLocal: true }), [runner({ isLocal: false, cap: cap(0) })])).toBeNull();
  });

  it('a job another term stops (pause, budget, role off) → not held', () => {
    expect(heldOf(job({ isAdmitted: false, accountInFlight: 3 }), [runner({ cap: cap(0) })])).toBeNull();
  });
});

describe('heldForViewerOf', () => {
  const policy = { reason: 'policy-cap', until: EARLY, cap: 1, runnerId: RUNNER_A } as const;

  it('gives the owner the hold as judged', () => {
    expect(heldForViewerOf(policy, true)).toBe(policy);
  });

  it('gives anyone else no runner and no policy number: a full runner, nothing more', () => {
    expect(heldForViewerOf(policy, false)).toEqual({
      reason: 'runner-cap',
      until: null,
      cap: null,
      runnerId: null,
    });
    expect(heldForViewerOf({ ...policy, reason: 'runner-cap', until: null }, false)).toEqual({
      reason: 'runner-cap',
      until: null,
      cap: null,
      runnerId: null,
    });
  });

  it('keeps the reset time of limit-reset (Q3) and the team’s and plan’s numbers', () => {
    const reset = { reason: 'limit-reset', until: EARLY, cap: 0, runnerId: null } as const;
    expect(heldForViewerOf(reset, false)).toEqual(reset);
    const team = { reason: 'team-cap', until: null, cap: 2, runnerId: null } as const;
    expect(heldForViewerOf(team, false)).toEqual(team);
    expect(heldForViewerOf(null, false)).toBeNull();
  });
});

describe('stopped work (#1559)', () => {
  it('is the reason whatever else holds the job, and says the same to every reader', () => {
    const facts = job({ isAccountStopped: true, isAdmitted: false, accountInFlight: 3 });
    const held = heldReasonsOf([facts], []).get('job') ?? null;
    expect(held).toEqual({ reason: 'account-stopped', until: null, cap: null, runnerId: null });
    expect(heldForViewerOf(held, false)).toEqual(held);
  });
});
