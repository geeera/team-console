import { analyticsQueryParamsOf, analyticsRequestOf, analyticsSeenKeyOf } from './analytics-query';

describe('analyticsRequestOf', () => {
  it('reads a project and a range from the URL', () => {
    expect(analyticsRequestOf('team-console', '90d')).toEqual({ project: 'team-console', range: '90d' });
    expect(analyticsRequestOf('team-console', 'sprint')).toEqual({
      project: 'team-console',
      range: 'sprint',
    });
  });

  it('falls back to every project over 30 days for anything it cannot read', () => {
    expect(analyticsRequestOf(null, null)).toEqual({ project: null, range: '30d' });
    expect(analyticsRequestOf('../etc', 'year')).toEqual({ project: null, range: '30d' });
  });

  it('never asks for a sprint across every project', () => {
    expect(analyticsRequestOf(null, 'sprint')).toEqual({ project: null, range: '30d' });
  });
});

describe('analyticsQueryParamsOf / analyticsSeenKeyOf', () => {
  it('drops the project for every project and keys the memory by scope and range', () => {
    expect(analyticsQueryParamsOf({ project: null, range: '7d' })).toEqual({ project: null, range: '7d' });
    expect(analyticsSeenKeyOf({ project: null, range: '7d' })).toBe('*|7d');
    expect(analyticsSeenKeyOf({ project: 'tc', range: 'sprint' })).toBe('tc|sprint');
  });
});
