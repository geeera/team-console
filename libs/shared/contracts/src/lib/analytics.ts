import { isUlid } from './account';
import { isCount, isNullable, isString, isTimestamp } from './guards';
import { isJobState, type JobState } from './job';
import { COST_STAGES, type CostStage } from './project-cost';
import { isValidSlug } from './project-slug';
import { isTimezone } from './schedule';
import { ACCESS_SOURCES, type AccessSource } from './team-config';
import { InputError, checked, isRecord, type InputCheck } from './tracker/inputs';
import { ITEM_KINDS, type ItemKind } from './tracker/item-kinds';
import { ITEM_TIERS, type ItemTier } from './tracker/vocabulary';

/**
 * The analytics read model (#783 S2, #1162): metrics M1–M7 of the #783 spec over one project or every project the
 * caller sees. Instants are ISO UTC; a bucket is `[from, to)` between two local midnights of the request's `tz`.
 * Money and runner names are the account owner's alone: the Worker leaves them `null` for anyone else
 * (`costVisible: false`), never the console.
 */

export const ANALYTICS_RANGES = ['7d', '30d', '90d', 'sprint'] as const;
export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];
export const isAnalyticsRange = (value: unknown): value is AnalyticsRange =>
  (ANALYTICS_RANGES as readonly unknown[]).includes(value);

/**
 * What a drill-down lists: merged PRs, done items with their stages, judged PRs, QA-judged PRs, PRs by cost, the
 * jobs that left the queue (#1228), longest wait first, the jobs that ended one way (`outcomes`, #1242), and the jobs a
 * runner ran in one weekday × hour of its load strip (`load`, #1242).
 */
export const ANALYTICS_METRICS = [
  'merged',
  'lead-time',
  'rework',
  'first-pass-qa',
  'cost',
  'jobs',
  'outcomes',
  'load',
] as const;
export type AnalyticsMetric = (typeof ANALYTICS_METRICS)[number];
export const isAnalyticsMetric = (value: unknown): value is AnalyticsMetric =>
  (ANALYTICS_METRICS as readonly unknown[]).includes(value);

/** The chart families of the team graph: building, checks, planning and the queue, everything else. */
export const ANALYTICS_FAMILIES = ['build', 'check', 'plan', 'other'] as const;
export type AnalyticsFamily = (typeof ANALYTICS_FAMILIES)[number];

export const ANALYTICS_GATE_ROLES = ['qa', 'reviewer', 'security'] as const;
export type AnalyticsGateRole = (typeof ANALYTICS_GATE_ROLES)[number];

export const ANALYTICS_OUTCOMES = ['finished', 'failed', 'lost', 'cancelled'] as const;
export type AnalyticsOutcome = (typeof ANALYTICS_OUTCOMES)[number];
export const isAnalyticsOutcome = (value: unknown): value is AnalyticsOutcome =>
  (ANALYTICS_OUTCOMES as readonly unknown[]).includes(value);

/** Days per bucket: one for `7d` and a sprint, six for `30d` and `90d` (equal spans, no partial week). */
export const ANALYTICS_RANGE_DAYS: Readonly<Record<Exclude<AnalyticsRange, 'sprint'>, number>> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
};
/** A sprint longer than this is read over its last 90 days. */
export const ANALYTICS_SPRINT_DAYS_MAX = 90;
/** Under two weeks of history no delta is shown («мало данных для сравнения»). */
export const ANALYTICS_SHORT_HISTORY_DAYS = 14;
export const ANALYTICS_TOP_ITEMS = 5;
export const ANALYTICS_ROWS_LIMIT_MAX = 50;
/** The drill-down's cursor is an offset into at most this many rows. */
export const ANALYTICS_ROWS_OFFSET_MAX = 10_000;
/** Rounds of `changes-requested` before the merge: 0, 1, 2, 3 or more. */
export const ANALYTICS_ROUNDS_BUCKETS = 4;
/**
 * Done items read per sprint the throughput chart shows beyond the period's own (#1242): a sprint's drill-down past it
 * lists its newest done items and says it has more (`truncated`), while its column still counts every one.
 */
export const ANALYTICS_SPRINT_ITEMS_MAX = 200;

export interface AnalyticsBucketDto {
  readonly from: string;
  readonly to: string;
}

/**
 * A headline number with the same number over the previous period of equal length. `previous` and `delta`
 * (`value − previous`) are `null` when the history does not cover the previous period, or either side is unknown.
 */
