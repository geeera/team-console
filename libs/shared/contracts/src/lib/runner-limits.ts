import { instantOf } from './instant';
import { InputError, checked, isRecord, record, type InputCheck } from './tracker/inputs';

/**
 * Claude usage-window readings (#1326 S1, migration 0066, ADR 0008 "Amendment (#1326)"): what the runner read from the
 * CLI's `rate_limit_event` lines, reported on the job heartbeat beside `watch`. Numbers and enums only — never a
 * credential, header, prompt or output — so nothing a model or a person wrote can travel through it. The runner of the
 * holding JWT is the only writer; the job's own beat through the socket never carries a report.
 */

export const LIMIT_WINDOWS = [
  'five_hour',
  'seven_day',
  'seven_day_opus',
  'seven_day_sonnet',
  'seven_day_overage_included',
  'overage',
] as const;
export type LimitWindow = (typeof LIMIT_WINDOWS)[number];
export const isLimitWindow = (value: unknown): value is LimitWindow =>
  (LIMIT_WINDOWS as readonly unknown[]).includes(value);

export const LIMIT_STATUSES = ['allowed', 'allowed_warning', 'rejected'] as const;
export type LimitStatus = (typeof LIMIT_STATUSES)[number];
export const isLimitStatus = (value: unknown): value is LimitStatus =>
  (LIMIT_STATUSES as readonly unknown[]).includes(value);

/** How the runner signs in to Claude: a derived enum, never the credential's kind or storage. */
export const LIMIT_SIGN_INS = ['subscription', 'api_key', 'unknown'] as const;
export type LimitSignIn = (typeof LIMIT_SIGN_INS)[number];
const isLimitSignIn = (value: unknown): value is LimitSignIn =>
  (LIMIT_SIGN_INS as readonly unknown[]).includes(value);

export const RUNNER_LIMITS_VERSION = 1;

/** Utilization is a fraction; overage may pass 1, nothing sane passes 10. */
export const LIMIT_UTILIZATION_MAX = 10;
/** A reset further out than the longest window (7 days) plus a day of slack is refused. */
export const LIMIT_RESET_AHEAD_MAX_MS = 8 * 24 * 60 * 60 * 1000;
/** A reset this far in the past is a reading about a window that ended long ago. */
export const LIMIT_RESET_BEHIND_MAX_MS = 60 * 60 * 1000;
/** A runner may report a reading this old (one taken before a long beat outage); older is refused. */
export const LIMIT_OBSERVED_BEHIND_MAX_MS = 24 * 60 * 60 * 1000;
/** Clock skew a runner may have ahead of the server; the stored `observedAt` is clamped to the server's clock. */
export const LIMIT_OBSERVED_AHEAD_MAX_MS = 5 * 60 * 1000;

/** Retention of `runner_limit_readings` (the 7-day trend plus a day). */
export const LIMIT_READINGS_RETENTION_DAYS = 8;
/** An unchanged reading inside this window writes no row (dedupe inside the INSERT). */
export const LIMIT_READING_DEDUPE_SECONDS = 300;
/** Rows kept per runner after the age sweep; a bound, not a target. */
export const LIMIT_READINGS_MAX_PER_RUNNER = 3000;

export interface RunnerLimitReadingDto {
  readonly window: LimitWindow;
  readonly status: LimitStatus;
  /** A fraction in `[0, LIMIT_UTILIZATION_MAX]`, at most 4 decimals; `null` when the CLI gave none. */
  readonly utilization: number | null;
  /** An ISO instant (`toISOString` form); `null` when the CLI gave none. */
  readonly resetsAt: string | null;
  /** The CLI's `rateLimitType` names this window. */
  readonly limiting: boolean;
  /** The runner's clock, an ISO instant. */
  readonly observedAt: string;
}

export interface RunnerLimitsReportDto {
  readonly v: typeof RUNNER_LIMITS_VERSION;
  readonly signIn: LimitSignIn;
  /** At most one per window. */
  readonly readings: readonly RunnerLimitReadingDto[];
}

const REPORT_KEYS = ['v', 'signIn', 'readings'] as const;
const READING_KEYS = ['window', 'status', 'utilization', 'resetsAt', 'limiting', 'observedAt'] as const;
const STRICT_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** A strict `toISOString` instant: anything else is refused rather than normalised, since the runner writes this form. */
const strictInstantOf = (value: unknown): string | null =>
  typeof value === 'string' && STRICT_INSTANT.test(value) ? instantOf(value) : null;

/** At most 4 decimals, tolerant of binary float noise (0.1234 * 1e4 is not exactly 1234). */
const hasFourDecimals = (value: number): boolean => Math.abs(Math.round(value * 1e4) - value * 1e4) < 1e-6;

