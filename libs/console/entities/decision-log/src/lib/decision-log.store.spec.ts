import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import type { DecisionLogListDto } from '@shared/contracts';
import { DecisionLogApi } from './decision-log.api';
import { decisionEntryFixture } from './decision-log.fixture';
import { NO_DECISION_FILTERS } from './decision-log.model';
import { DecisionLogStore } from './decision-log.store';

type Answer = DecisionLogListDto | HttpErrorResponse | Promise<DecisionLogListDto>;

class FakeDecisionLogApi {
  readonly answers: Answer[] = [];
  readonly calls: Record<string, string>[] = [];

  async list(params: Readonly<Record<string, string>>): Promise<DecisionLogListDto> {
    this.calls.push({ ...params });
    const answer = this.answers.shift();
    if (answer === undefined) {
      throw new Error('no answer queued');
    }
    if (answer instanceof HttpErrorResponse) {
      throw answer;
    }
    return answer;
  }
}

const page = (
  ids: number[],
  next: string | null = null,
  total = ids.length,
  prev: string | null = null,
): DecisionLogListDto => ({
  decisions: ids.map((id) => decisionEntryFixture({ id })),
  next,
  prev,
  total,
});

describe('DecisionLogStore', () => {
  let api: FakeDecisionLogApi;
  let store: DecisionLogStore;

  beforeEach(() => {
    api = new FakeDecisionLogApi();
    TestBed.configureTestingModule({ providers: [{ provide: DecisionLogApi, useValue: api }] });
    store = TestBed.inject(DecisionLogStore);
  });

  it('reads the first page and its total', async () => {
    api.answers.push(page([3, 2], '2026-12-01T10:00:00Z/2', 5));
    await store.load(NO_DECISION_FILTERS);
    expect(store.status()).toBe('ready');
    expect(store.entries().map((entry) => entry.id)).toEqual([3, 2]);
    expect(store.total()).toBe(5);
    expect(store.hasMore()).toBe(true);
  });

  it('tells a forbidden first read from a failed one', async () => {
    api.answers.push(new HttpErrorResponse({ status: 403 }));
    await store.load(NO_DECISION_FILTERS);
    expect(store.status()).toBe('forbidden');
    api.answers.push(new HttpErrorResponse({ status: 0 }));
    await store.load(NO_DECISION_FILTERS);
    expect(store.status()).toBe('error');
    expect(store.failure()?.kind).toBe('offline');
  });

  it('keeps the list when a search fails, and drops an answer a newer read overtook', async () => {
    api.answers.push(page([1]));
    await store.load(NO_DECISION_FILTERS);
    api.answers.push(new HttpErrorResponse({ status: 503 }));
    await store.load({ ...NO_DECISION_FILTERS, q: 'r2' });
    expect(store.searchFailed()).toBe(true);
    expect(store.entries().map((entry) => entry.id)).toEqual([1]);

    let resolveSlow!: (value: DecisionLogListDto) => void;
    api.answers.push(new Promise((resolve) => (resolveSlow = resolve)));
    api.answers.push(page([9]));
    const slow = store.load({ ...NO_DECISION_FILTERS, q: 'ab' });
    await store.load({ ...NO_DECISION_FILTERS, q: 'abc' });
    resolveSlow(page([8]));
    await slow;
    expect(store.entries().map((entry) => entry.id)).toEqual([9]);
    expect(store.searchFailed()).toBe(false);
  });

  it('appends the next page, and marks the list stale when it fails', async () => {
    api.answers.push(page([3, 2], '2026-12-01T10:00:00Z/2', 3));
    await store.load({ ...NO_DECISION_FILTERS, project: 'tc' });
    api.answers.push(page([1], null, 3));
    expect(await store.more()).toBe(1);
    expect(api.calls.at(-1)).toEqual({ project: 'tc', after: '2026-12-01T10:00:00Z/2' });
    expect(store.entries().map((entry) => entry.id)).toEqual([3, 2, 1]);
    expect(store.hasMore()).toBe(false);

    api.answers.push(new HttpErrorResponse({ status: 0 }));
    await store.refresh();
    expect(store.staleSince()).not.toBeNull();
    expect(store.entries()).toHaveLength(3);
  });

  it('opens at a focused entry with no filters sent', async () => {
    api.answers.push(page([5]));
    await store.load({ ...NO_DECISION_FILTERS, q: 'r2' }, 5);
    expect(api.calls[0]).toEqual({ focus: '5' });
    expect(store.focused()).toBe(5);
  });

  const problem = (status: number, slug: string, extra: Record<string, unknown> = {}) =>
    new HttpErrorResponse({
      status,
      error: { type: `https://team-console/problems/${slug}`, title: 'x', status, ...extra },
    });

  it('drops a kind a member may not filter on and reads the rest (UX §5.2)', async () => {
    api.answers.push(problem(403, 'account-owner-only'));
    api.answers.push(page([4]));
    await store.load({ ...NO_DECISION_FILTERS, kind: 'access', q: 'r2' });
    expect(store.status()).toBe('ready');
    expect(store.entries().map((entry) => entry.id)).toEqual([4]);
    expect(store.filters()).toEqual({ ...NO_DECISION_FILTERS, q: 'r2' });
    expect(api.calls).toEqual([{ kind: 'access', q: 'r2' }, { q: 'r2' }]);
  });

  it('drops an unknown or hidden project with the epic number and item that need it', async () => {
    api.answers.push(problem(404, 'project-not-found'));
    api.answers.push(page([5]));
    await store.load({ ...NO_DECISION_FILTERS, project: 'gone', epic: 40, item: 7, kind: 'scope' });
    expect(store.status()).toBe('ready');
    expect(store.filters()).toEqual({ ...NO_DECISION_FILTERS, kind: 'scope' });
    expect(api.calls.at(-1)).toEqual({ kind: 'scope' });
  });

  it('drops an epic with no decision for the project, like an unknown project (UX §5.2)', async () => {
    api.answers.push(page([]));
    api.answers.push(page([8, 9]));
    await store.load({ ...NO_DECISION_FILTERS, project: 'tc', epic: 99 });
    expect(store.status()).toBe('ready');
    expect(store.entries().map((entry) => entry.id)).toEqual([8, 9]);
    expect(store.filters()).toEqual({ ...NO_DECISION_FILTERS, project: 'tc' });
    expect(api.calls).toEqual([{ project: 'tc', epic: '99' }, { project: 'tc' }]);
  });

  it('keeps an epic that has decisions when only the search or kind matched nothing', async () => {
    api.answers.push(page([]));
    api.answers.push(page([8], null, 1));
    await store.load({ ...NO_DECISION_FILTERS, project: 'tc', epic: 40, q: 'zzz' });
    expect(store.filters()).toEqual({ ...NO_DECISION_FILTERS, project: 'tc', epic: 40, q: 'zzz' });
    expect(store.entries()).toEqual([]);
    expect(api.calls).toEqual([
      { project: 'tc', epic: '40', q: 'zzz' },
      { project: 'tc', epic: '40', limit: '1' },
    ]);
  });

  it('drops an epic the search narrowed to nothing when the epic itself holds no decision', async () => {
    api.answers.push(page([]));
    api.answers.push(page([]));
    api.answers.push(page([3]));
    await store.load({ ...NO_DECISION_FILTERS, project: 'tc', epic: 99, q: 'r2' });
    expect(store.filters()).toEqual({ ...NO_DECISION_FILTERS, project: 'tc', q: 'r2' });
    expect(store.entries().map((entry) => entry.id)).toEqual([3]);
  });

  it('asks no second time for a one-letter search, which the first read never sent', async () => {
    api.answers.push(page([]));
    api.answers.push(page([4]));
    await store.load({ ...NO_DECISION_FILTERS, project: 'tc', epic: 99, q: 'r' });
    expect(api.calls).toEqual([{ project: 'tc', epic: '99' }, { project: 'tc' }]);
  });

  it('leaves «Без эпика» and an epic-less read alone when nothing matches', async () => {
    api.answers.push(page([]));
    await store.load({ ...NO_DECISION_FILTERS, project: 'tc', epic: 'none' });
    expect(store.filters().epic).toBe('none');
    api.answers.push(page([]));
    await store.load({ ...NO_DECISION_FILTERS, q: 'zzz' });
    expect(api.calls).toHaveLength(2);
  });

  it('drops a filter a 422 names, and drops one filter after another', async () => {
    api.answers.push(problem(403, 'account-owner-only'));
    api.answers.push(problem(422, 'query-invalid', { field: 'project' }));
    api.answers.push(page([6]));
    await store.load({ ...NO_DECISION_FILTERS, project: 'x', kind: 'money' });
    expect(store.status()).toBe('ready');
    expect(store.filters()).toEqual(NO_DECISION_FILTERS);
  });

  it('keeps a 403 or 404 no filter explains an error, never a silent empty list', async () => {
    api.answers.push(problem(404, 'project-not-found'));
    await store.load(NO_DECISION_FILTERS);
    expect(store.status()).toBe('error');
    api.answers.push(problem(403, 'owner-only'));
    await store.load({ ...NO_DECISION_FILTERS, kind: 'scope' });
    expect(store.status()).toBe('forbidden');
    expect(store.filters()).toEqual({ ...NO_DECISION_FILTERS, kind: 'scope' });
  });

  describe('a focused page (#1445)', () => {
    const PREV = '2026-12-05T10:00:00.000Z/20';

    it('prepends the newer pages above it, with no repeat and no gap, and keeps the total', async () => {
      api.answers.push(page([20, 19], '2026-12-04T10:00:00.000Z/19', 30, PREV));
      await store.load({ ...NO_DECISION_FILTERS, q: 'r2' }, 20);
      expect(store.hasNewer()).toBe(true);
      expect(store.filters()).toEqual(NO_DECISION_FILTERS);

      // The API's page above may overlap the top of the list after new entries; the repeat is dropped.
      api.answers.push(page([22, 21, 20], null, 31, '2026-12-07T10:00:00.000Z/22'));
      expect(await store.newer()).toBe(22);
      expect(api.calls.at(-1)).toEqual({ before: PREV });
      expect(store.entries().map((entry) => entry.id)).toEqual([22, 21, 20, 19]);
      expect(store.total()).toBe(31);
      expect(store.hasNewer()).toBe(true);
      expect(store.hasMore()).toBe(true);

      api.answers.push(page([23], null, 31, null));
      await store.newer();
      expect(store.entries().map((entry) => entry.id)).toEqual([23, 22, 21, 20, 19]);
      expect(store.hasNewer()).toBe(false);
      expect(await store.newer()).toBeNull();
      expect(api.calls).toHaveLength(3);
    });

    it('reads the focused page again on a refresh, never the first page', async () => {
      api.answers.push(page([20, 19], null, 30, PREV));
      await store.load(NO_DECISION_FILTERS, 20);
      api.answers.push(page([20, 19], null, 30, PREV));
      await store.refresh();
      expect(api.calls.at(-1)).toEqual({ focus: '20' });
      expect(store.entries().map((entry) => entry.id)).toEqual([20, 19]);
      expect(store.hasNewer()).toBe(true);
      expect(store.focused()).toBe(20);
    });

    it('keeps the newer entries already shown, and their cursor, when a refresh reads the focused page again', async () => {
      api.answers.push(page([20, 19], null, 30, PREV));
      await store.load(NO_DECISION_FILTERS, 20);
      api.answers.push(page([22, 21], null, 30, '2026-12-07T10:00:00.000Z/22'));
      await store.newer();
      api.answers.push(page([21, 20, 19], null, 31, PREV));
      await store.refresh();
      expect(store.entries().map((entry) => entry.id)).toEqual([22, 21, 20, 19]);
      expect(store.total()).toBe(31);
      expect(store.hasNewer()).toBe(true);
      api.answers.push(page([23], null, 31, null));
      await store.newer();
      expect(api.calls.at(-1)).toEqual({ before: '2026-12-07T10:00:00.000Z/22' });
      expect(store.entries().map((entry) => entry.id)).toEqual([23, 22, 21, 20, 19]);
    });

    it('marks the list stale when the newer page fails, keeping what is shown', async () => {
      api.answers.push(page([20], null, 30, PREV));
      await store.load(NO_DECISION_FILTERS, 20);
      api.answers.push(new HttpErrorResponse({ status: 0 }));
      expect(await store.newer()).toBeNull();
      expect(store.staleSince()).not.toBeNull();
      expect(store.entries().map((entry) => entry.id)).toEqual([20]);
      expect(store.hasNewer()).toBe(true);
    });

    it('a later unfiltered read is the first page again, with nothing above it', async () => {
      api.answers.push(page([20], null, 30, PREV));
      await store.load(NO_DECISION_FILTERS, 20);
      api.answers.push(page([30, 29]));
      await store.load(NO_DECISION_FILTERS);
      expect(store.focused()).toBeNull();
      expect(store.hasNewer()).toBe(false);
      api.answers.push(page([30, 29]));
      await store.refresh();
      expect(api.calls.at(-1)).toEqual({});
    });
  });

  it("sends kind=none for the owner's «Без вида», and drops it when the API says it is not the caller's", async () => {
    api.answers.push(page([7]));
    await store.load({ ...NO_DECISION_FILTERS, kind: 'none' });
    expect(api.calls.at(-1)).toEqual({ kind: 'none' });
    api.answers.push(problem(403, 'account-owner-only'));
    api.answers.push(page([8]));
    await store.load({ ...NO_DECISION_FILTERS, kind: 'none', project: 'tc' });
    expect(store.filters()).toEqual({ ...NO_DECISION_FILTERS, project: 'tc' });
  });

  it('tells a failed search from a failed filter read, and a search over the cap from both', async () => {
    api.answers.push(page([1]));
    await store.load(NO_DECISION_FILTERS);
    api.answers.push(new HttpErrorResponse({ status: 503 }));
    await store.load({ ...NO_DECISION_FILTERS, project: 'tc' });
    expect(store.failedChange()).toBe('filter');
    expect(store.queryTooLong()).toBe(false);

    api.answers.push(new HttpErrorResponse({ status: 503 }));
    await store.load({ ...NO_DECISION_FILTERS, q: 'r2' });
    expect(store.failedChange()).toBe('search');
    // Retrying the same failed search is still a search.
    api.answers.push(new HttpErrorResponse({ status: 503 }));
    await store.load({ ...NO_DECISION_FILTERS, q: 'r2' });
    expect(store.failedChange()).toBe('search');

    api.answers.push(problem(422, 'query-invalid', { field: 'q' }));
    await store.load({ ...NO_DECISION_FILTERS, q: 'x'.repeat(201) });
    expect(store.queryTooLong()).toBe(true);
    expect(store.searchFailed()).toBe(true);
    expect(store.entries().map((entry) => entry.id)).toEqual([1]);
    expect(api.calls).toHaveLength(5);

    api.answers.push(page([2]));
    await store.load(NO_DECISION_FILTERS);
    expect(store.queryTooLong()).toBe(false);
    expect(store.searchFailed()).toBe(false);
  });

  it('draws a stored «Заменено» mark on both entries at once', async () => {
    api.answers.push(page([2, 1]));
    await store.load(NO_DECISION_FILTERS);
    const earlier = { id: 1, decidedAt: '2026-12-01T10:00:00.000Z', ownerSaid: 'Берём D1' };
    const later = { id: 2, decidedAt: '2026-12-05T10:00:00.000Z', ownerSaid: 'Переходим на R2' };
    store.markSuperseded(earlier, later);
    store.markSuperseded(earlier, later);
    const [newer, older] = store.entries();
    expect(older?.supersededBy).toEqual([later]);
    expect(newer?.supersedes).toEqual([earlier]);
  });
});