export interface AnalyticsKpiDto {
  readonly value: number | null;
  readonly previous: number | null;
  readonly delta: number | null;
  /** One value per bucket, `null` where the bucket has nothing to measure. */
  readonly spark: readonly (number | null)[];
}

export interface AnalyticsProjectDto {
  readonly slug: string;
  readonly name: string;
  readonly tracker: 'console' | 'github';
  /** `subscription`: its money is the CLI's API-equivalent, not a bill («по ценам API · подписка»). */
  readonly accessSource: AccessSource;
}

export interface AnalyticsRankDto {
  readonly key: string;
  readonly value: number;
  /** Of the ranked total, 0–1. */
  readonly share: number;
  /** Jobs behind a money row; PRs behind a rate row. */
  readonly count: number;
}

export interface AnalyticsStageHoursDto {
  /** Approved → in progress. */
  readonly wait: number;
  /** In progress → PR opened. */
  readonly build: number;
  /** PR opened → merged (review and rework). */
  readonly review: number;
}

/** The console run behind a row (#1228): what the run view opens. */
export interface AnalyticsRunRefDto {
  /** The run's ULID (`payload.run` of its steps and children). */
  readonly id: string;
  /** The project's run on now, or while idle its last one: the run the run view shows today. */
  readonly isLatest: boolean;
}

/** A job of the `jobs` drill-down (#1228): who ran, how it ended, how long it waited and ran. */
export interface AnalyticsJobRowDto {
  readonly id: string;
  readonly role: string;
  readonly state: JobState;
  /** From queued to started. */
  readonly queueMinutes: number;
  /** From started to its end; `null` while it runs. */
  readonly runMinutes: number | null;
}

/** A cell of a runner's load strip (#1242): its positional key, the local weekday (0 = Monday) and the hour. */
export interface AnalyticsLoadSlotDto {
  readonly runner: string;
  readonly day: number;
  readonly hour: number;
}

/** One row behind a number: a done item with its stages, a merged PR with its rounds and cost, or a job. */
export interface AnalyticsRowDto {
  readonly project: string;
  readonly kind: 'item' | 'pr' | 'job';
  /** `TC-12` for an item of the console tracker, else `#<pr>`; empty for a job tied to neither. */
  readonly key: string;
  readonly itemNumber: number | null;
  readonly prNumber: number | null;
  readonly title: string;
  readonly itemKind: ItemKind | null;
  readonly tier: ItemTier | null;
  /**
   * The developer's model (the item's last `task` job), or a job row's own; `null` when no console job built it. A
   * member reads it too, on PR and job rows alike: a model is no money (#1242).
   */
  readonly model: string | null;
  /** Review rounds that ended `changes-requested`; `null` before any verdict. */
  readonly rounds: number | null;
  readonly firstQaApproved: boolean | null;
  /** Every job tied to it, in USD; `null` for a caller who may not see money, or when no job reported one. */
  readonly cost: number | null;
  /** Its ended jobs without a reported cost (#1562): `cost` is then a floor; 0 for a caller who may not see money. */
  readonly costMissing: number;
  readonly stageHours: AnalyticsStageHoursDto | null;
  /** When the row counts: a PR's merge, an item's done, a job's queueing. */
  readonly mergedAt: string;
  /** The console run that built it (an item's or PR's developer job, a review, the job itself); `null` outside a run. */
  readonly run: AnalyticsRunRefDto | null;
  /** A job row's own facts; `null` for an item or a PR. */
  readonly job: AnalyticsJobRowDto | null;
}

export interface AnalyticsLeadBucketDto {
  readonly waitHours: number | null;
  readonly buildHours: number | null;
  readonly reviewHours: number | null;
  readonly items: number;
}

export interface AnalyticsSprintDto {
  readonly project: string;
  readonly number: number;
  readonly title: string;
  readonly from: string;
  readonly to: string | null;
  readonly isCurrent: boolean;
  readonly done: number;
  /** Items moved on to a later sprint, plus the ones a closed sprint left open. */
  readonly carried: number;
  readonly byKind: Readonly<Record<'feature' | 'bug' | 'chore' | 'finding' | 'other', number>>;
}

export interface AnalyticsDeliveryDto {
  readonly leadTime: readonly AnalyticsLeadBucketDto[];
  readonly medianHours: number | null;
  readonly p85Hours: number | null;
  readonly sprints: readonly AnalyticsSprintDto[];
}

