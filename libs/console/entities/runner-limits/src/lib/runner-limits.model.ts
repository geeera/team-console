import {
  isLimitReadingValid,
  limitPercentOf,
  type AccountLimitsDto,
  type LimitStatus,
  type LimitsNowSource,
  type LimitsRunnerDto,
  type LimitTrendDayDto,
  type LimitWindow,
  type RunnerLimitReadingDto,
} from '@shared/contracts';

/**
 * A window row's state (UX §5.3): a reported percentage (`known`, `warning`, `rejected`), the limiting window's status
 * with no percentage (`status-only`), a window Claude says nothing about while another one limits (`not-limiting`), no
 * reading yet (`unknown`), or a reading from before its reset (`stale`).
 */
export type LimitWindowState =
  'known' | 'warning' | 'rejected' | 'status-only' | 'not-limiting' | 'unknown' | 'stale';

export type LimitTone = 'accent' | 'warning' | 'danger';

export interface LimitWindowRow {
  readonly window: LimitWindow;
  readonly state: LimitWindowState;
  /** Whole percent, rounded down; only a reported one, never estimated. Above 100 stays as reported. */
  readonly percent: number | null;
  /** The reported status while the reading is valid. */
  readonly status: LimitStatus | null;
  /** The next reset of a valid reading; the passed reset of a stale one. */
  readonly resetsAt: string | null;
  readonly observedAt: string | null;
  /** The meter's fill; `null` draws the dashed «amount unknown» track. */
  readonly tone: LimitTone | null;
}

/** What a runner card shows under its head: windows, the API-key spend, or the update note. */
export type LimitCardKind = 'windows' | 'api-key' | 'below-version';

/** Windows a subscription card always lists, reading or not. */
const ALWAYS_SHOWN: readonly LimitWindow[] = ['five_hour', 'seven_day'];
/** The rest appear only when the runner reported them, in this order. */
const SOMETIMES_SHOWN: readonly LimitWindow[] = [
  'seven_day_opus',
  'seven_day_sonnet',
  'seven_day_overage_included',
  'overage',
];
/** Above this a valid reading's card says the runner was idle and the plan may be busier (UX §5.3). */
export const LIMITS_IDLE_AFTER_MS = 60 * 60 * 1000;

export function limitCardKindOf(runner: LimitsRunnerDto): LimitCardKind {
  if (runner.signIn === 'api_key') {
    return 'api-key';
  }
  return runner.reports ? 'windows' : 'below-version';
}

function toneOf(status: LimitStatus): LimitTone {
  if (status === 'rejected') {
    return 'danger';
  }
  return status === 'allowed_warning' ? 'warning' : 'accent';
}

/** One window's row from its newest reading (`undefined` when none), judged at `now`. */
export function windowStateOf(
  window: LimitWindow,
  reading: RunnerLimitReadingDto | undefined,
  hasAnyReading: boolean,
  now: Date,
): LimitWindowRow {
  const empty = { window, percent: null, status: null, resetsAt: null, observedAt: null, tone: null };
  if (reading === undefined) {
    return { ...empty, state: hasAnyReading ? 'not-limiting' : 'unknown' };
  }
  if (!isLimitReadingValid(reading, now)) {
    return { ...empty, state: 'stale', resetsAt: reading.resetsAt, observedAt: reading.observedAt };
  }
  const base = { window, status: reading.status, resetsAt: reading.resetsAt, observedAt: reading.observedAt };
  if (reading.utilization !== null) {
    const state: LimitWindowState =
      reading.status === 'rejected' ? 'rejected' : reading.status === 'allowed_warning' ? 'warning' : 'known';
    return { ...base, state, percent: limitPercentOf(reading.utilization), tone: toneOf(reading.status) };
  }
  if (reading.limiting) {
    return { ...base, state: 'status-only', percent: null, tone: null };
  }
  return { ...base, state: 'not-limiting', percent: null, status: null, tone: null };
}

/** A subscription card's rows: 5 hours and the week always, the other windows only when reported. */
export function windowRowsOf(runner: LimitsRunnerDto, now: Date): readonly LimitWindowRow[] {
  const byWindow = new Map(runner.windows.map((reading) => [reading.window, reading]));
  const hasAnyReading = runner.windows.length > 0;
  const shown = [...ALWAYS_SHOWN, ...SOMETIMES_SHOWN.filter((window) => byWindow.has(window))];
  return shown.map((window) => windowStateOf(window, byWindow.get(window), hasAnyReading, now));
}

/** The card's edge: danger when a window is exhausted, warning when one is near its limit. */
export function cardToneOf(rows: readonly LimitWindowRow[]): 'warning' | 'danger' | null {
  if (rows.some((row) => row.status === 'rejected')) {
    return 'danger';
  }
  return rows.some((row) => row.status === 'allowed_warning') ? 'warning' : null;
}

/**
 * When the runner last reported, if that was over an hour ago and its readings still stand: the plan may be busier
 * than shown, since the subscription can be used elsewhere. `null` otherwise.
 */
export function idleSinceOf(rows: readonly LimitWindowRow[], now: Date): string | null {
  const valid = rows.filter((row) => row.observedAt !== null && row.state !== 'stale');
  if (valid.length === 0) {
    return null;
  }
  const newest = valid
    .map((row) => row.observedAt ?? '')
    .reduce((latest, at) => (at > latest ? at : latest), '');
  return now.getTime() - Date.parse(newest) > LIMITS_IDLE_AFTER_MS ? newest : null;
}