function readingOf(value: unknown, at: string, now: number): RunnerLimitReadingDto {
  if (!isRecord(value)) {
    throw new InputError(at, `${at} must be a JSON object`);
  }
  let fields: Record<string, unknown>;
  try {
    fields = record(value, READING_KEYS);
  } catch (error: unknown) {
    if (error instanceof InputError) {
      throw new InputError(`${at}.${error.field}`, error.message);
    }
    throw error;
  }
  for (const key of READING_KEYS) {
    if (!Object.hasOwn(fields, key)) {
      throw new InputError(`${at}.${key}`, `${key} is required`);
    }
  }
  if (!isLimitWindow(fields['window'])) {
    throw new InputError(`${at}.window`, 'window is not one of the allowed values');
  }
  if (!isLimitStatus(fields['status'])) {
    throw new InputError(`${at}.status`, 'status is not one of the allowed values');
  }
  const utilization = fields['utilization'];
  if (
    utilization !== null &&
    (typeof utilization !== 'number' ||
      !Number.isFinite(utilization) ||
      utilization < 0 ||
      utilization > LIMIT_UTILIZATION_MAX ||
      !hasFourDecimals(utilization))
  ) {
    throw new InputError(
      `${at}.utilization`,
      `utilization must be null or a number in [0, ${String(LIMIT_UTILIZATION_MAX)}] with at most 4 decimals`,
    );
  }
  let resetsAt: string | null = null;
  if (fields['resetsAt'] !== null) {
    resetsAt = strictInstantOf(fields['resetsAt']);
    const ms = resetsAt === null ? Number.NaN : Date.parse(resetsAt);
    if (resetsAt === null || ms < now - LIMIT_RESET_BEHIND_MAX_MS || ms > now + LIMIT_RESET_AHEAD_MAX_MS) {
      throw new InputError(
        `${at}.resetsAt`,
        'resetsAt must be null or an ISO instant within [now - 1 h, now + 8 d]',
      );
    }
  }
  if (typeof fields['limiting'] !== 'boolean') {
    throw new InputError(`${at}.limiting`, 'limiting must be a boolean');
  }
  const observedAt = strictInstantOf(fields['observedAt']);
  const observedMs = observedAt === null ? Number.NaN : Date.parse(observedAt);
  if (
    observedAt === null ||
    observedMs < now - LIMIT_OBSERVED_BEHIND_MAX_MS ||
    observedMs > now + LIMIT_OBSERVED_AHEAD_MAX_MS
  ) {
    throw new InputError(
      `${at}.observedAt`,
      'observedAt must be an ISO instant within [now - 24 h, now + 5 min]',
    );
  }
  return {
    window: fields['window'],
    status: fields['status'],
    utilization: utilization as number | null,
    resetsAt,
    limiting: fields['limiting'],
    observedAt,
  };
}

/**
 * Every member present, no other; enums only; bounded numbers and instants; one reading per window and at most one
 * `limiting`. `now` is the server's clock: the time bounds are judged against it, never against the runner's.
 */
export function checkRunnerLimitsReport(body: unknown, now: Date): InputCheck<RunnerLimitsReportDto> {
  return checked(() => {
    const fields = record(body, REPORT_KEYS);
    for (const key of REPORT_KEYS) {
      if (!Object.hasOwn(fields, key)) {
        throw new InputError(key, `${key} is required`);
      }
    }
    if (fields['v'] !== RUNNER_LIMITS_VERSION) {
      throw new InputError('v', `v must be ${String(RUNNER_LIMITS_VERSION)}`);
    }
    if (!isLimitSignIn(fields['signIn'])) {
      throw new InputError('signIn', 'signIn is not one of the allowed values');
    }
    const raw = fields['readings'];
    if (!Array.isArray(raw) || raw.length > LIMIT_WINDOWS.length) {
      throw new InputError(
        'readings',
        `readings must be an array of at most ${String(LIMIT_WINDOWS.length)}`,
      );
    }
    const nowMs = now.getTime();
    const readings = raw.map((value: unknown, index) =>
      readingOf(value, `readings[${String(index)}]`, nowMs),
    );
    const windows = new Set<LimitWindow>();
    readings.forEach((reading, index) => {
      if (windows.has(reading.window)) {
        throw new InputError(`readings[${String(index)}].window`, 'one reading per window');
      }
      windows.add(reading.window);
    });
    if (readings.filter((reading) => reading.limiting).length > 1) {
      throw new InputError('readings', 'at most one reading may be limiting');
    }
    return { v: RUNNER_LIMITS_VERSION, signIn: fields['signIn'], readings };
  });
}

/**
 * The account's usage → sessions rule (#1326 decision 3, `accounts.limit_policy`). S1 stores and validates it; the
 * claim applies it in S3. `tiers` map the busiest known window's percentage to a session cap.
 */
