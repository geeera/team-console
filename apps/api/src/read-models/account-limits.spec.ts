import { DEFAULT_LIMIT_POLICY, type LimitsRunnerDto } from '@shared/contracts';
import { limitsNowOf, type AccountLimitsFacts } from './account-limits';

// #1326 S2: «Сейчас одновременно» and what sets it.

const NOW = new Date('2026-12-11T12:00:00.000Z');

function runner(patch: Partial<LimitsRunnerDto>): LimitsRunnerDto {
  return {
    runnerId: 'r',
    name: 'mac',
    signIn: 'subscription',
    presence: 'online',
    pausedUntil: null,
    maxConcurrency: 4,
    running: 0,
    reports: true,
    windows: [],
    trend: [],
    cap: { cap: null, basis: 'none', window: null, until: null },
    spend: null,
    ...patch,
  };
}

function facts(planCap: number, running = 0, queued = 0): AccountLimitsFacts {
  return {
    now: NOW,
    timezone: 'UTC',
    planCap,
    runners: [],
    readings: new Map(),
    trends: new Map(),
    spend: new Map(),
    live: { running: new Map(), total: running, queued },
    policy: { policy: DEFAULT_LIMIT_POLICY, isDefault: true, revision: 0, changed: null },
  };
}

const capped = (cap: number) => ({
  cap,
  basis: 'utilization' as const,
  window: 'five_hour' as const,
  until: null,
});

describe('limitsNowOf', () => {
  it('names the rule when it took slots away and the plan does not bind tighter', () => {
    expect(limitsNowOf([runner({ cap: capped(2) })], facts(8))).toMatchObject({ cap: 2, source: 'policy' });
  });

  it('names the plan when it binds tighter than the rule', () => {
    expect(limitsNowOf([runner({ cap: capped(3) })], facts(2))).toMatchObject({ cap: 2, source: 'plan' });
  });

  it('names the runners when neither the rule nor the plan binds', () => {
    expect(limitsNowOf([runner({ maxConcurrency: 1 })], facts(8))).toMatchObject({
      cap: 1,
      source: 'runner',
    });
  });

  it('counts no slots of an offline or paused runner', () => {
    expect(
      limitsNowOf([runner({ presence: 'offline' }), runner({ presence: 'paused' })], facts(8)),
    ).toMatchObject({ cap: 0, source: 'offline' });
  });

  it('counts queued jobs as held only while the rule binds and its slots are busy', () => {
    expect(limitsNowOf([runner({ cap: capped(1) })], facts(8, 1, 3)).held).toBe(3);
    expect(limitsNowOf([runner({ cap: capped(2) })], facts(8, 1, 3)).held).toBe(0);
    expect(limitsNowOf([runner({})], facts(1, 1, 3)).held).toBe(0);
  });

  it('takes the earliest valid reset as the next one', () => {
    const at = (hours: number): string => new Date(NOW.getTime() + hours * 3_600_000).toISOString();
    const reading = (window: 'five_hour' | 'seven_day', resetsAt: string) => ({
      window,
      status: 'allowed' as const,
      utilization: 0.1,
      resetsAt,
      limiting: false,
      observedAt: NOW.toISOString(),
    });
    const now = limitsNowOf(
      [
        runner({ runnerId: 'a', windows: [reading('seven_day', at(40)), reading('five_hour', at(-1))] }),
        runner({ runnerId: 'b', windows: [reading('five_hour', at(3))] }),
      ],
      facts(8),
    );
    expect(now.nextReset).toEqual({ at: at(3), window: 'five_hour', runnerId: 'b' });
  });
});
