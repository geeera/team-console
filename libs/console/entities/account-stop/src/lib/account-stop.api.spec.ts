import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { problemTypeOf } from '@shared/contracts';
import { AccountStopApi, accountResumeUrlOf, accountStopUrlOf } from './account-stop.api';
import {
  ACCOUNT_FIXTURE_ID as id,
  STOP_FIXTURE_ID as stopId,
  stopStatusFixture,
} from './account-stop.fixture';

const at = '2026-12-25T12:05:00.000Z';

describe('AccountStopApi', () => {
  let api: AccountStopApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    api = TestBed.inject(AccountStopApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it.each([
    [201, false],
    [200, true],
  ])('a stop answered %i was already open: %s', async (status, wasOpen) => {
    const pressed = api.stop(id);
    http
      .expectOne({ method: 'POST', url: accountStopUrlOf(id) })
      .flush({ id: stopId, stoppedAt: at, cancelledJobs: 2 }, { status, statusText: 'x' });
    await expect(pressed).resolves.toEqual({
      ok: true,
      value: { id: stopId, stoppedAt: at, cancelledJobs: 2, wasOpen },
    });
  });

  it('sends the stop the owner saw with a resume', async () => {
    const resumed = api.resume(id, stopId);
    const request = http.expectOne({ method: 'POST', url: accountResumeUrlOf(id) });
    expect(request.request.body).toEqual({ stopId });
    request.flush({ id: stopId, stoppedAt: at, resumedAt: at });
    expect((await resumed).ok).toBe(true);
  });

  it.each([
    [403, 'account-owner-only', 'forbidden'],
    [409, 'stop-superseded', 'superseded'],
    [409, 'already-resumed', 'already-resumed'],
    [409, 'account-stop-off', 'switched-off'],
    [429, 'rate-limited', 'unknown'],
    [503, 'unavailable', 'unknown'],
  ])('%i %s is %s', async (status, slug, failure) => {
    const resumed = api.resume(id, stopId);
    http
      .expectOne(accountResumeUrlOf(id))
      .flush({ type: problemTypeOf(slug), title: 'x', status }, { status, statusText: 'x' });
    await expect(resumed).resolves.toEqual({ ok: false, failure });
  });

  it('never takes a lost connection or an unreadable answer for an outcome', async () => {
    const lost = api.stop(id);
    http.expectOne(accountStopUrlOf(id)).error(new ProgressEvent('error'));
    await expect(lost).resolves.toEqual({ ok: false, failure: 'no-answer' });

    const odd = api.stop(id);
    http.expectOne(accountStopUrlOf(id)).flush({ ok: true });
    await expect(odd).resolves.toEqual({ ok: false, failure: 'unknown' });
  });

  it('reads a stop', async () => {
    const status = stopStatusFixture(new Date(at));
    const read = api.read(id);
    http.expectOne({ method: 'GET', url: accountStopUrlOf(id) }).flush(status);
    await expect(read).resolves.toEqual({ ok: true, value: status });
  });
});
