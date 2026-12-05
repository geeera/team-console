import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { TimeoutError } from 'rxjs';
import { deviceTimezoneOf, TeamGraphApi, teamGraphFailureOf, teamGraphUrlOf } from './team-graph.api';
import { teamGraphFixture } from './team-graph.fixture';

describe('TeamGraphApi', () => {
  function setup() {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    return { api: TestBed.inject(TeamGraphApi), http: TestBed.inject(HttpTestingController) };
  }

  it('reads the graph for the device’s zone, the slug encoded', async () => {
    const { api, http } = setup();
    const read = api.get('a b', 'Europe/Moscow');
    const request = http.expectOne((req) => req.url === '/api/v1/projects/a%20b/team/graph');
    expect(request.request.params.get('tz')).toBe('Europe/Moscow');
    request.flush(teamGraphFixture());
    expect(await read).toEqual({ ok: true, value: teamGraphFixture() });
  });

  it('omits the zone rather than sending it empty', async () => {
    const { api, http } = setup();
    const read = api.get('tc', null);
    const request = http.expectOne((req) => req.url === teamGraphUrlOf('tc'));
    expect(request.request.params.has('tz')).toBe(false);
    request.flush(teamGraphFixture());
    expect((await read).ok).toBe(true);
  });

  it('never shows an answer of the wrong shape', async () => {
    const { api, http } = setup();
    const read = api.get('tc', null);
    http.expectOne(() => true).flush({ ...teamGraphFixture(), window: 'sprint' });
    expect(await read).toEqual({ ok: false, failure: 'error' });
  });

  it('says why a read failed', async () => {
    const { api, http } = setup();
    const read = api.get('tc', null);
    http.expectOne(() => true).flush({ type: 'project-not-found' }, { status: 404, statusText: 'Not Found' });
    expect(await read).toEqual({ ok: false, failure: 'not-found' });
  });
});

describe('teamGraphFailureOf', () => {
  const http = (status: number) => new HttpErrorResponse({ status, url: '/api/v1/projects/tc/team/graph' });

  it('maps statuses to the words the screen shows', () => {
    expect(teamGraphFailureOf(http(0))).toBe('offline');
    expect(teamGraphFailureOf(http(403))).toBe('forbidden');
    expect(teamGraphFailureOf(http(404))).toBe('not-found');
    expect(teamGraphFailureOf(http(500))).toBe('error');
    expect(teamGraphFailureOf(new TimeoutError())).toBe('timeout');
    expect(teamGraphFailureOf(new Error('boom'))).toBe('error');
  });
});

describe('deviceTimezoneOf', () => {
  const intlWith = (timeZone: string): Pick<typeof Intl, 'DateTimeFormat'> =>
    ({
      DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone }) }),
    }) as unknown as Pick<typeof Intl, 'DateTimeFormat'>;

  it('gives the zone the Worker accepts, or none', () => {
    expect(deviceTimezoneOf(intlWith('Europe/Moscow'))).toBe('Europe/Moscow');
    expect(deviceTimezoneOf(intlWith(''))).toBeNull();
    expect(deviceTimezoneOf(intlWith('../etc'))).toBeNull();
  });
});
