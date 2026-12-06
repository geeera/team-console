import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { TimeoutError } from 'rxjs';
import { AnalyticsApi, ANALYTICS_URL, analyticsFailureOf } from './analytics.api';
import { analyticsFixture } from './analytics.fixture';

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
