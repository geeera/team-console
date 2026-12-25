import { HttpErrorResponse, HttpHeaders, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { problemTypeOf } from '@shared/contracts';
import { TimeoutError } from 'rxjs';
import { GateApi } from './gate.api';
import { gateFailureOf } from './gate-failure';
import { gateFixture, gateSourceStatusFixture, verdictListFixture } from './gate.fixture';

const P = '/api/v1/projects/a%2Fb';

function problem(status: number, type: string): HttpErrorResponse {
  return new HttpErrorResponse({
    status,
    error: { type: problemTypeOf(type), title: 'x', status },
    headers: new HttpHeaders({ 'Content-Type': 'application/problem+json' }),
  });
}

describe('GateApi', () => {
  function setup() {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    return { api: TestBed.inject(GateApi), http: TestBed.inject(HttpTestingController) };
  }

  it('reads the gate and the verdicts under the encoded slug, and refuses a wrong shape', async () => {
    const { api, http } = setup();
    const gate = api.gate('a/b', 7);
    http.expectOne({ method: 'GET', url: `${P}/prs/7/gate` }).flush(gateFixture());
    expect(await gate).toEqual({ ok: true, value: gateFixture() });

    const verdicts = api.verdicts('a/b', 7);
    http
      .expectOne({ method: 'GET', url: `${P}/prs/7/verdicts` })
      .flush({ ...verdictListFixture(), shadow: 'x' });
    expect(await verdicts).toEqual({ ok: false, failure: { kind: 'error', slug: null } });
    http.verify();
  });

  it('asks past the cache with ?fresh=1 when told, and reads an unknown code as unknown (#1556)', async () => {
    const { api, http } = setup();
    const gate = api.gate('a/b', 7, true);
    http
      .expectOne({ method: 'GET', url: `${P}/prs/7/gate?fresh=1` })
      .flush(gateFixture({ missing: ['x'], missing_codes: ['brand-new' as 'qa-none'] }));
    const answer = await gate;
    expect(answer.ok && answer.value.missing_codes).toEqual(['unknown']);

    const pr = api.pullRequest('a/b', 7, true);
    http.expectOne({ method: 'GET', url: `${P}/prs/7?fresh=1` }).flush({});
    expect(await pr).toEqual({ ok: false, failure: { kind: 'error', slug: null } });
    http.verify();
  });

  it('takes an older gate answer without the #1556 fields for a failed read, never a pass', async () => {
    const { api, http } = setup();
    const {
      mergeable: _m,
      draft: _d,
      judged_at: _j,
      missing_codes: _c,
      ...older
    } = gateFixture({ passed: true });
    const gate = api.gate('a/b', 7);
    http.expectOne(`${P}/prs/7/gate`).flush(older);
    expect(await gate).toEqual({ ok: false, failure: { kind: 'error', slug: null } });
    http.verify();
  });

  it('reads the switch’s status and sends exactly {gateSource} to switch it', async () => {
    const { api, http } = setup();
    const status = api.status('a/b');
    http.expectOne({ method: 'GET', url: `${P}/gate-source` }).flush(gateSourceStatusFixture());
    expect(await status).toEqual({ ok: true, value: gateSourceStatusFixture() });

    const set = api.setSource('a/b', 'console');
    const request = http.expectOne({ method: 'PUT', url: `${P}/gate-source` });
    expect(request.request.body).toEqual({ gateSource: 'console' });
    request.flush({ gateSource: 'console' });
    expect(await set).toEqual({ ok: true, value: { gateSource: 'console' } });
    http.verify();
  });

  it('maps a refusal by status and slug, never by the Worker’s text', async () => {
    const { api, http } = setup();
    const set = api.setSource('a/b', 'console');
    http
      .expectOne(`${P}/gate-source`)
      .flush(
        { type: problemTypeOf('owner-only'), title: 'Forbidden', status: 403 },
        { status: 403, statusText: 'Forbidden' },
      );
    expect(await set).toEqual({ ok: false, failure: { kind: 'forbidden', slug: 'owner-only' } });
    http.verify();
  });

  it('reads a held switch’s blockers and counts, dropping anything it does not know (#1137)', () => {
    const held = (extensions: Record<string, unknown>) =>
      new HttpErrorResponse({
        status: 409,
        error: { type: problemTypeOf('gate-source-held'), title: 'Conflict', status: 409, ...extensions },
        headers: new HttpHeaders({ 'Content-Type': 'application/problem+json' }),
      });
    expect(gateFailureOf(held({ blockers: ['role-keys', 'shadow-window'], mergedPrs: 4, days: 2 }))).toEqual({
      kind: 'held',
      slug: 'gate-source-held',
      held: { blockers: ['role-keys', 'shadow-window'], mergedPrs: 4, days: 2 },
    });
    expect(gateFailureOf(held({ blockers: ['<b>x</b>'], mergedPrs: -1, days: 'many' }))).toEqual({
      kind: 'held',
      slug: 'gate-source-held',
      held: { blockers: ['shadow-window'], mergedPrs: 0, days: 0 },
    });
  });

  it.each([
    [problem(404, 'pull-request-not-found'), 'not-found'],
    [problem(409, 'tracker-not-cut-over'), 'not-cut-over'],
    [problem(409, 'something-else'), 'error'],
    [problem(422, 'gate-source-invalid'), 'invalid'],
    [new HttpErrorResponse({ status: 0 }), 'offline'],
    [new TimeoutError(), 'timeout'],
  ])('maps %s to %s', (error, kind) => {
    expect(gateFailureOf(error).kind).toBe(kind);
  });
});
