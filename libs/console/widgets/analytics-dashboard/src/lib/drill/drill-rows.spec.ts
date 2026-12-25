import { ANALYTICS_TOP_ROWS, analyticsFixture, analyticsJobRow } from '@console/entities/analytics';
import { AnalyticsFormat, type Translate } from '../analytics-format';
import { drillNoteOf, drillRowOf, drillRowsOf, drillTitleOf } from './drill-rows';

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
    expect(row.value.text).toBe('$21.02');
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
    expect(drillRowOf({ ...ITEM, cost: null }, format, null).value.text).toBe('analytics.unit.days(n=1.2)');
    expect(drillRowOf({ ...PR, cost: null }, format, null).value.text).toBe('');
  });
});

describe('drillRowOf: runs and jobs (#1228)', () => {
  it('links to the run view as it is today, an older run by ?run= (#1242), and nowhere outside a run', () => {
    if (ITEM === undefined || PR === undefined) {
      throw new Error('fixture');
    }
    const latest = drillRowOf(ITEM, format, null);
    expect(latest.runLink).toEqual({ path: ['/p', 'team-console', 'run'], queryParams: {} });
    expect(latest.runLabel).toBe('analytics.drill.openRun(name=TC-1092)');
    expect(drillRowOf(PR, format, null).runLink).toEqual({
      path: ['/p', 'team-console', 'run'],
      queryParams: { run: '01JR0000000000000000000001' },
    });
    expect(drillRowOf({ ...ITEM, run: null }, format, null).runLink).toBeNull();
  });

  it('words a job by its work, role, state, wait and run, with money for the owner', () => {
    const row = drillRowOf(analyticsJobRow(), format, null);
    expect(row.id).toBe('team-console/job/01JB0000000000000000000001');
    expect(row.title).toBe('Перенести копи в каталог');
    expect(row.value.text).toBe('$1.84');
    expect(row.meta).toBe(
      [
        'teamConfig.role.name.qa',
        'analytics.drill.pr(n=1392)',
        'board.kind.feature',
        'teamConfig.model.sonnet',
        'jobs.state.finished',
        'analytics.drill.waited(time=analytics.unit.minutes(n=12))',
        'analytics.drill.ran(time=analytics.unit.minutes(n=31))',
      ].join(' · '),
    );
    expect(row.link).toEqual(['/p', 'team-console', 't', '1092']);
  });

  it('names a job tied to nothing by its role, and shows a member its wait', () => {
    const row = drillRowOf(
      analyticsJobRow({ key: '', title: '', itemNumber: null, prNumber: null, itemKind: null, cost: null }),
      format,
      null,
    );
    expect(row.title).toBe('teamConfig.role.name.qa');
    expect(row.meta.startsWith('teamConfig.model.sonnet')).toBe(true);
    expect(row.value.text).toBe('analytics.unit.minutes(n=12)');
    expect(row.link).toBeNull();
    expect(row.runLabel).toBe('analytics.drill.openRun(name=teamConfig.role.name.qa)');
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

  it('names the outcome, and the runner, weekday and hour of a load cell (#1242)', () => {
    const data = analyticsFixture();
    expect(drillTitleOf({ metric: 'outcomes', bucket: null, outcome: 'failed' }, data, format)).toBe(
      'analytics.drill.title.outcomes(outcome=analytics.capacity.outcome.failed,when=analytics.drill.whenRange.30d)',
    );
    const runner = data.capacity.runners[0];
    expect(
      drillTitleOf({ metric: 'load', bucket: null, slot: { runner: 'r1', day: 0, hour: 9 } }, data, format),
    ).toBe(
      `analytics.drill.title.load(runner=${runner?.name ?? ''},day=${format.weekdays()[0] ?? ''},hour=${format.hour(9)},when=analytics.drill.whenRange.30d)`,
    );
  });

  it('names a sprint, and its project on the account scope (#1228)', () => {
    const slice = {
      metric: 'lead-time',
      bucket: null,
      sprint: { project: 'team-console', number: 14 },
    } as const;
    expect(drillTitleOf(slice, analyticsFixture(), format)).toBe(
      'analytics.drill.title.sprint(n=14) · Team Console',
    );
    expect(drillTitleOf(slice, analyticsFixture('project'), format)).toBe(
      'analytics.drill.title.sprint(n=14)',
    );
  });
});

describe('drillNoteOf (#1242)', () => {
  const sprint = {
    metric: 'lead-time',
    bucket: null,
    sprint: { project: 'team-console', number: 4 },
  } as const;

  it("says how many of the sprint's done items the cut list shows, once the last page is in", () => {
    const data = analyticsFixture();
    const total = data.delivery?.sprints.find((s) => s.number === 4)?.done;
    expect(total).toBeDefined();
    expect(drillNoteOf(sprint, data, format, { truncated: true, hasMore: false, shown: 200 })).toBe(
      `analytics.drill.truncated(n=200,total=${String(total)})`,
    );
    expect(drillNoteOf(sprint, data, format, { truncated: true, hasMore: true, shown: 50 })).toBe('');
    expect(drillNoteOf(sprint, data, format, { truncated: false, hasMore: false, shown: 3 })).toBe('');
  });

  it('says only that some are left out when the analytics no longer show the sprint', () => {
    const data = analyticsFixture();
    const gone = { ...sprint, sprint: { project: 'team-console', number: 999 } };
    expect(drillNoteOf(gone, data, format, { truncated: true, hasMore: false, shown: 200 })).toBe(
      'analytics.drill.truncatedSome',
    );
  });
});
