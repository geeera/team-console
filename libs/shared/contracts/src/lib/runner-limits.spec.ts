import { checkHeartbeatInput } from './job-watch';
import {
  DEFAULT_LIMIT_POLICY,
  checkLimitPolicy,
  checkRunnerLimitsReport,
  type RunnerLimitReadingDto,
  type RunnerLimitsReportDto,
} from './runner-limits';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const at = (ms: number): string => new Date(NOW.getTime() + ms).toISOString();

const FIVE_HOUR: RunnerLimitReadingDto = {
  window: 'five_hour',
  status: 'allowed_warning',
  utilization: 0.8123,
  resetsAt: at(3 * HOUR),
  limiting: true,
  observedAt: at(-60_000),
};
const SEVEN_DAY: RunnerLimitReadingDto = {
  window: 'seven_day',
  status: 'allowed',
  utilization: 0.41,
  resetsAt: at(80 * HOUR),
  limiting: false,
  observedAt: at(-60_000),
};
const REPORT: RunnerLimitsReportDto = { v: 1, signIn: 'subscription', readings: [FIVE_HOUR, SEVEN_DAY] };

const withReading = (patch: Record<string, unknown>): unknown => ({
  ...REPORT,
  readings: [{ ...FIVE_HOUR, ...patch }],
});

describe('checkRunnerLimitsReport (#1326 S1)', () => {
  it('accepts a full report, a status-only reading and an empty one', () => {
    expect(checkRunnerLimitsReport(REPORT, NOW)).toEqual({ ok: true, value: REPORT });
    const statusOnly = { ...REPORT, readings: [{ ...FIVE_HOUR, utilization: null, resetsAt: null }] };
    expect(checkRunnerLimitsReport(statusOnly, NOW)).toEqual({ ok: true, value: statusOnly });
    expect(checkRunnerLimitsReport({ v: 1, signIn: 'api_key', readings: [] }, NOW).ok).toBe(true);
  });

  it.each<[string, unknown, string]>([
    ['a body that is not an object', [], 'body'],
    ['an unknown member', { ...REPORT, token: 'x' }, 'body'],
    ['a missing member', { v: 1, signIn: 'subscription' }, 'readings'],
    ['another version', { ...REPORT, v: 2 }, 'v'],
    ['an unknown sign-in', { ...REPORT, signIn: 'oauth' }, 'signIn'],
    ['too many readings', { ...REPORT, readings: Array.from({ length: 7 }, () => FIVE_HOUR) }, 'readings'],
    ['a reading that is not an object', { ...REPORT, readings: ['five_hour'] }, 'readings[0]'],
    ['free text in a reading', withReading({ note: 'hi' }), 'readings[0].body'],
    ['a missing reading member', { ...REPORT, readings: [{ window: 'five_hour' }] }, 'readings[0].status'],
    ['an unknown window', withReading({ window: 'one_hour' }), 'readings[0].window'],
    ['an unknown status', withReading({ status: 'blocked' }), 'readings[0].status'],
    ['a string utilization', withReading({ utilization: '0.5' }), 'readings[0].utilization'],
    ['a negative utilization', withReading({ utilization: -0.1 }), 'readings[0].utilization'],
    ['a utilization past 10', withReading({ utilization: 10.5 }), 'readings[0].utilization'],
    ['a utilization with 5 decimals', withReading({ utilization: 0.12345 }), 'readings[0].utilization'],
    [
      'an infinite utilization',
      withReading({ utilization: Number.POSITIVE_INFINITY }),
      'readings[0].utilization',
    ],
    ['a reset in unix seconds', withReading({ resetsAt: 1_765_000_000 }), 'readings[0].resetsAt'],
    [
      'a reset with an offset',
      withReading({ resetsAt: '2026-12-10T15:00:00+01:00' }),
      'readings[0].resetsAt',
    ],
    ['a reset 9 days ahead', withReading({ resetsAt: at(9 * 24 * HOUR) }), 'readings[0].resetsAt'],
    ['a reset 2 hours ago', withReading({ resetsAt: at(-2 * HOUR) }), 'readings[0].resetsAt'],
    ['a limiting that is not a boolean', withReading({ limiting: 1 }), 'readings[0].limiting'],
    [
      'an observedAt 10 minutes ahead',
      withReading({ observedAt: at(10 * 60_000) }),
      'readings[0].observedAt',
    ],
    ['an observedAt 2 days ago', withReading({ observedAt: at(-48 * HOUR) }), 'readings[0].observedAt'],
    ['an observedAt that is not an instant', withReading({ observedAt: 'now' }), 'readings[0].observedAt'],
    [
      'a duplicate window',
      { ...REPORT, readings: [FIVE_HOUR, { ...FIVE_HOUR, limiting: false }] },
      'readings[1].window',
    ],
    [
      'two limiting windows',
      { ...REPORT, readings: [FIVE_HOUR, { ...SEVEN_DAY, limiting: true }] },
      'readings',
    ],
  ])('refuses %s', (_label, body, field) => {
    expect(checkRunnerLimitsReport(body, NOW)).toMatchObject({ ok: false, field });
  });

  it('takes a reading at the edges of the time bounds', () => {
    const edges = withReading({ resetsAt: at(8 * 24 * HOUR), observedAt: at(5 * 60_000) });
    expect(checkRunnerLimitsReport(edges, NOW).ok).toBe(true);
  });
});

