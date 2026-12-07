import { ANALYTICS_PATH, analyticsRowLinkOf, projectAnalyticsLinkOf } from './analytics-link';
import { ANALYTICS_TOP_ROWS } from './analytics.fixture';

describe('projectAnalyticsLinkOf', () => {
  it('opens the analytics page scoped to the project', () => {
    expect(projectAnalyticsLinkOf('team-console')).toEqual({
      path: ANALYTICS_PATH,
      queryParams: { project: 'team-console' },
    });
  });
});

describe('analyticsRowLinkOf', () => {
  const [item, , pr] = ANALYTICS_TOP_ROWS;

  it('opens an item on the console tracker, else its pull request', () => {
    expect(item && analyticsRowLinkOf(item)).toEqual(['/p', 'team-console', 't', '1092']);
    expect(pr && analyticsRowLinkOf(pr)).toEqual(['/p', 'team-console', 'prs', '455']);
  });

  it('has nowhere to go with neither number', () => {
    expect(item && analyticsRowLinkOf({ ...item, itemNumber: null, prNumber: null })).toBeNull();
  });
});
