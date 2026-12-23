import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { OverviewProjectReadDto } from '@shared/contracts';
import { isOverviewDto, OVERVIEW_REUSE_MS, OVERVIEW_URL, OverviewApi } from './overview';

const row: OverviewProjectReadDto = {
  kind: 'read',
  slug: 'alpha',
  name: 'Alpha',
  team: 'running',
  sprint: null,
  needsYou: [],
  setup: false,
  setupUrl: null,
  snooze: { snoozed: false },
  goal: { inTheWay: 3, complete: true },
};

const bodyOf = (project: unknown, merged: unknown = null) => ({
  projects: [project],
  merged,
  checkedAt: '2026-10-01T12:00:00Z',
});

describe('isOverviewDto: the snooze of a read row (#222)', () => {
  it.each([
    { snoozed: false },
    { snoozed: true, until: null, allowsUrgent: true, since: '2026-10-01T09:00:00Z' },
    { snoozed: true, until: '2026-10-02T06:00:00Z', allowsUrgent: false, since: '2026-10-01T09:00:00Z' },
  ])('accepts %j', (snooze) => {
    expect(isOverviewDto(bodyOf({ ...row, snooze }))).toBe(true);
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['without allowsUrgent', { snoozed: true, until: null, since: '2026-10-01T09:00:00Z' }],
    [
      'with an unreadable until',
      { snoozed: true, until: 'soon', allowsUrgent: true, since: '2026-10-01T09:00:00Z' },
    ],
  ])('refuses a snooze %s', (_case, snooze) => {
    expect(isOverviewDto(bodyOf({ ...row, snooze }))).toBe(false);
  });

  it('asks no snooze of a project that could not be read', () => {
    const failed = { kind: 'failed', slug: 'b', name: 'B', problem: { type: 'x', title: 'x', status: 502 } };
    expect(isOverviewDto(bodyOf(failed))).toBe(true);
  });
});

describe('isOverviewDto: the hero’s merged figures (#1299)', () => {
  it.each([null, { today: 0, month: 0 }, { today: 2, month: 41 }])('accepts %j', (merged) => {
    expect(isOverviewDto(bodyOf(row, merged))).toBe(true);
  });

  it('refuses a body without them', () => {
    expect(isOverviewDto({ projects: [row], checkedAt: '2026-10-01T12:00:00Z' })).toBe(false);
  });

  it.each([{}, { today: -1, month: 3 }, { today: 1.5, month: 3 }, { today: '2', month: 3 }])(
    'refuses %j',
    (merged) => {
      expect(isOverviewDto(bodyOf(row, merged))).toBe(false);
    },
  );
});

describe('isOverviewDto: the «До цели» line (#1324)', () => {
  it.each([null, { inTheWay: 0, complete: true }, { inTheWay: 3, complete: false }])('accepts %j', (goal) => {
    expect(isOverviewDto(bodyOf({ ...row, goal }))).toBe(true);
  });

  it('accepts a row from a Worker before #1324, read as not counted', async () => {
    const older = Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'goal'));
    expect(isOverviewDto(bodyOf(older))).toBe(true);
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const loaded = TestBed.inject(OverviewApi).load(null);
    TestBed.inject(HttpTestingController)
      .expectOne((candidate) => candidate.url === OVERVIEW_URL)
      .flush(bodyOf(older));
    expect((await loaded).projects[0]).toMatchObject({ goal: null });
  });

  it.each([{}, { inTheWay: -1, complete: true }, { inTheWay: 2, complete: 'yes' }])('refuses %j', (goal) => {
    expect(isOverviewDto(bodyOf({ ...row, goal }))).toBe(false);
  });
});

describe('isOverviewDto: a console-tracker team (#1545)', () => {
  it('accepts a row with its activity and runners, and one without (GitHub tracker, an older Worker)', () => {
    expect(
      isOverviewDto(bodyOf({ ...row, consoleTeam: { activity: 'idle', runnerAvailability: 'offline' } })),
    ).toBe(true);
    expect(isOverviewDto(bodyOf(row))).toBe(true);
  });

  it('refuses a malformed one', () => {
    expect(
      isOverviewDto(bodyOf({ ...row, consoleTeam: { activity: 'asleep', runnerAvailability: 'ready' } })),
    ).toBe(false);
    expect(isOverviewDto(bodyOf({ ...row, consoleTeam: null }))).toBe(false);
  });
});

describe('OverviewApi.load (#1299)', () => {
  function setup(): { api: OverviewApi; http: HttpTestingController } {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    return { api: TestBed.inject(OverviewApi), http: TestBed.inject(HttpTestingController) };
  }

  it('asks in the device’s zone and returns the rows with the merged figures', async () => {
    const { api, http } = setup();
    const loaded = api.load('Europe/Kyiv');
    const request = http.expectOne((candidate) => candidate.url === OVERVIEW_URL);
    expect(request.request.params.get('tz')).toBe('Europe/Kyiv');
    request.flush(bodyOf(row, { today: 2, month: 9 }));
    const overview = await loaded;
    expect(overview.merged).toEqual({ today: 2, month: 9 });
    expect(overview.projects.map((project) => project.slug)).toEqual(['alpha']);
  });

  it('leaves the zone to the Worker (UTC) when the device has none', async () => {
    const { api, http } = setup();
    const loaded = api.load(null);
    const request = http.expectOne((candidate) => candidate.url === OVERVIEW_URL);
    expect(request.request.params.has('tz')).toBe(false);
    request.flush(bodyOf(row));
    expect((await loaded).merged).toBeNull();
  });
});

describe('OverviewApi.load: one read for readers close together (#1423 S9b)', () => {
  function setup(): { api: OverviewApi; http: HttpTestingController } {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    return { api: TestBed.inject(OverviewApi), http: TestBed.inject(HttpTestingController) };
  }
  const reads = (http: HttpTestingController) => http.match((candidate) => candidate.url === OVERVIEW_URL);

  afterEach(() => vi.useRealTimers());

  it('joins a read in flight and reuses its answer inside the window, then reads again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { api, http } = setup();
    const first = api.load('Europe/Kyiv');
    const joined = api.load('Europe/Kyiv');
    const [request, ...more] = reads(http);
    expect(more).toHaveLength(0);
    request?.flush(bodyOf(row));
    expect(await joined).toBe(await first);

    vi.advanceTimersByTime(OVERVIEW_REUSE_MS - 1);
    expect(await api.load('Europe/Kyiv')).toBe(await first);
    expect(reads(http)).toHaveLength(0);

    vi.advanceTimersByTime(1);
    void api.load('Europe/Kyiv');
    expect(reads(http)).toHaveLength(1);
  });

  it('reads anew when asked fresh or for another zone', async () => {
    const { api, http } = setup();
    void api.load('Europe/Kyiv');
    reads(http)[0]?.flush(bodyOf(row));
    await Promise.resolve();
    void api.load('Europe/Kyiv', { fresh: true });
    void api.load('UTC');
    expect(reads(http).map((request) => request.request.params.get('tz'))).toEqual(['Europe/Kyiv', 'UTC']);
  });

  it('never reuses a failed read', async () => {
    const { api, http } = setup();
    const failed = api.load('Europe/Kyiv');
    reads(http)[0]?.flush('x', { status: 503, statusText: 'x' });
    await expect(failed).rejects.toBeDefined();
    void api.load('Europe/Kyiv');
    expect(reads(http)).toHaveLength(1);
  });
});
