import { analyticsFixture } from '@console/entities/analytics';
import type { AnalyticsDto, AnalyticsKpiDto } from '@shared/contracts';
import { overviewMergedOf } from './overview-merged';

const merged = (value: number | null, spark: readonly (number | null)[]): AnalyticsKpiDto => ({
  value,
  previous: null,
  delta: null,
  spark,
});

function read(range: '7d' | '30d', kpi: AnalyticsKpiDto, bucketDays = range === '7d' ? 1 : 6): AnalyticsDto {
  const base = analyticsFixture('owner');
  return { ...base, range, period: { ...base.period, bucketDays }, kpis: { ...base.kpis, merged: kpi } };
}

describe('overviewMergedOf', () => {
  it("takes today from the 7-day read's last bucket and the month from the 30-day read's total", () => {
    expect(
      overviewMergedOf(
        read('7d', merged(9, [1, 0, 2, 1, 0, 3, 2])),
        read('30d', merged(41, [8, 9, 7, 9, 8])),
      ),
    ).toEqual({ today: 2, month: 41 });
  });

  it('reads zero merged as zero, not as unknown', () => {
    expect(
      overviewMergedOf(read('7d', merged(0, [0, 0, 0, 0, 0, 0, 0])), read('30d', merged(0, [0]))),
    ).toEqual({
      today: 0,
      month: 0,
    });
  });

  it('is null for an account with no job yet, as /analytics shows its empty state there', () => {
    const empty = { ...read('30d', merged(3, [3])), historyFrom: null };
    expect(overviewMergedOf(read('7d', merged(1, [1])), empty)).toBeNull();
  });

  it('is null when a read cannot say: no buckets, an unknown total, or the wrong range', () => {
    const week = read('7d', merged(1, [0, 1]));
    const month = read('30d', merged(5, [5]));
    expect(overviewMergedOf(read('7d', merged(0, [])), month)).toBeNull();
    expect(overviewMergedOf(read('7d', merged(0, [0, null])), month)).toBeNull();
    expect(overviewMergedOf(week, read('30d', merged(null, [null])))).toBeNull();
    // Swapped reads, or a week bucketed by more than a day, would put another period under «сегодня».
    expect(overviewMergedOf(month, week)).toBeNull();
    expect(overviewMergedOf(read('7d', merged(1, [1]), 6), month)).toBeNull();
  });
});
