import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { GoalApi, goalUrlOf } from './goal.api';
import { fullGoal } from './goal.fixture';

describe('GoalApi (#1324)', () => {
  function setup(): { api: GoalApi; http: HttpTestingController } {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    return { api: TestBed.inject(GoalApi), http: TestBed.inject(HttpTestingController) };
  }

  it('reads the project’s goal', async () => {
    const { api, http } = setup();
    const read = api.get('my shop');
    http.expectOne('/api/v1/projects/my%20shop/goal').flush(fullGoal);
    expect(await read).toEqual({ ok: true, value: fullGoal });
    expect(goalUrlOf('a/b')).toBe('/api/v1/projects/a%2Fb/goal');
  });

  it('shows nothing of a body of the wrong shape', async () => {
    const { api, http } = setup();
    const read = api.get('shop');
    http.expectOne(goalUrlOf('shop')).flush({ ...fullGoal, sources: {} });
    expect(await read).toMatchObject({ ok: false, failure: 'error' });
  });

  it('keeps a 429’s Retry-After', async () => {
    const { api, http } = setup();
    const read = api.get('shop');
    http
      .expectOne(goalUrlOf('shop'))
      .flush(
        { type: 'https://team-console/problems/github-rate-limit', title: 'x', status: 429 },
        { status: 429, statusText: 'Too Many Requests', headers: { 'Retry-After': '90' } },
      );
    expect(await read).toMatchObject({ ok: false, failure: 'rate-limited', retryAfterSeconds: 90 });
  });

  it.each([
    [403, {}, 'forbidden'],
    [404, {}, 'forbidden'],
    [409, { type: 'https://team-console/problems/github-app-not-installed' }, 'not-installed'],
    [
      409,
      { type: 'https://team-console/problems/github-permission-not-accepted' },
      'permission-not-accepted',
    ],
    [502, {}, 'error'],
  ] as const)('reads a %i %j as %s', async (status, problem, failure) => {
    const { api, http } = setup();
    const read = api.get('shop');
    http.expectOne(goalUrlOf('shop')).flush({ title: 'x', status, ...problem }, { status, statusText: 'x' });
    expect(await read).toMatchObject({ ok: false, failure });
  });

  it('reads no answer as offline', async () => {
    const { api, http } = setup();
    const read = api.get('shop');
    http.expectOne(goalUrlOf('shop')).error(new ProgressEvent('error'), { status: 0 });
    expect(await read).toMatchObject({ ok: false, failure: 'offline' });
  });
});
