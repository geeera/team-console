import { isCount, isNullable, isString, isTimestamp } from './guards';
import {
  LIMIT_CAP_BASES,
  LIMIT_SIGN_INS,
  checkLimitPolicy,
  isLimitStatus,
  isLimitWindow,
  type LimitCap,
  type LimitPolicyDto,
  type LimitSignIn,
  type LimitStatus,
  type LimitWindow,
  type RunnerLimitReadingDto,
} from './runner-limits';
import { instantOfWallClock, wallClockOf } from './schedule';
import { InputError, checked, isRecord, record, type InputCheck } from './tracker/inputs';

/**
 * «Лимиты» (#1326 S2): `GET /api/v1/accounts/:id/limits` and `PUT …/limit-policy`, the account owner's alone (ADR 0013's
 * capability table: windows, percentages, trends, spend and the policy are the owner's, of their own runners). Numbers,
 * enums, instants and the runner's own name; never a credential, a header or text a model wrote.
 */

/** Whether the runner can take work now: seen inside the online window, and not paused by its own limit detection. */
export const LIMITS_RUNNER_PRESENCES = ['online', 'paused', 'offline'] as const;
export type LimitsRunnerPresence = (typeof LIMITS_RUNNER_PRESENCES)[number];

/**
 * What sets the account's «Сейчас одновременно»: the limits rule, the account's plan, or the runners' own slots. The
 * team's per-role caps are per project, so they never name the account's figure (architect §4.3).
 */
export const LIMITS_NOW_SOURCES = ['policy', 'plan', 'runner'] as const;
export type LimitsNowSource = (typeof LIMITS_NOW_SOURCES)[number];

/** One local day of a runner's 7-day trend: the day's peak of each plan-wide window, `null` with no reading. */
export interface LimitTrendDayDto {
  /** The local midnight that starts the day, an ISO instant. */
  readonly from: string;
  /** A fraction, as the readings carry it. */
  readonly fiveHour: number | null;
  readonly sevenDay: number | null;
  /** The worst status any window reported that day; `null` with no reading. */
  readonly worst: LimitStatus | null;
}

export interface RunnerSpendDayDto {
  readonly from: string;
  readonly usd: number;
}

/** An API-key runner's finished jobs' cost (the one per-job figure analytics uses), in the caller's days. */
export interface RunnerSpendDto {
  readonly today: number;
  readonly week: number;
  readonly month: number;
  /** Seven local days, oldest first. */
  readonly days: readonly RunnerSpendDayDto[];
}

export interface LimitsRunnerDto {
  readonly runnerId: string;
  readonly name: string;
  readonly signIn: LimitSignIn;
  readonly presence: LimitsRunnerPresence;
  /** The runner's own pause (`detect.ts`), while it holds. */
  readonly pausedUntil: string | null;
  /** The runner's declared slots (`capabilities.maxConcurrency`). */
  readonly maxConcurrency: number;
  /** Its claimed and running jobs. */
  readonly running: number;
  /** `false`: below `RUNNER_LIMITS_REPORT_MIN_VERSION` and no reading yet. */
  readonly reports: boolean;
  /** The newest reading of each window; empty for an API-key runner or before the first reading. */
  readonly windows: readonly RunnerLimitReadingDto[];
  /** Seven local days, oldest first; empty for an API-key runner. */
  readonly trend: readonly LimitTrendDayDto[];
  /** The policy applied to `windows`; no cap for an API-key runner. */
  readonly cap: LimitCap;
  /** `null` for a subscription runner. */
  readonly spend: RunnerSpendDto | null;
}

export interface LimitsNextResetDto {
  readonly at: string;
  readonly window: LimitWindow;
  readonly runnerId: string;
}

export interface LimitsNowDto {
  /** Sessions the account can run at once now. */
  readonly cap: number;
  readonly source: LimitsNowSource;
  /** Claimed and running jobs of the account. */
  readonly running: number;
  /** Queued jobs held back while the limits rule is what binds; 0 otherwise. */
  readonly held: number;
  readonly nextReset: LimitsNextResetDto | null;
}

export interface LimitPolicyChangeDto {
  readonly at: string;
  /** The caller saved it; the person is never named otherwise. */
  readonly byYou: boolean;
}

export interface AccountLimitPolicyDto {
  /** The rule in force: the stored one, else `DEFAULT_LIMIT_POLICY`. */
  readonly policy: LimitPolicyDto;
  readonly isDefault: boolean;
  /** The compare-and-set token a save sends back. */
  readonly revision: number;
  /** The newest `limit-policy.changed` audit row; `null` when never saved. */
  readonly changed: LimitPolicyChangeDto | null;
}

export interface AccountLimitsDto {
  readonly generatedAt: string;
  readonly timezone: string;
  readonly now: LimitsNowDto;
  /** Subscription runners first, then API-key runners; revoked runners and Actions identities never. */
  readonly runners: readonly LimitsRunnerDto[];
  readonly policy: AccountLimitPolicyDto;
}

/** `PUT …/limit-policy`: the rule (`null` restores the default) and the revision the editor read. */
export interface LimitPolicyWriteInput {
  readonly policy: LimitPolicyDto | null;
  readonly revision: number;
}

