import {
  checkAnalyticsItemsQuery,
  isAnalyticsItemsDto,
  isAnalyticsRowDto,
  type AnalyticsItemsDto,
  type AnalyticsRowDto,
} from './analytics';

const queryOf =
  (params: Record<string, string>) =>
  (name: string): string | undefined =>
    params[name];

const ROW: AnalyticsRowDto = {
  project: 'tc',
  kind: 'pr',
  key: '#31',
  itemNumber: null,
  prNumber: 31,
  title: 'Run schedule',
  itemKind: null,
  tier: null,
  model: null,
  rounds: null,
  firstQaApproved: null,
  cost: null,
  costMissing: 0,
  stageHours: null,
  mergedAt: '2026-12-01T15:00:00.000Z',
  run: { id: '01JR0000000000000000000002', isLatest: true },
  job: null,
};

const JOB = {
  id: '01JB0000000000000000000001',
  role: 'qa',
  state: 'finished',
  queueMinutes: 5,
  runMinutes: 30,
} as const;

describe('checkAnalyticsItemsQuery (#1228)', () => {
  it('reads a sprint of one project for its done items', () => {
    const check = checkAnalyticsItemsQuery(queryOf({ project: 'tc', metric: 'lead-time', sprint: '4' }));
    expect(check).toMatchObject({ ok: true, value: { sprint: 4, bucket: null, metric: 'lead-time' } });
  });

  it('reads no sprint when none is asked for', () => {
    expect(checkAnalyticsItemsQuery(queryOf({ metric: 'jobs' }))).toMatchObject({
      ok: true,
      value: { sprint: null, metric: 'jobs' },
    });
  });

  it.each<[Record<string, string>, string]>([
    [{ metric: 'lead-time', sprint: '4' }, 'a sprint without a project'],
    [{ project: 'tc', metric: 'merged', sprint: '4' }, 'a sprint with another metric'],
    [{ project: 'tc', metric: 'lead-time', sprint: '4', bucket: '0' }, 'a sprint with a bucket'],
    [{ project: 'tc', metric: 'lead-time', sprint: '-1' }, 'a negative sprint'],
  ])('refuses %o: %s', (params) => {
    expect(checkAnalyticsItemsQuery(queryOf(params))).toMatchObject({ ok: false, field: 'sprint' });
  });
});

describe('checkAnalyticsItemsQuery (#1242)', () => {
  it('reads an outcome with metric=outcomes, and nothing of a load cell', () => {
    expect(checkAnalyticsItemsQuery(queryOf({ metric: 'outcomes', outcome: 'failed' }))).toMatchObject({
      ok: true,
      value: { metric: 'outcomes', outcome: 'failed', slot: null },
    });
  });

  it('reads a load cell with metric=load', () => {
    expect(
      checkAnalyticsItemsQuery(queryOf({ metric: 'load', runner: 'r2', day: '6', hour: '23' })),
    ).toMatchObject({
      ok: true,
      value: { metric: 'load', outcome: null, slot: { runner: 'r2', day: 6, hour: 23 } },
    });
  });

  it.each<[Record<string, string>, string]>([
    [{ metric: 'outcomes' }, 'outcome'],
    [{ metric: 'outcomes', outcome: 'done' }, 'outcome'],
    [{ metric: 'jobs', outcome: 'failed' }, 'outcome'],
    [{ metric: 'load', day: '0', hour: '0' }, 'runner'],
    [{ metric: 'load', runner: 'R1', day: '0', hour: '0' }, 'runner'],
    [{ metric: 'load', runner: '01JB0000000000000000000001', day: '0', hour: '0' }, 'runner'],
    [{ metric: 'load', runner: 'r1', hour: '0' }, 'day'],
    [{ metric: 'load', runner: 'r1', day: '7', hour: '0' }, 'day'],
    [{ metric: 'load', runner: 'r1', day: '0' }, 'hour'],
    [{ metric: 'load', runner: 'r1', day: '0', hour: '24' }, 'hour'],
    [{ metric: 'load', runner: 'r1', day: '0', hour: '1', bucket: '0' }, 'bucket'],
    [{ metric: 'merged', runner: 'r1' }, 'runner'],
    [{ metric: 'merged', hour: '3' }, 'hour'],
  ])('refuses %o on %s', (params, field) => {
    expect(checkAnalyticsItemsQuery(queryOf(params))).toMatchObject({ ok: false, field });
  });
});

describe('isAnalyticsItemsDto (#1242)', () => {
  const ITEMS: AnalyticsItemsDto = {
    metric: 'load',
    bucket: null,
    sprint: null,
    outcome: null,
    slot: { runner: 'r1', day: 0, hour: 10 },
    truncated: false,
    costVisible: false,
    rows: [ROW],
    next: null,
  };

  it('accepts a load page and refuses a cell off the week', () => {
    expect(isAnalyticsItemsDto(ITEMS)).toBe(true);
    expect(isAnalyticsItemsDto({ ...ITEMS, slot: { runner: 'r1', day: 7, hour: 0 } })).toBe(false);
    expect(isAnalyticsItemsDto({ ...ITEMS, slot: { runner: 'r1', day: 0, hour: 24 } })).toBe(false);
  });

  it('refuses an unknown outcome and a missing truncated flag', () => {
    expect(isAnalyticsItemsDto({ ...ITEMS, outcome: 'done' })).toBe(false);
    const { truncated: _truncated, ...withoutFlag } = ITEMS;
    expect(isAnalyticsItemsDto(withoutFlag)).toBe(false);
  });
});

describe('isAnalyticsRowDto (#1228)', () => {
  it('accepts a PR row with its run, and a job row with its job', () => {
    expect(isAnalyticsRowDto(ROW)).toBe(true);
    expect(isAnalyticsRowDto({ ...ROW, kind: 'job', key: '', run: null, job: JOB })).toBe(true);
  });

  it('refuses a job row without its job, and a PR row with one', () => {
    expect(isAnalyticsRowDto({ ...ROW, kind: 'job' })).toBe(false);
    expect(isAnalyticsRowDto({ ...ROW, job: JOB })).toBe(false);
  });

  it('refuses a run that is not a ULID', () => {
    expect(isAnalyticsRowDto({ ...ROW, run: { id: 'run-1', isLatest: false } })).toBe(false);
  });
});
