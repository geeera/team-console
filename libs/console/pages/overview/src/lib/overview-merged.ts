import { isAnalyticsEmpty } from '@console/entities/analytics';
import type { AnalyticsDto } from '@shared/contracts';

/** The «Пульт» hero's merged figures (#1257): PRs merged today and over the last 30 days. */
export interface OverviewMerged {
  readonly today: number;
  readonly month: number;
}

export type OverviewMergedState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly merged: OverviewMerged }
  | { readonly kind: 'failed' };

/**
 * Both figures come from the analytics read model, never a count of the overview's own, so the hero says what
 * `/analytics` says for the same scope and period: today is the last bucket of the `7d` read (one local day per
 * bucket, today last), the month is the `30d` read's «Влито». `null` when either read cannot answer that, and for an
 * account with no job yet, where `/analytics` shows «Пока нечего считать» instead of numbers.
 */
export function overviewMergedOf(week: AnalyticsDto, month: AnalyticsDto): OverviewMerged | null {
  if (isAnalyticsEmpty(week) || isAnalyticsEmpty(month)) {
    return null;
  }
  const today =
    week.range === '7d' && week.period.bucketDays === 1 ? week.kpis.merged.spark.at(-1) : undefined;
  const total = month.range === '30d' ? month.kpis.merged.value : null;
  if (today === undefined || today === null || total === null) {
    return null;
  }
  return { today, month: total };
}