export function checkLimitPolicyWrite(body: unknown): InputCheck<LimitPolicyWriteInput> {
  return checked(() => {
    const fields = record(body, ['policy', 'revision']);
    const revision = fields['revision'];
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
      throw new InputError('revision', 'revision must be a non-negative whole number');
    }
    if (!Object.hasOwn(fields, 'policy')) {
      throw new InputError('policy', 'policy is required (null restores the default)');
    }
    if (fields['policy'] === null) {
      return { policy: null, revision };
    }
    const policy = checkLimitPolicy(fields['policy']);
    if (!policy.ok) {
      throw new InputError(`policy.${policy.field}`, policy.detail);
    }
    return { policy: policy.value, revision };
  });
}

/** Days of the trend and of an API-key runner's spend bars. */
export const LIMITS_TREND_DAYS = 7;

const DAY_MS = 86_400_000;

/** The local midnights that start the last `days` days in `timezone`, oldest first, today last (ISO instants). */
export function localDayStartsOf(timezone: string, now: Date, days: number = LIMITS_TREND_DAYS): string[] {
  const today = Math.floor(wallClockOf(now.getTime(), timezone) / DAY_MS) * DAY_MS;
  return Array.from({ length: days }, (_, index) =>
    new Date(instantOfWallClock(today - (days - 1 - index) * DAY_MS, timezone)).toISOString(),
  );
}

/** The local midnight that starts `now`'s month in `timezone`. */
export function localMonthStartOf(timezone: string, now: Date): string {
  const wall = new Date(wallClockOf(now.getTime(), timezone));
  return new Date(
    instantOfWallClock(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), 1), timezone),
  ).toISOString();
}

const hasKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

const isUsd = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

const isFraction = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

export function isRunnerLimitReadingDto(value: unknown): value is RunnerLimitReadingDto {
  return (
    isRecord(value) &&
    isLimitWindow(value['window']) &&
    isLimitStatus(value['status']) &&
    isNullable(value['utilization'], isFraction) &&
    isNullable(value['resetsAt'], isTimestamp) &&
    typeof value['limiting'] === 'boolean' &&
    isTimestamp(value['observedAt'])
  );
}

function isLimitCap(value: unknown): value is LimitCap {
  return (
    isRecord(value) &&
    isNullable(value['cap'], isCount) &&
    (LIMIT_CAP_BASES as readonly unknown[]).includes(value['basis']) &&
    isNullable(value['window'], isLimitWindow) &&
    isNullable(value['until'], isTimestamp)
  );
}

function isTrendDay(value: unknown): value is LimitTrendDayDto {
  return (
    isRecord(value) &&
    isTimestamp(value['from']) &&
    isNullable(value['fiveHour'], isFraction) &&
    isNullable(value['sevenDay'], isFraction) &&
    isNullable(value['worst'], isLimitStatus)
  );
}

function isRunnerSpend(value: unknown): value is RunnerSpendDto {
  return (
    isRecord(value) &&
    isUsd(value['today']) &&
    isUsd(value['week']) &&
    isUsd(value['month']) &&
    Array.isArray(value['days']) &&
    value['days'].every(
      (day: unknown) => isRecord(day) && isTimestamp(day['from']) && isUsd(day['usd']),
    )
  );
}

function isLimitsRunner(value: unknown): value is LimitsRunnerDto {
  return (
    isRecord(value) &&
    isString(value['runnerId']) &&
    isString(value['name']) &&
    (LIMIT_SIGN_INS as readonly unknown[]).includes(value['signIn']) &&
    (LIMITS_RUNNER_PRESENCES as readonly unknown[]).includes(value['presence']) &&
    isNullable(value['pausedUntil'], isTimestamp) &&
    isCount(value['maxConcurrency']) &&
    isCount(value['running']) &&
    typeof value['reports'] === 'boolean' &&
    Array.isArray(value['windows']) &&
    value['windows'].every(isRunnerLimitReadingDto) &&
    Array.isArray(value['trend']) &&
    value['trend'].every(isTrendDay) &&
    isLimitCap(value['cap']) &&
    isNullable(value['spend'], isRunnerSpend)
  );
}

function isLimitsNow(value: unknown): value is LimitsNowDto {
  const reset = isRecord(value) ? value['nextReset'] : undefined;
  return (
    isRecord(value) &&
    isCount(value['cap']) &&
    (LIMITS_NOW_SOURCES as readonly unknown[]).includes(value['source']) &&
    isCount(value['running']) &&
    isCount(value['held']) &&
    (reset === null ||
      (isRecord(reset) &&
        isTimestamp(reset['at']) &&
        isLimitWindow(reset['window']) &&
        isString(reset['runnerId'])))
  );
}

export function isAccountLimitPolicyDto(value: unknown): value is AccountLimitPolicyDto {
  const changed = isRecord(value) ? value['changed'] : undefined;
  return (
    isRecord(value) &&
    checkLimitPolicy(value['policy']).ok &&
    typeof value['isDefault'] === 'boolean' &&
    isCount(value['revision']) &&
    (changed === null ||
      (isRecord(changed) && isTimestamp(changed['at']) && typeof changed['byYou'] === 'boolean'))
  );
}

export function isAccountLimitsDto(value: unknown): value is AccountLimitsDto {
  return (
    isRecord(value) &&
    hasKeys(value, ['generatedAt', 'timezone', 'now', 'runners', 'policy']) &&
    isTimestamp(value['generatedAt']) &&
    isString(value['timezone']) &&
    isLimitsNow(value['now']) &&
    Array.isArray(value['runners']) &&
    value['runners'].every(isLimitsRunner) &&
    isAccountLimitPolicyDto(value['policy'])
  );
}