/** The newest reading's time, for «Данные: 12 мин назад»; `null` with none. */
export function dataAgeOf(runner: LimitsRunnerDto): string | null {
  return runner.windows.reduce<string | null>(
    (latest, reading) => (latest === null || reading.observedAt > latest ? reading.observedAt : latest),
    null,
  );
}

/** How many sessions the runner takes now, and why none (UX §5.6). */
export type RunnerTakes =
  | { readonly kind: 'nothing'; readonly why: 'offline' | 'paused' }
  | { readonly kind: 'up-to'; readonly sessions: number; readonly running: number };

export function runnerTakesOf(runner: LimitsRunnerDto): RunnerTakes {
  if (runner.presence !== 'online') {
    return { kind: 'nothing', why: runner.presence };
  }
  const sessions =
    runner.cap.cap === null ? runner.maxConcurrency : Math.min(runner.cap.cap, runner.maxConcurrency);
  return { kind: 'up-to', sessions, running: runner.running };
}

export interface LimitsHero {
  readonly cap: number;
  /** The account can start nothing now: the tile says «ждать сброса». */
  readonly isWait: boolean;
  readonly source: LimitsNowSource;
  readonly running: number;
  readonly held: number;
  readonly nextReset: { readonly at: string; readonly window: LimitWindow; readonly runner: string } | null;
}

export function heroOf(limits: AccountLimitsDto): LimitsHero {
  const { now } = limits;
  const resetRunner =
    now.nextReset === null
      ? undefined
      : limits.runners.find((runner) => runner.runnerId === now.nextReset?.runnerId);
  return {
    cap: now.cap,
    isWait: now.cap === 0 && now.source === 'policy',
    source: now.source,
    running: now.running,
    held: now.held,
    nextReset:
      now.nextReset === null
        ? null
        : { at: now.nextReset.at, window: now.nextReset.window, runner: resetRunner?.name ?? '' },
  };
}

export interface TrendRow {
  readonly from: string;
  /** Whole percent of the day's peak; `null` is a gap, never a zero. */
  readonly fiveHour: number | null;
  readonly sevenDay: number | null;
  readonly worst: LimitStatus | null;
}

export interface TrendTable {
  readonly rows: readonly TrendRow[];
  /** Some day has a percentage: the chart draws; otherwise «За неделю данных о процентах нет». */
  readonly hasPercent: boolean;
  /** Some day has a status but no percentage: the status strip shows. */
  readonly hasStatusOnly: boolean;
  /** The 5-hour window's highest day, for the one-sentence summary. */
  readonly peak: { readonly percent: number; readonly from: string } | null;
  /** The weekly window's first and last known values. */
  readonly week: { readonly from: number; readonly to: number } | null;
}

export function trendTableOf(days: readonly LimitTrendDayDto[]): TrendTable {
  const rows = days.map((day) => ({
    from: day.from,
    fiveHour: day.fiveHour === null ? null : limitPercentOf(day.fiveHour),
    sevenDay: day.sevenDay === null ? null : limitPercentOf(day.sevenDay),
    worst: day.worst,
  }));
  const peak = rows.reduce<TrendTable['peak']>(
    (best, row) =>
      row.fiveHour !== null && (best === null || row.fiveHour > best.percent)
        ? { percent: row.fiveHour, from: row.from }
        : best,
    null,
  );
  const weekly = rows.flatMap((row) => (row.sevenDay === null ? [] : [row.sevenDay]));
  const first = weekly[0];
  const last = weekly[weekly.length - 1];
  return {
    rows,
    hasPercent: rows.some((row) => row.fiveHour !== null || row.sevenDay !== null),
    hasStatusOnly: rows.some((row) => row.worst !== null && row.fiveHour === null && row.sevenDay === null),
    peak,
    week: first === undefined || last === undefined ? null : { from: first, to: last },
  };
}

/** How a reset time reads (UX §5.2): today «в 18:00», within six days «пн в 09:00», later «12 дек в 09:00». */
export type ResetWording = 'today' | 'weekday' | 'date';

const SIX_DAYS_MS = 6 * 24 * 60 * 60 * 1000;

export function resetWordingOf(at: string, now: Date): ResetWording {
  const reset = new Date(at);
  if (reset.toDateString() === now.toDateString()) {
    return 'today';
  }
  return reset.getTime() - now.getTime() <= SIX_DAYS_MS ? 'weekday' : 'date';
}

/**
 * The one window Settings › Runners names on a subscription runner's card (UX §1): the busiest reported percentage,
 * else the limiting window's status; `null` with nothing valid to say. API-key runners get no line.
 */
export function runnerLimitLineOf(runner: LimitsRunnerDto, now: Date): LimitWindowRow | null {
  if (limitCardKindOf(runner) !== 'windows') {
    return null;
  }
  const rows = windowRowsOf(runner, now);
  const known = rows
    .filter((row) => row.percent !== null)
    .reduce<LimitWindowRow | null>(
      (best, row) => (best === null || (row.percent ?? 0) > (best.percent ?? 0) ? row : best),
      null,
    );
  return known ?? rows.find((row) => row.state === 'status-only') ?? null;
}
