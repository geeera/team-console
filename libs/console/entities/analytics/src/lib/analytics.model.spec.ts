import type { AnalyticsKpiDto } from '@shared/contracts';
import { analyticsFixture } from './analytics.fixture';
import { isAnalyticsEmpty, isMergedNews, kpiDeltaOf, kpiSliceOf, kpiTilesOf } from './analytics.model';

const kpi = (value: number | null, previous: number | null): AnalyticsKpiDto => ({
  value,
  previous,
  delta: value === null || previous === null ? null : value - previous,
  spark: [],
});

describe('kpiDeltaOf', () => {
  it('reads less spend as good and more spend as bad, in % of the previous period', () => {
    expect(kpiDeltaOf('spend', kpi(88, 100))).toEqual({
      kind: 'relative',
      direction: 'down',
      tone: 'good',
      magnitude: expect.closeTo(0.12, 5),
    });
    expect(kpiDeltaOf('spend', kpi(110, 100))?.tone).toBe('bad');
  });

  it('reads more merged as good', () => {
    expect(kpiDeltaOf('merged', kpi(38, 35))).toMatchObject({ direction: 'up', tone: 'good' });
  });

  it('gives an absolute change when the previous period had none', () => {
    expect(kpiDeltaOf('merged', kpi(4, 0))).toEqual({
      kind: 'absolute',
      direction: 'up',
      tone: 'good',
      magnitude: 4,
    });
  });

  it('reads rates in percentage points: fewer returns and more first-time passes are good', () => {
    expect(kpiDeltaOf('rework', kpi(0.21, 0.18))).toMatchObject({
      kind: 'points',
      direction: 'up',
      tone: 'bad',
    });
    expect(kpiDeltaOf('rework', kpi(0.21, 0.18))?.magnitude).toBeCloseTo(3, 5);
    expect(kpiDeltaOf('firstPass', kpi(0.74, 0.69))).toMatchObject({ direction: 'up', tone: 'good' });
  });

  it('reads lead time in days, shorter being better', () => {
    const delta = kpiDeltaOf('lead', kpi(43.2, 52.8));
    expect(delta).toMatchObject({ kind: 'days', direction: 'down', tone: 'good' });
    expect(delta?.magnitude).toBeCloseTo(0.4, 5);
  });

  it('calls a tiny change flat and neutral', () => {
    expect(kpiDeltaOf('spend', kpi(100.2, 100))).toEqual({
      kind: 'relative',
      direction: 'flat',
      tone: 'neutral',
      magnitude: 0,
    });
    expect(kpiDeltaOf('lead', kpi(40, 40.5))?.direction).toBe('flat');
  });

  it('has nothing to compare when either side is unknown', () => {
    expect(kpiDeltaOf('spend', kpi(10, null))).toBeNull();
    expect(kpiDeltaOf('rework', kpi(null, 0.2))).toBeNull();
  });
});

describe('kpiTilesOf', () => {
  it('shows the owner spend, merged, lead time and returns', () => {
    expect(kpiTilesOf(analyticsFixture()).map((tile) => tile.id)).toEqual([
      'spend',
      'merged',
      'lead',
      'rework',
    ]);
  });

  it('replaces the spend with QA first time for a member', () => {
    expect(kpiTilesOf(analyticsFixture('member')).map((tile) => tile.id)).toEqual([
      'merged',
      'lead',
      'rework',
      'firstPass',
    ]);
  });

  it('locks the lead time of a scope with no project on the console tracker, never a zero', () => {
    const lead = kpiTilesOf(analyticsFixture('github-project')).find((tile) => tile.id === 'lead');
    expect(lead).toEqual({ id: 'lead', value: null, delta: null, spark: [], isFloor: false, isLocked: true });
  });

  it('reads a spend with unreported jobs as a floor, and as unknown when none reported a cost (#1562)', () => {
    const partial = analyticsFixture('partial-cost');
    expect(kpiTilesOf(partial)[0]).toMatchObject({ id: 'spend', value: 412.4, isFloor: true });
    const none = {
      ...partial,
      kpis: { ...partial.kpis, spend: { value: 0, previous: null, delta: null, spark: [] } },
    };
    expect(kpiTilesOf(none)[0]).toMatchObject({ id: 'spend', value: null });
  });

  it('compares nothing under two weeks of history', () => {
    expect(kpiTilesOf(analyticsFixture('short-history')).every((tile) => tile.delta === null)).toBe(true);
  });
});

describe('isMergedNews', () => {
  it('stamps a merged count the owner has not seen yet', () => {
    expect(isMergedNews(undefined, 3)).toBe(true);
    expect(isMergedNews(2, 3)).toBe(true);
    expect(isMergedNews(3, 3)).toBe(false);
    expect(isMergedNews(undefined, 0)).toBe(false);
    expect(isMergedNews(undefined, null)).toBe(false);
  });
});

describe('isAnalyticsEmpty', () => {
  it('is empty before the first job of the scope', () => {
    expect(isAnalyticsEmpty(analyticsFixture('empty'))).toBe(true);
    expect(isAnalyticsEmpty(analyticsFixture())).toBe(false);
  });
});

describe('kpiSliceOf (#1228)', () => {
  it('opens each tile on the rows its number is made of, over the whole range', () => {
    expect((['spend', 'merged', 'lead', 'rework', 'firstPass'] as const).map(kpiSliceOf)).toEqual([
      { metric: 'cost', bucket: null },
      { metric: 'merged', bucket: null },
      { metric: 'lead-time', bucket: null },
      { metric: 'rework', bucket: null },
      { metric: 'first-pass-qa', bucket: null },
    ]);
  });
});