export interface LimitPolicyTierDto {
  /** 1..99, strictly rising across tiers. */
  readonly belowPercent: number;
  /** 0..10, never rising across tiers. */
  readonly sessions: number;
}

export interface LimitPolicyDto {
  readonly v: 1;
  /** Off = only the runner's, role's and plan's caps apply. */
  readonly enabled: boolean;
  readonly tiers: readonly LimitPolicyTierDto[];
  /** Above the last tier: wait for the reset. */
  readonly aboveSessions: 0;
  /** A window with a status and no percentage: `allowed` imposes no cap, `rejected` waits, `allowed_warning` is this. */
  readonly statusOnly: { readonly allowedWarning: number };
}

export const LIMIT_POLICY_TIERS_MAX = 6;
export const LIMIT_POLICY_SESSIONS_MAX = 10;
/** `accounts.limit_policy`'s CHECK bound; a valid policy is far below it. */
export const LIMIT_POLICY_MAX_BYTES = 2048;

/** The owner's answers Q1 + Q2 on #1326. */
export const DEFAULT_LIMIT_POLICY: LimitPolicyDto = {
  v: 1,
  enabled: true,
  tiers: [
    { belowPercent: 50, sessions: 4 },
    { belowPercent: 75, sessions: 2 },
    { belowPercent: 90, sessions: 1 },
  ],
  aboveSessions: 0,
  statusOnly: { allowedWarning: 1 },
};

const isWholeIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;

function scoped(field: string, build: () => Record<string, unknown>): Record<string, unknown> {
  try {
    return build();
  } catch (error: unknown) {
    if (error instanceof InputError) {
      throw new InputError(`${field}.${error.field}`, error.message);
    }
    throw error;
  }
}

export function checkLimitPolicy(body: unknown): InputCheck<LimitPolicyDto> {
  return checked(() => {
    const fields = record(body, ['v', 'enabled', 'tiers', 'aboveSessions', 'statusOnly']);
    if (fields['v'] !== 1) {
      throw new InputError('v', 'v must be 1');
    }
    if (typeof fields['enabled'] !== 'boolean') {
      throw new InputError('enabled', 'enabled must be a boolean');
    }
    const rawTiers = fields['tiers'];
    if (!Array.isArray(rawTiers) || rawTiers.length < 1 || rawTiers.length > LIMIT_POLICY_TIERS_MAX) {
      throw new InputError('tiers', `tiers must hold 1 to ${String(LIMIT_POLICY_TIERS_MAX)} rows`);
    }
    const tiers = rawTiers.map((value: unknown, index): LimitPolicyTierDto => {
      const at = `tiers[${String(index)}]`;
      const tier = scoped(at, () => record(value, ['belowPercent', 'sessions']));
      if (!isWholeIn(tier['belowPercent'], 1, 99)) {
        throw new InputError(`${at}.belowPercent`, 'belowPercent must be a whole number in [1, 99]');
      }
      if (!isWholeIn(tier['sessions'], 0, LIMIT_POLICY_SESSIONS_MAX)) {
        throw new InputError(
          `${at}.sessions`,
          `sessions must be a whole number in [0, ${String(LIMIT_POLICY_SESSIONS_MAX)}]`,
        );
      }
      return { belowPercent: tier['belowPercent'], sessions: tier['sessions'] };
    });
    tiers.forEach((tier, index) => {
      const before = index === 0 ? undefined : tiers[index - 1];
      if (before !== undefined && tier.belowPercent <= before.belowPercent) {
        throw new InputError(`tiers[${String(index)}].belowPercent`, 'boundaries must rise');
      }
      if (before !== undefined && tier.sessions > before.sessions) {
        throw new InputError(`tiers[${String(index)}].sessions`, 'sessions must not rise');
      }
    });
    if (fields['aboveSessions'] !== 0) {
      throw new InputError('aboveSessions', 'aboveSessions must be 0');
    }
    const statusOnly = scoped('statusOnly', () => record(fields['statusOnly'], ['allowedWarning']));
    if (!isWholeIn(statusOnly['allowedWarning'], 0, LIMIT_POLICY_SESSIONS_MAX)) {
      throw new InputError(
        'statusOnly.allowedWarning',
        `allowedWarning must be a whole number in [0, ${String(LIMIT_POLICY_SESSIONS_MAX)}]`,
      );
    }
    return {
      v: 1,
      enabled: fields['enabled'],
      tiers,
      aboveSessions: 0,
      statusOnly: { allowedWarning: statusOnly['allowedWarning'] },
    };
  });
}

/** A reading whose window gave no reset instant is trusted this long (the shortest window, 5 h), then it is stale. */
export const LIMIT_READING_MAX_AGE_HOURS = 5;