/** A stage of the tasks' work (#1562); `value` counts the reported costs alone. */
export interface AnalyticsStageSpendDto extends AnalyticsRankDto {
  readonly key: CostStage;
  /** Its ended jobs without a reported cost: `value` is then a floor, or unknown at 0. */
  readonly missing: number;
}

export interface AnalyticsCostDto {
  /** USD per family, one entry per bucket. */
  readonly byFamily: readonly Readonly<Record<AnalyticsFamily, number>>[];
  readonly families: readonly AnalyticsRankDto[];
  readonly byModel: readonly AnalyticsRankDto[];
  readonly byProject: readonly AnalyticsRankDto[];
  /** The spend tied to a task or PR, dearest stage first; `sharedUsd` is the rest. */
  readonly byStage: readonly AnalyticsStageSpendDto[];
  /** The period's ended jobs without a reported cost (#1562): every sum here is then a floor. */
  readonly missingJobs: number;
  /** The period's merged PRs with such a job. */
  readonly partialPrs: number;
  /** Jobs tied to no item or PR («общие расходы»): slots, chat, audits, orchestrate steps. */
  readonly sharedUsd: number;
  /** Median cost per merged PR. */
  readonly costPerItem: AnalyticsKpiDto;
  readonly topItems: readonly AnalyticsRowDto[];
}

export interface AnalyticsRatePointDto {
  readonly rate: number | null;
  readonly prs: number;
}

export interface AnalyticsQualityDto {
  /** The first verdict in scope (#1102); `null` without any, and every rate is then `null`. */
  readonly since: string | null;
  readonly rework: readonly AnalyticsRatePointDto[];
  /** Share of the period's judged PRs each gate sent back at least once. */
  readonly reworkByRole: Readonly<Record<AnalyticsGateRole, number | null>>;
  readonly firstPassQa: AnalyticsKpiDto;
  readonly firstPassByModel: readonly AnalyticsRankDto[];
  /** Judged PRs by rounds of `changes-requested`: 0, 1, 2, 3+. */
  readonly rounds: readonly number[];
}

export interface AnalyticsQueuePointDto {
  readonly medianMinutes: number | null;
  readonly p90Minutes: number | null;
  readonly jobs: number;
}

export interface AnalyticsRunnerLoadDto {
  /** Positional (`r1`, `r2`, … busiest first): never the runner's id. */
  readonly key: string;
  /** The owner's alone; `null` for anyone else. */
  readonly name: string | null;
  /** Busy minutes per local hour, averaged over the period: 7 rows Monday first × 24 hours. */
  readonly busyMinutes: readonly (readonly number[])[];
  readonly peak: number;
}

export interface AnalyticsCapacityDto {
  readonly queue: readonly AnalyticsQueuePointDto[];
  readonly queueMedianMinutes: AnalyticsKpiDto;
  readonly queueP90Minutes: number | null;
  readonly outcomes: Readonly<Record<AnalyticsOutcome, number>>;
  readonly runners: readonly AnalyticsRunnerLoadDto[];
  /** Most jobs running at once across the scope. */
  readonly peak: number;
  /**
   * How many jobs may run at once (#1228): the entitled `maxConcurrency` of the scope's account, summed when the scope
   * spans several; `null` with no project. The peak reads «из N» against it.
   */
  readonly limit: number | null;
}

export interface AnalyticsPeriodDto {
  readonly from: string;
  readonly to: string;
  readonly previousFrom: string;
  readonly bucketDays: number;
  readonly sprint: { readonly number: number; readonly title: string } | null;
}

export interface AnalyticsDto {
  readonly generatedAt: string;
  readonly range: AnalyticsRange;
  readonly timezone: string;
  readonly scope: { readonly project: string | null };
  readonly period: AnalyticsPeriodDto;
  readonly buckets: readonly AnalyticsBucketDto[];
  readonly projects: readonly AnalyticsProjectDto[];
  /** Whose money the totals add up: one source, `mixed` («включая эквивалент подписки»), or `null` with no project. */
  readonly accessSources: AccessSource | 'mixed' | null;
  /** The scope's first job; `null` with none. */
  readonly historyFrom: string | null;
  readonly shortHistory: boolean;
  readonly costVisible: boolean;
  readonly kpis: {
    readonly spend: AnalyticsKpiDto | null;
    readonly merged: AnalyticsKpiDto;
    /** `null` without a project on the console tracker. */
    readonly leadTimeHours: AnalyticsKpiDto | null;
    readonly rework: AnalyticsKpiDto;
  };
  /** `null` without a project on the console tracker («Доступно для проектов на трекере консоли»). */
  readonly delivery: AnalyticsDeliveryDto | null;
  /** `null` for a caller who may not see money. */
  readonly cost: AnalyticsCostDto | null;
  readonly quality: AnalyticsQualityDto;
  readonly capacity: AnalyticsCapacityDto;
}

