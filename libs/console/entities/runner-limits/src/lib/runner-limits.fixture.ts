import {
  DEFAULT_LIMIT_POLICY,
  localDayStartsOf,
  type AccountLimitsDto,
  type LimitsRunnerDto,
  type RunnerLimitReadingDto,
} from '@shared/contracts';

const HOUR_MS = 60 * 60 * 1000;
const at = (now: Date, hours: number): string => new Date(now.getTime() + hours * HOUR_MS).toISOString();

export function limitReadingFixture(
  now: Date,
  patch: Partial<RunnerLimitReadingDto> = {},
): RunnerLimitReadingDto {
  return {
    window: 'five_hour',
    status: 'allowed',
    utilization: 0.62,
    resetsAt: at(now, 3),
    limiting: true,
    observedAt: at(now, -0.2),
    ...patch,
  };
}

/** A subscription runner with both windows reported and a week of trend (UX §14's mac-mini). */
export function subscriptionRunnerFixture(now: Date, patch: Partial<LimitsRunnerDto> = {}): LimitsRunnerDto {
  const days = localDayStartsOf('UTC', now);
  const fiveHour = [0.41, 0.96, null, 0.55, 0.7, 0.48, 0.62];
  const sevenDay = [0.31, 0.38, null, 0.44, 0.5, 0.55, 0.58];
  return {
    runnerId: 'runner-mac-mini',
    name: 'mac-mini',
    signIn: 'subscription',
    presence: 'online',
    pausedUntil: null,
    maxConcurrency: 4,
    running: 1,
    reports: true,
    windows: [
      limitReadingFixture(now),
      limitReadingFixture(now, {
        window: 'seven_day',
        utilization: 0.48,
        resetsAt: at(now, 90),
        limiting: false,
      }),
    ],
    trend: days.map((from, index) => ({
      from,
      fiveHour: fiveHour[index] ?? null,
      sevenDay: sevenDay[index] ?? null,
      worst: fiveHour[index] === null ? null : index === 1 ? 'allowed_warning' : 'allowed',
    })),
    cap: { cap: 2, basis: 'utilization', window: 'five_hour', until: at(now, 3) },
    spend: null,
    ...patch,
  };
}

/** An API-key runner: spend, no windows. */
export function apiKeyRunnerFixture(now: Date, patch: Partial<LimitsRunnerDto> = {}): LimitsRunnerDto {
  const days = localDayStartsOf('UTC', now);
  const usd = [3.2, 6.8, 0, 9.4, 5.1, 9.6, 4.1];
  return {
    runnerId: 'runner-ci-box',
    name: 'ci-box',
    signIn: 'api_key',
    presence: 'online',
    pausedUntil: null,
    maxConcurrency: 3,
    running: 0,
    reports: true,
    windows: [],
    trend: [],
    cap: { cap: null, basis: 'none', window: null, until: null },
    spend: {
      today: 4.1,
      week: 38.2,
      month: 112.6,
      days: days.map((from, index) => ({ from, usd: usd[index] ?? 0 })),
    },
    ...patch,
  };
}

export function accountLimitsFixture(now: Date, patch: Partial<AccountLimitsDto> = {}): AccountLimitsDto {
  const mac = subscriptionRunnerFixture(now);
  return {
    generatedAt: now.toISOString(),
    timezone: 'UTC',
    now: {
      cap: 2,
      source: 'policy',
      running: 1,
      held: 3,
      nextReset: { at: at(now, 3), window: 'five_hour', runnerId: mac.runnerId },
    },
    runners: [mac, apiKeyRunnerFixture(now)],
    policy: { policy: DEFAULT_LIMIT_POLICY, isDefault: true, revision: 0, changed: null },
    ...patch,
  };
}
