import { isAnalyticsDto } from '@shared/contracts';
import { analyticsFixture, type AnalyticsFixtureVariant } from './analytics.fixture';

const VARIANTS: readonly AnalyticsFixtureVariant[] = [
  'owner',
  'member',
  'project',
  'github-project',
  'short-history',
  'empty',
  'ninety-days',
];

describe('analyticsFixture', () => {
  it.each(VARIANTS)('%s is an answer the contract accepts', (variant) => {
    expect(isAnalyticsDto(analyticsFixture(variant))).toBe(true);
  });

  it('keeps one value per bucket in every series', () => {
    const dto = analyticsFixture('ninety-days');
    const count = dto.buckets.length;
    expect(dto.kpis.merged.spark).toHaveLength(count);
    expect(dto.delivery?.leadTime).toHaveLength(count);
    expect(dto.quality.rework).toHaveLength(count);
  });
});
