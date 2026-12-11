import {
  checkLimitPolicyWrite,
  isAccountLimitPolicyDto,
  isAccountLimitsDto,
  type AccountLimitsDto,
} from './account-limits';
import { checkProjectCostQuery, isProjectCostDto } from './project-cost';
import { DEFAULT_LIMIT_POLICY } from './runner-limits';

const LIMITS: AccountLimitsDto = {
  generatedAt: '2026-12-11T12:00:00.000Z',
  timezone: 'Europe/Moscow',
  now: {
    cap: 2,
    source: 'policy',
    running: 1,
    held: 0,
    nextReset: { at: '2026-12-11T15:00:00.000Z', window: 'five_hour', runnerId: 'r1' },
  },
  runners: [
    {
      runnerId: 'r1',
      name: 'mac-mini',
      signIn: 'subscription',
      presence: 'online',
      pausedUntil: null,
      maxConcurrency: 4,
      running: 1,
      reports: true,
      windows: [
        {
          window: 'five_hour',
          status: 'allowed',
          utilization: 0.62,
          resetsAt: '2026-12-11T15:00:00.000Z',
          limiting: true,
          observedAt: '2026-12-11T11:48:00.000Z',
        },
      ],
      trend: [{ from: '2026-12-10T21:00:00.000Z', fiveHour: 0.62, sevenDay: null, worst: 'allowed' }],
      cap: { cap: 2, basis: 'utilization', window: 'five_hour', until: '2026-12-11T15:00:00.000Z' },
      spend: null,
    },
  ],
  policy: { policy: DEFAULT_LIMIT_POLICY, isDefault: true, revision: 0, changed: null },
};

describe('isAccountLimitsDto', () => {
  it('accepts the answer the Worker builds', () => {
    expect(isAccountLimitsDto(LIMITS)).toBe(true);
  });

  it('refuses a member it does not know, and a broken runner', () => {
    expect(isAccountLimitsDto({ ...LIMITS, extra: 1 })).toBe(false);
    expect(isAccountLimitsDto({ ...LIMITS, runners: [{ ...LIMITS.runners[0], presence: 'limited' }] })).toBe(
      false,
    );
  });

  it('refuses a policy the guard would not store', () => {
    expect(
      isAccountLimitPolicyDto({ ...LIMITS.policy, policy: { ...DEFAULT_LIMIT_POLICY, aboveSessions: 2 } }),
    ).toBe(false);
  });
});

describe('checkLimitPolicyWrite', () => {
  it('takes a policy or null with the revision read', () => {
    expect(checkLimitPolicyWrite({ policy: DEFAULT_LIMIT_POLICY, revision: 3 })).toEqual({
      ok: true,
      value: { policy: DEFAULT_LIMIT_POLICY, revision: 3 },
    });
    expect(checkLimitPolicyWrite({ policy: null, revision: 0 })).toEqual({
      ok: true,
      value: { policy: null, revision: 0 },
    });
  });

  it.each([
    [{ policy: null }, 'revision'],
    [{ revision: 1 }, 'policy'],
    [{ policy: null, revision: -1 }, 'revision'],
    [{ policy: null, revision: 1, extra: true }, 'body'],
    [
      {
        policy: {
          ...DEFAULT_LIMIT_POLICY,
          tiers: [
            { belowPercent: 60, sessions: 2 },
            { belowPercent: 50, sessions: 1 },
          ],
        },
        revision: 1,
      },
      'policy.tiers[1].belowPercent',
    ],
    [
      {
        policy: {
          ...DEFAULT_LIMIT_POLICY,
          tiers: [
            { belowPercent: 50, sessions: 1 },
            { belowPercent: 60, sessions: 2 },
          ],
        },
        revision: 1,
      },
      'policy.tiers[1].sessions',
    ],
  ])('refuses %j at %s', (body, field) => {
    const check = checkLimitPolicyWrite(body);
    expect(check.ok).toBe(false);
    expect(check.ok ? null : check.field).toBe(field);
  });
});

describe('checkProjectCostQuery', () => {
  const query = (values: Record<string, string>) => (name: string) => values[name];

  it('takes an item or a run', () => {
    expect(checkProjectCostQuery(query({ item: '412' }))).toEqual({
      ok: true,
      value: { kind: 'item', item: 412 },
    });
    expect(checkProjectCostQuery(query({ run: '01JF0000000000000000000000' })).ok).toBe(true);
  });

  it.each([{}, { item: '1', run: '01JF0000000000000000000000' }, { item: '0' }, { item: 'x' }, { run: 'x' }])(
    'refuses %j',
    (values) => {
      expect(checkProjectCostQuery(query(values)).ok).toBe(false);
    },
  );

  it('guards the answer', () => {
    const cost = {
      usd: 12.4,
      jobs: 7,
      missing: 0,
      running: 0,
      byFamily: { build: 9.1, check: 3.3 },
      pricing: 'api-estimate',
    };
    expect(isProjectCostDto(cost)).toBe(true);
    expect(isProjectCostDto({ ...cost, pricing: 'free' })).toBe(false);
  });
});