export interface AnalyticsItemsDto {
  readonly metric: AnalyticsMetric;
  readonly bucket: number | null;
  /** The sprint asked for (its done items, `lead-time` only); `null` for the period or a bucket. */
  readonly sprint: number | null;
  /** The outcome asked for (`outcomes` only). */
  readonly outcome: AnalyticsOutcome | null;
  /** The load strip's cell asked for (`load` only). */
  readonly slot: AnalyticsLoadSlotDto | null;
  /** The sprint's read stopped at `ANALYTICS_SPRINT_ITEMS_MAX` (#1242): its oldest done items are not listed. */
  readonly truncated: boolean;
  readonly costVisible: boolean;
  readonly rows: readonly AnalyticsRowDto[];
  /** The `after` of the next page, or `null` on the last. */
  readonly next: string | null;
}

/** The query both routes share; `project` is `null` for every project the caller sees. */
export interface AnalyticsQuery {
  readonly project: string | null;
  readonly range: AnalyticsRange;
  readonly timezone: string;
}

export interface AnalyticsItemsQuery extends AnalyticsQuery {
  readonly metric: AnalyticsMetric;
  readonly bucket: number | null;
  /** A sprint column of «Влито по спринтам» (#1228): needs `project` and `metric=lead-time`, never with `bucket`. */
  readonly sprint: number | null;
  /** How the jobs ended (#1242): with `metric=outcomes` only, and always with it. */
  readonly outcome: AnalyticsOutcome | null;
  /** A load strip's cell (#1242): with `metric=load` only, always with it, never with `bucket`. */
  readonly slot: AnalyticsLoadSlotDto | null;
  readonly offset: number;
  readonly limit: number;
}

const DECIMAL = /^(0|[1-9][0-9]{0,5})$/;
/** A runner's positional key as the load strips name it: `r1`, `r2`, … (never a runner id). */
const RUNNER_KEY = /^r[1-9][0-9]{0,3}$/;
const WEEKDAYS = 7;
const HOURS = 24;

function analyticsQueryOf(query: (name: string) => string | undefined): AnalyticsQuery {
  const project = query('project') ?? null;
  if (project !== null && !isValidSlug(project)) {
    throw new InputError('project', 'project must be a project slug');
  }
  const range = query('range') ?? '30d';
  if (!isAnalyticsRange(range)) {
    throw new InputError('range', `range must be one of ${ANALYTICS_RANGES.join(', ')}`);
  }
  if (range === 'sprint' && project === null) {
    throw new InputError('range', 'range=sprint needs a project');
  }
  // Never defaulted silently past a bad value: an absent `tz` is UTC, an unknown one is refused.
  const timezone = query('tz') ?? 'UTC';
  if (!isTimezone(timezone)) {
    throw new InputError('tz', 'tz must be an IANA time zone such as Europe/Kyiv');
  }
  return { project, range, timezone };
}

function boundedInteger(field: string, raw: string | undefined, fallback: number, max: number): number {
  if (raw === undefined) {
    return fallback;
  }
  const value = DECIMAL.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(value) || value > max) {
    throw new InputError(field, `${field} must be an integer from 0 to ${String(max)}`);
  }
  return value;
}

/** `GET /api/v1/analytics`'s query (422 `analytics-invalid` with `field`). */
export function checkAnalyticsQuery(query: (name: string) => string | undefined): InputCheck<AnalyticsQuery> {
  return checked(() => analyticsQueryOf(query));
}

