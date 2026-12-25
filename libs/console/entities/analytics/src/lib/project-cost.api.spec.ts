import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { ProjectCostDto } from '@shared/contracts';
import { ProjectCostApi, projectCostUrlOf } from './project-cost.api';

const COST: ProjectCostDto = {
  usd: 12.4,
  jobs: 7,
  missing: 0,
  running: 0,
  byFamily: { build: 9.1, check: 3.3 },
  pricing: 'api-estimate',
  detail: null,
};

describe('ProjectCostApi', () => {
  function setup() {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    return { api: TestBed.inject(ProjectCostApi), http: TestBed.inject(HttpTestingController) };
  }

  it('reads a task’s cost by its number', async () => {
    const { api, http } = setup();
    const read = api.get('team console', { kind: 'item', item: 12 });
    const request = http.expectOne((req) => req.url === projectCostUrlOf('team console'));
    expect(request.request.url).toBe('/api/v1/projects/team%20console/cost');
    expect(request.request.params.get('item')).toBe('12');
    request.flush(COST);
    expect(await read).toEqual({ ok: true, value: COST });
  });

  it('reads a sprint’s cost by its number (#1562)', async () => {
    const { api, http } = setup();
    const read = api.get('p', { kind: 'sprint', sprint: 3 });
    const request = http.expectOne(() => true);
    expect(request.request.params.toString()).toBe('sprint=3');
    request.flush(COST);
    expect(await read).toEqual({ ok: true, value: COST });
  });

  it('reads a run’s cost by its id, and refuses a body of the wrong shape', async () => {
    const { api, http } = setup();
    const read = api.get('p', { kind: 'run', run: '01M6YSNJ00000000000000RRN9' });
    const request = http.expectOne(() => true);
    expect(request.request.params.get('run')).toBe('01M6YSNJ00000000000000RRN9');
    request.flush({ ...COST, pricing: 'free', detail: null });
    expect(await read).toEqual({ ok: false, failure: 'error' });
  });

  it('reads a member’s 403 as forbidden, so the row stays away', async () => {
    const { api, http } = setup();
    const read = api.get('p', { kind: 'item', item: 1 });
    http
      .expectOne(() => true)
      .flush({ type: 'account-owner-only' }, { status: 403, statusText: 'Forbidden' });
    expect(await read).toEqual({ ok: false, failure: 'forbidden' });
  });
});
