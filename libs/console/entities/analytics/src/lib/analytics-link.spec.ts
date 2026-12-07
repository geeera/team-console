import { ANALYTICS_PATH, projectAnalyticsLinkOf } from './analytics-link';

describe('projectAnalyticsLinkOf', () => {
  it('opens the analytics page scoped to the project', () => {
    expect(projectAnalyticsLinkOf('team-console')).toEqual({
      path: ANALYTICS_PATH,
      queryParams: { project: 'team-console' },
    });
  });
});
