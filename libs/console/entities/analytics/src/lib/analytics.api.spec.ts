import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { TimeoutError } from 'rxjs';
import { AnalyticsApi, ANALYTICS_ITEMS_URL, ANALYTICS_URL, analyticsFailureOf } from './analytics.api';
import { ANALYTICS_TOP_ROWS, analyticsFixture } from './analytics.fixture';

describe('AnalyticsApi', () => {
  function setup() {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    return { api: TestBed.inject(AnalyticsApi), http: TestBed.inject(HttpTestingController) };
  }

  it('reads one project over a range in the device’s zone', async () => {
    const { api, http } = setup();
    const read = api.get({ project: 'team-console', range: '90d' }, 'Europe/Moscow');
    const request = http.expectOne((req) => req.url === ANALYTICS_URL);
    expect(request.request.params.get('project')).toBe('team-console');
    expect(request.request.params.get('range')).toBe('90d');
    expect(request.request.params.get('tz')).toBe('Europe/Moscow');
    request.flush(analyticsFixture('project'));
    expect(await read).toEqual({ ok: true, value: analyticsFixture('project') });
  });

  it('asks for every project without a project parameter, and omits a zone it does not know', async () => {
    const { api, http } = setup();
    const read = api.get({ project: null, range: '30d' }, null);
    const request = http.expectOne((req) => req.url === ANALYTICS_URL);
    expect(request.request.params.has('project')).toBe(false);
    expect(request.request.params.has('tz')).toBe(false);
    request.flush(analyticsFixture());
    expect((await read).ok).toBe(true);
  });

  it('never shows an answer of the wrong shape', async () => {
    const { api, http } = setup();
    const read = api.get({ project: null, range: '30d' }, null);
    http.expectOne(() => true).flush({ ...analyticsFixture(), range: 'year' });
    expect(await read).toEqual({ ok: false, failure: 'error' });
  });

  it('says why a read failed', async () => {
    const { api, http } = setup();
    const read = api.get({ project: 'other', range: '30d' }, null);
    http.expectOne(() => true).flush({ type: 'project-not-found' }, { status: 404, statusText: 'Not Found' });
    expect(await read).toEqual({ ok: false, failure: 'not-found' });
  });
});

describe('AnalyticsApi.items', () => {
  function setup() {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    return { api: TestBed.inject(AnalyticsApi), http: TestBed.inject(HttpTestingController) };
  }

  const page = {
    metric: 'cost',
    bucket: 2,
    sprint: null,
    costVisible: true,
    rows: ANALYTICS_TOP_ROWS,
    next: '50',
  } as const;

  it('asks for one bucket of a metric, then the next page by its cursor', async () => {
    const { api, http } = setup();
    const read = api.items(
      { project: null, range: '30d', metric: 'cost', bucket: 2, sprint: null, after: '50' },
      'Europe/Moscow',
    );
    const request = http.expectOne((req) => req.url === ANALYTICS_ITEMS_URL);
    expect(request.request.params.get('metric')).toBe('cost');
    expect(request.request.params.get('bucket')).toBe('2');
    expect(request.request.params.get('after')).toBe('50');
    expect(request.request.params.get('tz')).toBe('Europe/Moscow');
    expect(request.request.params.has('project')).toBe(false);
    request.flush(page);
    expect(await read).toEqual({ ok: true, value: page });
  });

  it('leaves out the bucket for the whole range and the cursor for the first page', async () => {
    const { api, http } = setup();
    const read = api.items(
      { project: 'team-console', range: '7d', metric: 'merged', bucket: null, sprint: null, after: null },
      null,
    );
    const request = http.expectOne((req) => req.url === ANALYTICS_ITEMS_URL);
    expect(request.request.params.has('bucket')).toBe(false);
    expect(request.request.params.has('after')).toBe(false);
    request.flush({ ...page, metric: 'merged', bucket: null, next: null });
    expect((await read).ok).toBe(true);
  });

  it("asks for a sprint's done items by its number (#1228)", async () => {
    const { api, http } = setup();
    const read = api.items(
      { project: 'team-console', range: '30d', metric: 'lead-time', bucket: null, sprint: 14, after: null },
      null,
    );
    const request = http.expectOne((req) => req.url === ANALYTICS_ITEMS_URL);
    expect(request.request.params.get('sprint')).toBe('14');
    expect(request.request.params.get('project')).toBe('team-console');
    expect(request.request.params.has('bucket')).toBe(false);
    request.flush({ ...page, metric: 'lead-time', bucket: null, sprint: 14, next: null });
    expect((await read).ok).toBe(true);
  });

  it('refuses rows of the wrong shape and says why a read failed', async () => {
    const { api, http } = setup();
    const bad = api.items(
      { project: null, range: '30d', metric: 'cost', bucket: null, sprint: null, after: null },
      null,
    );
    http.expectOne(() => true).flush({ ...page, rows: [{ key: 'TC-1' }] });
    expect(await bad).toEqual({ ok: false, failure: 'error' });
    const refused = api.items(
      { project: null, range: '30d', metric: 'cost', bucket: null, sprint: null, after: null },
      null,
    );
    http
      .expectOne(() => true)
      .flush({ type: 'account-owner-only' }, { status: 403, statusText: 'Forbidden' });
    expect(await refused).toEqual({ ok: false, failure: 'forbidden' });
  });
});

describe('analyticsFailureOf', () => {
  const http = (status: number) => new HttpErrorResponse({ status, url: ANALYTICS_URL });

  it('maps statuses to the words the page shows', () => {
    expect(analyticsFailureOf(http(0))).toBe('offline');
    expect(analyticsFailureOf(http(403))).toBe('forbidden');
    expect(analyticsFailureOf(http(404))).toBe('not-found');
    expect(analyticsFailureOf(http(422))).toBe('invalid');
    expect(analyticsFailureOf(http(500))).toBe('error');
    expect(analyticsFailureOf(new TimeoutError())).toBe('timeout');
    expect(analyticsFailureOf(new Error('boom'))).toBe('error');
  });
});
