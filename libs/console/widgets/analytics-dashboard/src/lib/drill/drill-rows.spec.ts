import { ANALYTICS_TOP_ROWS, analyticsFixture } from '@console/entities/analytics';
import { AnalyticsFormat, type Translate } from '../analytics-format';
import { drillRowOf, drillRowsOf, drillTitleOf } from './drill-rows';

/** Echoes the key and its params, so the spec reads which copy was asked for. */
const t: Translate = (key, params) =>
  params === undefined
    ? key
    : `${key}(${Object.entries(params)
        .map(([name, value]) => `${name}=${String(value)}`)
        .join(',')})`;

const format = new AnalyticsFormat(t, 'en', 'UTC');
const [ITEM, SECOND, PR] = ANALYTICS_TOP_ROWS;

describe('drillRowOf', () => {
  it('words an item with its PR, kind, model and rounds, and links to the item', () => {
    if (SECOND === undefined) {
      throw new Error('fixture');
    }
    const row = drillRowOf({ ...SECOND, rounds: 2 }, format, null);
    expect(row.key).toBe('TC-1077');
    expect(row.value).toBe('$21.02');
    expect(row.meta).toBe(
      'analytics.drill.pr(n=1377) · board.kind.feature · teamConfig.model.sonnet · analytics.drill.rounds.other(n=2)',
    );
    expect(row.link).toEqual(['/p', 'team-console', 't', '1077']);
    expect(row.stages?.map((stage) => stage.tone)).toEqual(['plan', 'build', 'check']);
    expect(row.stages?.reduce((sum, stage) => sum + stage.share, 0)).toBeCloseTo(1);
  });

  it('says «first time» for a PR merged without a round and links to the PR', () => {
    if (PR === undefined) {
      throw new Error('fixture');
    }
    const row = drillRowOf({ ...PR, rounds: 0 }, format, 'Team Console');
    expect(row.meta).toBe('teamConfig.model.opus · analytics.drill.firstTime · Team Console');
    expect(row.link).toEqual(['/p', 'team-console', 'prs', '455']);
    expect(row.stages).toBeNull();
  });

  it('shows a member the lead time where the owner sees money, and nothing when neither is known', () => {
    if (ITEM === undefined || PR === undefined) {
      throw new Error('fixture');
    }
    expect(drillRowOf({ ...ITEM, cost: null }, format, null).value).toBe('analytics.unit.days(n=1.2)');
    expect(drillRowOf({ ...PR, cost: null }, format, null).value).toBe('');
  });
});

describe('drillRowsOf', () => {
  it('names the project only on the account scope', () => {
    const rows = ANALYTICS_TOP_ROWS.slice(0, 1);
    expect(drillRowsOf(rows, analyticsFixture(), format)[0]?.meta).toContain('Team Console');
    expect(drillRowsOf(rows, analyticsFixture('project'), format)[0]?.meta).not.toContain('Team Console');
  });
});

describe('drillTitleOf', () => {
  it('states the filter: the bucket’s days, or the whole range', () => {
    const data = analyticsFixture();
    expect(drillTitleOf({ metric: 'lead-time', bucket: 4 }, data, format)).toMatch(
      /^analytics\.drill\.title\.lead-time\(when=27\sNov\s–\s2\sDec\)$/,
    );
    expect(drillTitleOf({ metric: 'cost', bucket: null }, data, format)).toBe(
      'analytics.drill.title.cost(when=analytics.drill.whenRange.30d)',
    );
  });
});