/** `GET /api/v1/analytics/items`'s query; whether `bucket` names an existing bucket is the route's to judge. */
export function checkAnalyticsItemsQuery(
  query: (name: string) => string | undefined,
): InputCheck<AnalyticsItemsQuery> {
  return checked(() => {
    const base = analyticsQueryOf(query);
    const metric = query('metric');
    if (!isAnalyticsMetric(metric)) {
      throw new InputError('metric', `metric must be one of ${ANALYTICS_METRICS.join(', ')}`);
    }
    const rawBucket = query('bucket');
    const bucket = rawBucket === undefined ? null : boundedInteger('bucket', rawBucket, 0, 999);
    const rawSprint = query('sprint');
    const sprint = rawSprint === undefined ? null : boundedInteger('sprint', rawSprint, 0, 999_999);
    if (sprint !== null) {
      // A sprint number names a sprint of one project, and its columns count done items.
      if (base.project === null) {
        throw new InputError('sprint', 'sprint needs a project');
      }
      if (metric !== 'lead-time' || bucket !== null) {
        throw new InputError('sprint', 'sprint goes with metric=lead-time and no bucket');
      }
    }
    const outcome = outcomeOf(metric, query('outcome'));
    const slot = slotOf(metric, query);
    if (slot !== null && bucket !== null) {
      throw new InputError('bucket', 'a load cell is the whole period: no bucket');
    }
    const offset = boundedInteger('after', query('after'), 0, ANALYTICS_ROWS_OFFSET_MAX);
    const limit = boundedInteger('limit', query('limit'), ANALYTICS_ROWS_LIMIT_MAX, ANALYTICS_ROWS_LIMIT_MAX);
    if (limit < 1) {
      throw new InputError('limit', `limit must be from 1 to ${String(ANALYTICS_ROWS_LIMIT_MAX)}`);
    }
    return { ...base, metric, bucket, sprint, outcome, slot, offset, limit };
  });
}

function outcomeOf(metric: AnalyticsMetric, raw: string | undefined): AnalyticsOutcome | null {
  if (metric !== 'outcomes') {
    if (raw !== undefined) {
      throw new InputError('outcome', 'outcome goes with metric=outcomes');
    }
    return null;
  }
  if (!isAnalyticsOutcome(raw)) {
    throw new InputError('outcome', `outcome must be one of ${ANALYTICS_OUTCOMES.join(', ')}`);
  }
  return raw;
}

