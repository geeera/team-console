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

const page = (ids: number[], next: string | null = null, total = ids.length): DecisionLogListDto => ({
  decisions: ids.map((id) => decisionEntryFixture({ id })),
  next,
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
});
