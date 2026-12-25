import type { AnalyticsDto, AnalyticsKpiDto, AnalyticsMetric } from '@shared/contracts';
import type { AnalyticsSlice } from './analytics-drill.store';

export type KpiId = 'spend' | 'merged' | 'lead' | 'rework' | 'firstPass';

/**
 * How a change reads: `relative` (% of the previous value), `absolute` (in the tile's own unit, when the previous
 * value is 0 and a share means nothing), `points` (percentage points of a rate) or `days` (a duration).
 */
export type DeltaKind = 'relative' | 'absolute' | 'points' | 'days';
export type DeltaDirection = 'up' | 'down' | 'flat';
/** Good or bad by the metric's own direction (less spend is good, fewer returns are good); never colour alone. */
export type DeltaTone = 'good' | 'bad' | 'neutral';

export interface KpiDelta {
  readonly kind: DeltaKind;
  readonly direction: DeltaDirection;
  readonly tone: DeltaTone;
  /** Never negative: the direction carries the sign. */
  readonly magnitude: number;
}

export interface KpiTile {
  readonly id: KpiId;
  /** `null`: nothing to measure in the period (no merged PR, no judged PR). */
  readonly value: number | null;
  readonly delta: KpiDelta | null;
  readonly spark: readonly (number | null)[];
  /** Some of the period's jobs reported no cost (#1562): the spend is at least `value`. */
  readonly isFloor: boolean;
  /** The lead time of a scope with no project on the console tracker: shown as unavailable, never as a zero. */
  readonly isLocked: boolean;
}

interface DeltaRule {
  readonly kind: 'relative' | 'points' | 'days';
  readonly upIsGood: boolean;
}

const DELTA_RULES: Readonly<Record<KpiId, DeltaRule>> = {
  spend: { kind: 'relative', upIsGood: false },
  merged: { kind: 'relative', upIsGood: true },
  lead: { kind: 'days', upIsGood: false },
  rework: { kind: 'points', upIsGood: false },
  firstPass: { kind: 'points', upIsGood: true },
};

/** Below these a change reads «без изменений»: half a percent, half a point, about an hour. */
const FLAT_RELATIVE = 0.005;
const FLAT_POINTS = 0.5;
const FLAT_DAYS = 0.05;
const HOURS_PER_DAY = 24;

export function daysOfHours(hours: number): number {
  return hours / HOURS_PER_DAY;
}

/** The change of one KPI against the previous period, or `null` when there is nothing to compare with. */
export function kpiDeltaOf(id: KpiId, kpi: AnalyticsKpiDto): KpiDelta | null {
  const { value, previous, delta } = kpi;
  if (value === null || previous === null || delta === null) {
    return null;
  }
  const rule = DELTA_RULES[id];
  let kind: DeltaKind = rule.kind;
  let magnitude: number;
  let isFlat: boolean;
  if (rule.kind === 'points') {
    magnitude = Math.abs(delta) * 100;
    isFlat = magnitude < FLAT_POINTS;
  } else if (rule.kind === 'days') {
    magnitude = daysOfHours(Math.abs(delta));
    isFlat = magnitude < FLAT_DAYS;
  } else if (previous === 0) {
    kind = 'absolute';
    magnitude = Math.abs(delta);
    isFlat = magnitude === 0;
  } else {
    magnitude = Math.abs(delta / previous);
    isFlat = magnitude < FLAT_RELATIVE;
  }
  const direction: DeltaDirection = isFlat ? 'flat' : delta > 0 ? 'up' : 'down';
  const tone: DeltaTone = isFlat ? 'neutral' : (direction === 'up') === rule.upIsGood ? 'good' : 'bad';
  return { kind, direction, tone, magnitude: isFlat ? 0 : magnitude };
}

function tileOf(id: KpiId, kpi: AnalyticsKpiDto, canCompare: boolean): KpiTile {
  return {
    id,
    value: kpi.value,
    delta: canCompare ? kpiDeltaOf(id, kpi) : null,
    spark: kpi.spark,
    isFloor: false,
    isLocked: false,
  };
}

/** Whether the scope holds a project on the console tracker: lead time and sprints exist only there. */
export function hasConsoleTracker(dto: AnalyticsDto): boolean {
  return dto.kpis.leadTimeHours !== null;
}

/**
 * The four tiles of the «Пульт» monitor (#783 Q4): Потрачено · Влито · До слияния · Возвраты. A caller who may not see
 * money gets «QA с первого раза» in place of the spend, at the end; under two weeks of history no tile compares.
 */
export function kpiTilesOf(dto: AnalyticsDto): readonly KpiTile[] {
  const canCompare = !dto.shortHistory;
  const tiles: KpiTile[] = [];
  const spend = dto.costVisible ? dto.kpis.spend : null;
  if (spend !== null) {
    const isFloor = (dto.cost?.missingJobs ?? 0) > 0;
    const tile = tileOf('spend', spend, canCompare);
    tiles.push({ ...tile, isFloor, value: isFloor && tile.value === 0 ? null : tile.value });
  }
  tiles.push(tileOf('merged', dto.kpis.merged, canCompare));
  const lead = dto.kpis.leadTimeHours;
  tiles.push(
    lead === null
      ? { id: 'lead', value: null, delta: null, spark: [], isFloor: false, isLocked: true }
      : tileOf('lead', lead, canCompare),
  );
  tiles.push(tileOf('rework', dto.kpis.rework, canCompare));
  if (spend === null) {
    tiles.push(tileOf('firstPass', dto.quality.firstPassQa, canCompare));
  }
  return tiles;
}

/** The rows behind each tile (#1228): «Потрачено» opens the merged PRs by what they cost, the owner's alone. */
const KPI_METRICS: Readonly<Record<KpiId, AnalyticsMetric>> = {
  spend: 'cost',
  merged: 'merged',
  lead: 'lead-time',
  rework: 'rework',
  firstPass: 'first-pass-qa',
};

/** A tile opened for its rows: its metric over the whole range. */
export function kpiSliceOf(id: KpiId): AnalyticsSlice {
  return { metric: KPI_METRICS[id], bucket: null };
}

/** «Влито» plays when the merged count differs from the one the owner last saw for this scope and range. */
export function isMergedNews(lastSeen: number | undefined, merged: number | null): boolean {
  return merged !== null && merged > 0 && merged !== lastSeen;
}

/** An account with no job yet: nothing to count, the page shows its empty state instead of zeros. */
export function isAnalyticsEmpty(dto: AnalyticsDto): boolean {
  return dto.historyFrom === null;
}
