import { isJobHeldDto, isJobListDto, parseJobListDto } from './job';
import {
  DEFAULT_LIMIT_POLICY,
  effectiveRunnerCapOf,
  limitCapOf,
  type LimitPolicyDto,
  type RunnerLimitReadingDto,
} from './runner-limits';

// #1326 §4.1: the policy's cap per runner, the owner's Q1 + Q2 defaults, and the stale/unknown rule of §1.9.

const NOW = new Date('2026-12-10T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const at = (ms: number): string => new Date(NOW.getTime() + ms).toISOString();
const RESET = at(3 * HOUR);

const reading = (overrides: Partial<RunnerLimitReadingDto> = {}): RunnerLimitReadingDto => ({
  window: 'five_hour',
  status: 'allowed',
  utilization: null,
  resetsAt: RESET,
  limiting: false,
  observedAt: at(-60_000),
  ...overrides,
});

const capOf = (readings: readonly RunnerLimitReadingDto[], policy: LimitPolicyDto = DEFAULT_LIMIT_POLICY) =>
  limitCapOf(readings, policy, NOW).cap;

describe('limitCapOf: the default policy by the busiest window’s percentage', () => {
  it.each([
    [0, 4],
    [0.49, 4],
    [0.4999, 4],
    [0.5, 2],
    [0.74, 2],
    [0.75, 1],
    [0.89, 1],
    [0.9, 0],
    [1, 0],
    [1.04, 0],
  ])('%s used → %s sessions', (utilization, sessions) => {
    expect(capOf([reading({ utilization })])).toBe(sessions);
  });

  it('reads 0.29 as 29 % despite binary float noise', () => {
    const policy: LimitPolicyDto = { ...DEFAULT_LIMIT_POLICY, tiers: [{ belowPercent: 29, sessions: 3 }] };
    expect(capOf([reading({ utilization: 0.29 })], policy)).toBe(0);
    expect(capOf([reading({ utilization: 0.28 })], policy)).toBe(3);
  });

  it('takes the busier of 5 hours and the week, with that window’s reset', () => {
    const weekly = reading({ window: 'seven_day', utilization: 0.8, resetsAt: at(40 * HOUR) });
    expect(limitCapOf([reading({ utilization: 0.2 }), weekly], DEFAULT_LIMIT_POLICY, NOW)).toEqual({
      cap: 1,
      basis: 'utilization',
      window: 'seven_day',
      until: at(40 * HOUR),
    });
  });

  it('ignores an overage or per-model percentage: it describes another pool', () => {
    expect(capOf([reading({ window: 'overage', utilization: 0.99 })])).toBeNull();
    expect(
      capOf([reading({ window: 'seven_day_opus', utilization: 0.99 }), reading({ utilization: 0.1 })]),
    ).toBe(4);
  });
});

describe('limitCapOf: status, staleness and the switch', () => {
  it('a rejected window anywhere waits for its reset, whatever the others say', () => {
    const rejected = reading({ window: 'seven_day_opus', status: 'rejected', resetsAt: at(20 * HOUR) });
    expect(limitCapOf([reading({ utilization: 0.1 }), rejected], DEFAULT_LIMIT_POLICY, NOW)).toEqual({
      cap: 0,
      basis: 'status',
      window: 'seven_day_opus',
      until: at(20 * HOUR),
    });
  });

  it('two rejected windows wait for the later reset; one without a reset makes the end unknown', () => {
    const a = reading({ status: 'rejected', resetsAt: at(HOUR) });
    const b = reading({ window: 'seven_day', status: 'rejected', resetsAt: at(30 * HOUR) });
    expect(limitCapOf([a, b], DEFAULT_LIMIT_POLICY, NOW).until).toBe(at(30 * HOUR));
    const unknown = reading({ window: 'seven_day', status: 'rejected', resetsAt: null });
    expect(limitCapOf([a, unknown], DEFAULT_LIMIT_POLICY, NOW)).toMatchObject({ cap: 0, until: null });
  });

  it('a status-only limiting window: allowed caps nothing, a warning caps at statusOnly', () => {
    expect(capOf([reading({ limiting: true, status: 'allowed' })])).toBeNull();
    expect(
      limitCapOf([reading({ limiting: true, status: 'allowed_warning' })], DEFAULT_LIMIT_POLICY, NOW),
    ).toEqual({
      cap: 1,
      basis: 'status',
      window: 'five_hour',
      until: RESET,
    });
    // Not the limiting window: the CLI did not speak about it, so it sets nothing.
    expect(capOf([reading({ status: 'allowed_warning' })])).toBeNull();
  });

  it('a stale reading caps nothing: past its reset, or without a reset and older than 5 hours', () => {
    expect(capOf([reading({ status: 'rejected', resetsAt: at(-1) })])).toBeNull();
    expect(capOf([reading({ status: 'rejected', resetsAt: NOW.toISOString() })])).toBeNull();
    expect(capOf([reading({ status: 'rejected', resetsAt: null, observedAt: at(-5 * HOUR) })])).toBeNull();
    expect(capOf([reading({ status: 'rejected', resetsAt: null, observedAt: at(-4 * HOUR) })])).toBe(0);
  });

  it('an old reading before its reset still applies: usage inside a window only grows', () => {
    expect(capOf([reading({ utilization: 0.95, observedAt: at(-4 * 24 * HOUR), resetsAt: at(HOUR) })])).toBe(
      0,
    );
  });

  it('no readings, a switched-off policy or garbage cap nothing and never throw', () => {
    expect(limitCapOf([], DEFAULT_LIMIT_POLICY, NOW)).toEqual({
      cap: null,
      basis: 'none',
      window: null,
      until: null,
    });
    expect(capOf([reading({ status: 'rejected' })], { ...DEFAULT_LIMIT_POLICY, enabled: false })).toBeNull();
    expect(capOf([reading({ resetsAt: 'soon', utilization: 0.99 })])).toBeNull();
    expect(capOf([reading({ utilization: Number.NaN })])).toBeNull();
    expect(
      limitCapOf([reading({ status: 'rejected' })], DEFAULT_LIMIT_POLICY, new Date(Number.NaN)).cap,
    ).toBeNull();
  });
});

describe('effectiveRunnerCapOf', () => {
  it('only lowers the runner’s own cap', () => {
    expect(effectiveRunnerCapOf(1, 4)).toBe(1);
    expect(effectiveRunnerCapOf(4, 2)).toBe(2);
    expect(effectiveRunnerCapOf(3, null)).toBe(3);
    expect(effectiveRunnerCapOf(3, 0)).toBe(0);
  });
});

describe('the hold and limited on the wire (#1326 §4.3, §4.4)', () => {
  const held = { reason: 'limit-reset', until: RESET, cap: 0, runnerId: null };

  it('isJobHeldDto takes the exact key set and known reasons only', () => {
    expect(isJobHeldDto(held)).toBe(true);
    expect(isJobHeldDto({ ...held, reason: 'mood' })).toBe(false);
    expect(isJobHeldDto({ ...held, utilization: 0.9 })).toBe(false);
    const { runnerId: _omitted, ...short } = held;
    expect(isJobHeldDto(short)).toBe(false);
  });

  const list = { jobs: [], nextCursor: null, canRunNow: false };

  it('runnerLimitedUntil rides with limited only', () => {
    expect(isJobListDto({ ...list, runnerAvailability: 'limited', runnerLimitedUntil: RESET })).toBe(true);
    expect(isJobListDto({ ...list, runnerAvailability: 'limited', runnerLimitedUntil: null })).toBe(true);
    expect(isJobListDto({ ...list, runnerAvailability: 'ready', runnerLimitedUntil: RESET })).toBe(false);
  });

  it('parseJobListDto keeps the reset and degrades an unreadable one to unknown', () => {
    expect(
      parseJobListDto({ ...list, runnerAvailability: 'limited', runnerLimitedUntil: RESET }),
    ).toMatchObject({
      runnerAvailability: 'limited',
      runnerLimitedUntil: RESET,
    });
    expect(
      parseJobListDto({ ...list, runnerAvailability: 'limited', runnerLimitedUntil: 'x' }),
    ).toMatchObject({
      runnerAvailability: 'limited',
      runnerLimitedUntil: null,
    });
  });
});