describe('checkHeartbeatInput with limits (#1326 S1)', () => {
  it('takes limits beside watch or alone, and keeps an empty body valid', () => {
    expect(checkHeartbeatInput({}, NOW)).toEqual({ ok: true, value: {} });
    expect(checkHeartbeatInput({ limits: REPORT }, NOW)).toEqual({ ok: true, value: { limits: REPORT } });
  });

  it('names the refused reading under limits', () => {
    expect(checkHeartbeatInput({ limits: withReading({ status: 'x' }) }, NOW)).toMatchObject({
      ok: false,
      field: 'limits.readings[0].status',
    });
    expect(checkHeartbeatInput({ limits: 'five_hour' }, NOW)).toMatchObject({ ok: false, field: 'limits' });
  });
});

describe('checkLimitPolicy (#1326)', () => {
  it('accepts the default policy and a switched-off one', () => {
    expect(checkLimitPolicy(DEFAULT_LIMIT_POLICY)).toEqual({ ok: true, value: DEFAULT_LIMIT_POLICY });
    expect(checkLimitPolicy({ ...DEFAULT_LIMIT_POLICY, enabled: false }).ok).toBe(true);
  });

  it.each<[string, unknown, string]>([
    ['an unknown member', { ...DEFAULT_LIMIT_POLICY, note: 'x' }, 'body'],
    ['another version', { ...DEFAULT_LIMIT_POLICY, v: 2 }, 'v'],
    ['no tiers', { ...DEFAULT_LIMIT_POLICY, tiers: [] }, 'tiers'],
    [
      'seven tiers',
      {
        ...DEFAULT_LIMIT_POLICY,
        tiers: [10, 20, 30, 40, 50, 60, 70].map((p) => ({ belowPercent: p, sessions: 1 })),
      },
      'tiers',
    ],
    [
      'a boundary of 100',
      { ...DEFAULT_LIMIT_POLICY, tiers: [{ belowPercent: 100, sessions: 1 }] },
      'tiers[0].belowPercent',
    ],
    [
      'sessions past 10',
      { ...DEFAULT_LIMIT_POLICY, tiers: [{ belowPercent: 50, sessions: 11 }] },
      'tiers[0].sessions',
    ],
    [
      'boundaries that do not rise',
      {
        ...DEFAULT_LIMIT_POLICY,
        tiers: [
          { belowPercent: 50, sessions: 2 },
          { belowPercent: 50, sessions: 1 },
        ],
      },
      'tiers[1].belowPercent',
    ],
    [
      'sessions that rise',
      {
        ...DEFAULT_LIMIT_POLICY,
        tiers: [
          { belowPercent: 50, sessions: 1 },
          { belowPercent: 75, sessions: 2 },
        ],
      },
      'tiers[1].sessions',
    ],
    ['a nonzero aboveSessions', { ...DEFAULT_LIMIT_POLICY, aboveSessions: 1 }, 'aboveSessions'],
    [
      'a fractional warning cap',
      { ...DEFAULT_LIMIT_POLICY, statusOnly: { allowedWarning: 1.5 } },
      'statusOnly.allowedWarning',
    ],
  ])('refuses %s', (_label, body, field) => {
    expect(checkLimitPolicy(body)).toMatchObject({ ok: false, field });
  });
});