function slotOf(
  metric: AnalyticsMetric,
  query: (name: string) => string | undefined,
): AnalyticsLoadSlotDto | null {
  const runner = query('runner');
  const rawDay = query('day');
  const rawHour = query('hour');
  if (metric !== 'load') {
    const stray = (['runner', 'day', 'hour'] as const).find((field) => query(field) !== undefined);
    if (stray !== undefined) {
      throw new InputError(stray, `${stray} goes with metric=load`);
    }
    return null;
  }
  if (runner === undefined || !RUNNER_KEY.test(runner)) {
    throw new InputError('runner', 'runner must be a load strip key such as r1');
  }
  if (rawDay === undefined) {
    throw new InputError('day', 'day is required with metric=load');
  }
  if (rawHour === undefined) {
    throw new InputError('hour', 'hour is required with metric=load');
  }
  const day = boundedInteger('day', rawDay, 0, WEEKDAYS - 1);
  const hour = boundedInteger('hour', rawHour, 0, HOURS - 1);
  return { runner, day, hour };
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const isNumberOrNull = (value: unknown): value is number | null => isNullable(value, isFiniteNumber);
const listOf =
  <T>(is: (value: unknown) => value is T) =>
  (value: unknown): value is T[] =>
    Array.isArray(value) && value.every(is);

function isKpi(value: unknown): value is AnalyticsKpiDto {
  return (
    isRecord(value) &&
    isNumberOrNull(value['value']) &&
    isNumberOrNull(value['previous']) &&
    isNumberOrNull(value['delta']) &&
    listOf(isNumberOrNull)(value['spark'])
  );
}

function isBucket(value: unknown): value is AnalyticsBucketDto {
  return isRecord(value) && isTimestamp(value['from']) && isTimestamp(value['to']);
}

function isRank(value: unknown): value is AnalyticsRankDto {
  return (
    isRecord(value) &&
    isString(value['key']) &&
    isFiniteNumber(value['value']) &&
    isFiniteNumber(value['share']) &&
    isCount(value['count'])
  );
}

function isStageHours(value: unknown): value is AnalyticsStageHoursDto {
  return (
    isRecord(value) &&
    isFiniteNumber(value['wait']) &&
    isFiniteNumber(value['build']) &&
    isFiniteNumber(value['review'])
  );
}

function isRunRef(value: unknown): value is AnalyticsRunRefDto {
  return isRecord(value) && isUlid(value['id']) && typeof value['isLatest'] === 'boolean';
}

function isJobRow(value: unknown): value is AnalyticsJobRowDto {
  return (
    isRecord(value) &&
    isUlid(value['id']) &&
    isString(value['role']) &&
    isJobState(value['state']) &&
    isFiniteNumber(value['queueMinutes']) &&
    isNumberOrNull(value['runMinutes'])
  );
}

export function isAnalyticsRowDto(value: unknown): value is AnalyticsRowDto {
  return (
    isRecord(value) &&
    isString(value['project']) &&
    (value['kind'] === 'item' || value['kind'] === 'pr' || value['kind'] === 'job') &&
    isString(value['key']) &&
    isNullable(value['itemNumber'], isCount) &&
    isNullable(value['prNumber'], isCount) &&
    isString(value['title']) &&
    (value['itemKind'] === null || (ITEM_KINDS as readonly unknown[]).includes(value['itemKind'])) &&
    (value['tier'] === null || (ITEM_TIERS as readonly unknown[]).includes(value['tier'])) &&
    isNullable(value['model'], isString) &&
    isNullable(value['rounds'], isCount) &&
    (value['firstQaApproved'] === null || typeof value['firstQaApproved'] === 'boolean') &&
    isNumberOrNull(value['cost']) &&
    isCount(value['costMissing']) &&
    isNullable(value['stageHours'], isStageHours) &&
    isTimestamp(value['mergedAt']) &&
    isNullable(value['run'], isRunRef) &&
    isNullable(value['job'], isJobRow) &&
    (value['kind'] === 'job') === (value['job'] !== null)
  );
}

function isProject(value: unknown): value is AnalyticsProjectDto {
  return (
    isRecord(value) &&
    isString(value['slug']) &&
    isString(value['name']) &&
    (value['tracker'] === 'console' || value['tracker'] === 'github') &&
    (ACCESS_SOURCES as readonly unknown[]).includes(value['accessSource'])
  );
}

function isSprint(value: unknown): value is AnalyticsSprintDto {
  const byKind = isRecord(value) ? value['byKind'] : undefined;
  return (
    isRecord(value) &&
    isString(value['project']) &&
    isCount(value['number']) &&
    isString(value['title']) &&
    isTimestamp(value['from']) &&
    isNullable(value['to'], isTimestamp) &&
    typeof value['isCurrent'] === 'boolean' &&
    isCount(value['done']) &&
    isCount(value['carried']) &&
    isRecord(byKind) &&
    ['feature', 'bug', 'chore', 'finding', 'other'].every((kind) => isCount(byKind[kind]))
  );
}

function isDelivery(value: unknown): value is AnalyticsDeliveryDto {
  return (
    isRecord(value) &&
    listOf(
      (point: unknown): point is AnalyticsLeadBucketDto =>
        isRecord(point) &&
        isNumberOrNull(point['waitHours']) &&
        isNumberOrNull(point['buildHours']) &&
        isNumberOrNull(point['reviewHours']) &&
        isCount(point['items']),
    )(value['leadTime']) &&
    isNumberOrNull(value['medianHours']) &&
    isNumberOrNull(value['p85Hours']) &&
    listOf(isSprint)(value['sprints'])
  );
}

function isStageSpend(value: unknown): value is AnalyticsStageSpendDto {
  return (
    isRecord(value) &&
    isRank(value) &&
    (COST_STAGES as readonly unknown[]).includes(value['key']) &&
    isCount(value['missing'])
  );
}

function isCost(value: unknown): value is AnalyticsCostDto {
  return (
    isRecord(value) &&
    listOf(
      (bucket: unknown): bucket is Record<AnalyticsFamily, number> =>
        isRecord(bucket) && ANALYTICS_FAMILIES.every((family) => isFiniteNumber(bucket[family])),
    )(value['byFamily']) &&
    listOf(isRank)(value['families']) &&
    listOf(isRank)(value['byModel']) &&
    listOf(isRank)(value['byProject']) &&
    listOf(isStageSpend)(value['byStage']) &&
    isCount(value['missingJobs']) &&
    isCount(value['partialPrs']) &&
    isFiniteNumber(value['sharedUsd']) &&
    isKpi(value['costPerItem']) &&
    listOf(isAnalyticsRowDto)(value['topItems'])
  );
}

function isQuality(value: unknown): value is AnalyticsQualityDto {
  const byRole = isRecord(value) ? value['reworkByRole'] : undefined;
  return (
    isRecord(value) &&
    isNullable(value['since'], isTimestamp) &&
    listOf(
      (point: unknown): point is AnalyticsRatePointDto =>
        isRecord(point) && isNumberOrNull(point['rate']) && isCount(point['prs']),
    )(value['rework']) &&
    isRecord(byRole) &&
    ANALYTICS_GATE_ROLES.every((role) => isNumberOrNull(byRole[role])) &&
    isKpi(value['firstPassQa']) &&
    listOf(isRank)(value['firstPassByModel']) &&
    listOf(isCount)(value['rounds'])
  );
}

function isCapacity(value: unknown): value is AnalyticsCapacityDto {
  const outcomes = isRecord(value) ? value['outcomes'] : undefined;
  return (
    isRecord(value) &&
    listOf(
      (point: unknown): point is AnalyticsQueuePointDto =>
        isRecord(point) &&
        isNumberOrNull(point['medianMinutes']) &&
        isNumberOrNull(point['p90Minutes']) &&
        isCount(point['jobs']),
    )(value['queue']) &&
    isKpi(value['queueMedianMinutes']) &&
    isNumberOrNull(value['queueP90Minutes']) &&
    isRecord(outcomes) &&
    ANALYTICS_OUTCOMES.every((outcome) => isCount(outcomes[outcome])) &&
    listOf(
      (runner: unknown): runner is AnalyticsRunnerLoadDto =>
        isRecord(runner) &&
        isString(runner['key']) &&
        isNullable(runner['name'], isString) &&
        listOf(listOf(isFiniteNumber))(runner['busyMinutes']) &&
        isCount(runner['peak']),
    )(value['runners']) &&
    isCount(value['peak']) &&
    isNullable(value['limit'], isCount)
  );
}

export function isAnalyticsDto(value: unknown): value is AnalyticsDto {
  if (!isRecord(value)) {
    return false;
  }
  const { scope, period, kpis } = value;
  const sprint = isRecord(period) ? period['sprint'] : undefined;
  return (
    isTimestamp(value['generatedAt']) &&
    isAnalyticsRange(value['range']) &&
    isString(value['timezone']) &&
    isRecord(scope) &&
    isNullable(scope['project'], isString) &&
    isRecord(period) &&
    isTimestamp(period['from']) &&
    isTimestamp(period['to']) &&
    isTimestamp(period['previousFrom']) &&
    isCount(period['bucketDays']) &&
    (sprint === null || (isRecord(sprint) && isCount(sprint['number']) && isString(sprint['title']))) &&
    listOf(isBucket)(value['buckets']) &&
    listOf(isProject)(value['projects']) &&
    (value['accessSources'] === null ||
      value['accessSources'] === 'mixed' ||
      (ACCESS_SOURCES as readonly unknown[]).includes(value['accessSources'])) &&
    isNullable(value['historyFrom'], isTimestamp) &&
    typeof value['shortHistory'] === 'boolean' &&
    typeof value['costVisible'] === 'boolean' &&
    isRecord(kpis) &&
    isNullable(kpis['spend'], isKpi) &&
    isKpi(kpis['merged']) &&
    isNullable(kpis['leadTimeHours'], isKpi) &&
    isKpi(kpis['rework']) &&
    isNullable(value['delivery'], isDelivery) &&
    isNullable(value['cost'], isCost) &&
    isQuality(value['quality']) &&
    isCapacity(value['capacity'])
  );
}

function isLoadSlot(value: unknown): value is AnalyticsLoadSlotDto {
  return (
    isRecord(value) &&
    isString(value['runner']) &&
    isCount(value['day']) &&
    value['day'] < WEEKDAYS &&
    isCount(value['hour']) &&
    value['hour'] < HOURS
  );
}

export function isAnalyticsItemsDto(value: unknown): value is AnalyticsItemsDto {
  return (
    isRecord(value) &&
    isAnalyticsMetric(value['metric']) &&
    isNullable(value['bucket'], isCount) &&
    isNullable(value['sprint'], isCount) &&
    isNullable(value['outcome'], isAnalyticsOutcome) &&
    isNullable(value['slot'], isLoadSlot) &&
    typeof value['truncated'] === 'boolean' &&
    typeof value['costVisible'] === 'boolean' &&
    listOf(isAnalyticsRowDto)(value['rows']) &&
    isNullable(value['next'], isString)
  );
}
