import {
  ANALYTICS_PATH,
  analyticsRowLinkOf,
  analyticsRunLinkOf,
  projectAnalyticsLinkOf,
} from './analytics-link';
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

describe('analyticsRunLinkOf (#1242)', () => {
  const [item] = ANALYTICS_TOP_ROWS;
  const RUN = '01JR0000000000000000000001';

  it('opens the run view as it is today for the run it shows', () => {
    expect(item && analyticsRunLinkOf({ ...item, run: { id: RUN, isLatest: true } })).toEqual({
      path: ['/p', 'team-console', 'run'],
      queryParams: {},
    });
  });

  it('opens an older run through ?run=', () => {
    expect(item && analyticsRunLinkOf({ ...item, run: { id: RUN, isLatest: false } })).toEqual({
      path: ['/p', 'team-console', 'run'],
      queryParams: { run: RUN },
    });
  });

  it('has no run view for a row built outside a run', () => {
    expect(item && analyticsRunLinkOf({ ...item, run: null })).toBeNull();
  });
});
