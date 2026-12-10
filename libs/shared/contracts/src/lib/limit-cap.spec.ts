import {
  DEFAULT_LIMIT_POLICY,
  isLimitReadingValid,
  limitCapOf,
  limitPercentOf,
  type LimitPolicyDto,
  type RunnerLimitReadingDto,
} from './runner-limits';

const NOW = new Date('2026-12-11T12:00:00.000Z');
const IN_2H = '2026-12-11T14:00:00.000Z';
const IN_3D = '2026-12-14T09:00:00.000Z';

function reading(overrides: Partial<RunnerLimitReadingDto> = {}): RunnerLimitReadingDto {
  return {
    window: 'five_hour',
    status: 'allowed',
    utilization: 0.3,
    resetsAt: IN_2H,
    limiting: false,
    observedAt: '2026-12-11T11:50:00.000Z',
    ...overrides,
  };
}

describe('isLimitReadingValid', () => {
  it('holds a reading until its reset, however old', () => {
    expect(isLimitReadingValid(reading({ observedAt: '2026-12-10T12:00:00.000Z' }), NOW)).toBe(true);
    expect(isLimitReadingValid(reading({ resetsAt: '2026-12-11T12:00:00.000Z' }), NOW)).toBe(false);
  });

  it('holds a reading without a reset for five hours', () => {
    expect(
      isLimitReadingValid(reading({ resetsAt: null, observedAt: '2026-12-11T07:00:01.000Z' }), NOW),
    ).toBe(true);
    expect(
      isLimitReadingValid(reading({ resetsAt: null, observedAt: '2026-12-11T07:00:00.000Z' }), NOW),
    ).toBe(false);
  });
});

describe('limitCapOf', () => {
  it('sets no cap when the rule is off', () => {
    const off: LimitPolicyDto = { ...DEFAULT_LIMIT_POLICY, enabled: false };
    expect(limitCapOf([reading({ status: 'rejected' })], off, NOW).cap).toBeNull();
  });

  it.each([
    [0.49, 4],
    [0.5, 2],
    [0.74, 2],
    [0.75, 1],
    [0.89, 1],
    [0.9, 0],
    [1, 0],
    [1.04, 0],
  ])('maps the busiest window at %f to %i sessions', (utilization, sessions) => {
    const cap = limitCapOf(
      [reading({ utilization }), reading({ window: 'seven_day', utilization: 0.1, resetsAt: IN_3D })],
      DEFAULT_LIMIT_POLICY,
      NOW,
    );
    expect(cap).toEqual({ cap: sessions, basis: 'utilization', window: 'five_hour', until: IN_2H });
  });

  it('takes the weekly window when it is the busier one', () => {
    const cap = limitCapOf(
      [reading({ utilization: 0.2 }), reading({ window: 'seven_day', utilization: 0.8, resetsAt: IN_3D })],
      DEFAULT_LIMIT_POLICY,
      NOW,
    );
    expect(cap).toEqual({ cap: 1, basis: 'utilization', window: 'seven_day', until: IN_3D });
  });

  it('waits on a rejected window of any kind, until the latest reset', () => {
    const cap = limitCapOf(
      [
        reading({ utilization: 0.1 }),
        reading({ window: 'seven_day_opus', status: 'rejected', utilization: null, resetsAt: IN_3D }),
      ],
      DEFAULT_LIMIT_POLICY,
      NOW,
    );
    expect(cap).toEqual({ cap: 0, basis: 'status', window: 'seven_day_opus', until: IN_3D });
  });

  it('applies the warning sessions to a limiting status-only reading', () => {
    const cap = limitCapOf(
      [reading({ utilization: null, status: 'allowed_warning', limiting: true })],
      DEFAULT_LIMIT_POLICY,
      NOW,
    );
    expect(cap).toEqual({ cap: 1, basis: 'status', window: 'five_hour', until: IN_2H });
  });

  it('sets no cap for an allowed status-only reading', () => {
    expect(
      limitCapOf([reading({ utilization: null, limiting: true })], DEFAULT_LIMIT_POLICY, NOW).cap,
    ).toBeNull();
  });

  it('ignores stale readings and overage percentages', () => {
    expect(
      limitCapOf(
        [
          reading({ status: 'rejected', resetsAt: '2026-12-11T11:00:00.000Z' }),
          reading({ window: 'overage', utilization: 0.99 }),
        ],
        DEFAULT_LIMIT_POLICY,
        NOW,
      ).cap,
    ).toBeNull();
  });

  it('sets no cap with no readings', () => {
    expect(limitCapOf([], DEFAULT_LIMIT_POLICY, NOW)).toEqual({
      cap: null,
      basis: 'none',
      window: null,
      until: null,
    });
  });

  it('rounds a percentage down without float noise', () => {
    expect(limitPercentOf(0.29)).toBe(29);
    expect(limitPercentOf(0.999)).toBe(99);
  });
});