/**
 * The policy's cap for one runner (#1326 §4.1): `cap` `null` = the policy imposes none (the runner's, role's and plan's
 * caps still apply); `0` = wait for `until`. `basis` and `window` say what set it; `until` is the reset of that window.
 */
export interface LimitCap {
  readonly cap: number | null;
  readonly basis: 'utilization' | 'status' | 'none';
  readonly window: LimitWindow | null;
  readonly until: string | null;
}

const NO_CAP: LimitCap = { cap: null, basis: 'none', window: null, until: null };

/** The windows whose percentage the tiers read (UX TD-3); the others count by status only. */
const TIERED_WINDOWS: ReadonlySet<LimitWindow> = new Set(['five_hour', 'seven_day']);

/**
 * Valid (architect §1.9): before its reset — inside a window usage only grows, so an old reading is a lower bound —
 * or, without a reset, younger than `LIMIT_READING_MAX_AGE_HOURS`. Anything unreadable is stale.
 */
function isValidReading(reading: RunnerLimitReadingDto, now: number): boolean {
  if (reading.resetsAt !== null) {
    const resetsAt = Date.parse(reading.resetsAt);
    return Number.isFinite(resetsAt) && resetsAt > now;
  }
  const observedAt = Date.parse(reading.observedAt);
  return Number.isFinite(observedAt) && now - observedAt < LIMIT_READING_MAX_AGE_HOURS * 60 * 60 * 1000;
}

/** Whole percent, rounded down; the epsilon keeps 0.29 (28.999… in binary) at 29. */
const percentOf = (utilization: number): number => Math.floor(utilization * 100 + 1e-9);

/** The later of two ISO instants (both `toISOString` form, so they compare as strings). */
const laterOf = (a: string, b: string): string => (b > a ? b : a);

/**
 * The policy's session cap for one runner from its latest readings (#1326 §4.1). In order: a disabled policy caps
 * nothing; stale readings are dropped; any valid `rejected` window → 0 until the last such reset (a rejected window
 * refuses every request whatever the others say); else the busiest of `five_hour` and `seven_day` by percentage against
 * the tiers; else a valid limiting status-only reading (`allowed` → no cap, `allowed_warning` → `statusOnly`); else no
 * cap. A total function: anything it cannot read caps nothing, never throws.
 */
export function limitCapOf(
  readings: readonly RunnerLimitReadingDto[],
  policy: LimitPolicyDto,
  now: Date,
): LimitCap {
  const nowMs = now.getTime();
  if (!policy.enabled || !Number.isFinite(nowMs)) {
    return NO_CAP;
  }
  const valid = readings.filter((reading) => isValidReading(reading, nowMs));
  const rejected = valid.filter((reading) => reading.status === 'rejected');
  const firstRejected = rejected[0];
  if (firstRejected !== undefined) {
    // The job waits for every rejected window; one without a reset makes the end unknown.
    const resets = rejected.map((reading) => reading.resetsAt);
    const known = resets.filter((at): at is string => at !== null);
    const until = known.length === resets.length ? known.reduce(laterOf) : null;
    return { cap: 0, basis: 'status', window: firstRejected.window, until };
  }
  let busiest: { readonly reading: RunnerLimitReadingDto; readonly utilization: number } | null = null;
  for (const reading of valid) {
    const { utilization } = reading;
    if (
      TIERED_WINDOWS.has(reading.window) &&
      typeof utilization === 'number' &&
      Number.isFinite(utilization) &&
      (busiest === null || utilization > busiest.utilization)
    ) {
      busiest = { reading, utilization };
    }
  }
  if (busiest !== null) {
    const percent = percentOf(busiest.utilization);
    const tier = policy.tiers.find((row) => percent < row.belowPercent);
    return {
      cap: tier === undefined ? policy.aboveSessions : tier.sessions,
      basis: 'utilization',
      window: busiest.reading.window,
      until: busiest.reading.resetsAt,
    };
  }
  const limiting = valid.find((reading) => reading.limiting && reading.utilization === null);
  if (limiting?.status === 'allowed_warning') {
    return {
      cap: policy.statusOnly.allowedWarning,
      basis: 'status',
      window: limiting.window,
      until: limiting.resetsAt,
    };
  }
  return NO_CAP;
}

/** The policy an account applies: its own when stored and readable, else the owner's default (Q1 + Q2). */
export const effectiveLimitPolicyOf = (stored: LimitPolicyDto | null): LimitPolicyDto =>
  stored ?? DEFAULT_LIMIT_POLICY;

/** The effective per-runner session cap: the runner's own declaration lowered, never raised, by the policy's cap. */
export const effectiveRunnerCapOf = (maxConcurrency: number, policyCap: number | null): number =>
  policyCap === null ? maxConcurrency : Math.min(maxConcurrency, policyCap);
