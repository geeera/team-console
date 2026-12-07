import { checkAnalyticsItemsQuery, isAnalyticsRowDto, type AnalyticsRowDto } from './analytics';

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
