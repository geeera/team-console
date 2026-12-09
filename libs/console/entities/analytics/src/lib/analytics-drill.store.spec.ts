import { TestBed } from '@angular/core/testing';
import type { AnalyticsItemsDto } from '@shared/contracts';
import {
  AnalyticsApi,
  type AnalyticsItemsRequest,
  type AnalyticsItemsResult,
  type AnalyticsRequest,
} from './analytics.api';
import { AnalyticsDrillStore } from './analytics-drill.store';
import { ANALYTICS_TOP_ROWS } from './analytics.fixture';

const ALL: AnalyticsRequest = { project: null, range: '30d' };
const [FIRST, SECOND, THIRD] = ANALYTICS_TOP_ROWS;

function page(rows: AnalyticsItemsDto['rows'], next: string | null, truncated = false): AnalyticsItemsResult {
  return {
    ok: true,
    value: {
      metric: 'cost',
      bucket: 1,
      sprint: null,
      outcome: null,
      slot: null,
      truncated,
      costVisible: true,
      rows,
      next,
    },
  };
}

describe('AnalyticsDrillStore', () => {
  let pending: { request: AnalyticsItemsRequest; resolve: (result: AnalyticsItemsResult) => void }[];

  function setup(): AnalyticsDrillStore {
    pending = [];
    TestBed.configureTestingModule({
      providers: [
        AnalyticsDrillStore,
        {
          provide: AnalyticsApi,
          useValue: {
            items: (request: AnalyticsItemsRequest): Promise<AnalyticsItemsResult> =>
              new Promise((resolve) => pending.push({ request, resolve })),
          },
        },
      ],
    });
    return TestBed.inject(AnalyticsDrillStore);
  }

  function answer(result: AnalyticsItemsResult): AnalyticsItemsRequest {
    const next = pending.shift();
    if (next === undefined) {
      throw new Error('no read in flight');
    }
    next.resolve(result);
    return next.request;
  }

  it('reads the first page of a slice within the page’s scope and range', async () => {
    const store = setup();
    const open = store.open(ALL, { metric: 'cost', bucket: 1 });
    expect(store.status()).toBe('loading');
    const request = answer(page(FIRST && SECOND ? [FIRST, SECOND] : [], '2'));
    await open;
    expect(request).toEqual({
      project: null,
      range: '30d',
      metric: 'cost',
      bucket: 1,
      sprint: null,
      outcome: null,
      slot: null,
      after: null,
    });
    expect(store.status()).toBe('ready');
    expect(store.rows()).toHaveLength(2);
    expect(store.next()).toBe('2');
  });

  it("reads a sprint column in its own project's scope, also from every project (#1228)", async () => {
    const store = setup();
    const open = store.open(ALL, {
      metric: 'lead-time',
      bucket: null,
      sprint: { project: 'team-console', number: 14 },
    });
    const request = answer(page([], null));
    await open;
    expect(request).toMatchObject({ project: 'team-console', range: '30d', sprint: 14, bucket: null });
  });

  it('passes an outcome and a load cell on, and says when a sprint was cut short (#1242)', async () => {
    const store = setup();
    const outcome = store.open(ALL, { metric: 'outcomes', bucket: null, outcome: 'lost' });
    expect(answer(page([], null))).toMatchObject({ metric: 'outcomes', outcome: 'lost', slot: null });
    await outcome;
    const slot = { runner: 'r1', day: 3, hour: 14 };
    const load = store.open(ALL, { metric: 'load', bucket: null, slot });
    expect(answer(page([], null))).toMatchObject({ metric: 'load', outcome: null, slot });
    await load;
    expect(store.truncated()).toBe(false);
    const sprint = store.open(ALL, {
      metric: 'lead-time',
      bucket: null,
      sprint: { project: 'team-console', number: 14 },
    });
    answer(page([], null, true));
    await sprint;
    expect(store.truncated()).toBe(true);
    store.close();
    expect(store.truncated()).toBe(false);
  });

  it('appends the next page by its cursor and stops on the last one', async () => {
    const store = setup();
    const open = store.open(ALL, { metric: 'cost', bucket: 1 });
    answer(page(FIRST ? [FIRST] : [], '1'));
    await open;
    const more = store.more();
    expect(store.isLoadingMore()).toBe(true);
    expect(answer(page(THIRD ? [THIRD] : [], null)).after).toBe('1');
    await more;
    expect(store.rows().map((row) => row.key)).toEqual([FIRST?.key, THIRD?.key]);
    expect(store.next()).toBeNull();
    await store.more();
    expect(pending).toHaveLength(0);
  });

  it('keeps the rows shown when «Ещё» fails', async () => {
    const store = setup();
    const open = store.open(ALL, { metric: 'cost', bucket: 1 });
    answer(page(FIRST ? [FIRST] : [], '1'));
    await open;
    const more = store.more();
    answer({ ok: false, failure: 'offline' });
    await more;
    expect(store.status()).toBe('ready');
    expect(store.rows()).toHaveLength(1);
    expect(store.failure()).toBe('offline');
    expect(store.isLoadingMore()).toBe(false);
  });

  it('is an error when the first page fails, and a retry reads it again', async () => {
    const store = setup();
    const open = store.open(ALL, { metric: 'lead-time', bucket: null });
    answer({ ok: false, failure: 'forbidden' });
    await open;
    expect(store.status()).toBe('error');
    const retry = store.retry();
    expect(answer(page([], null)).metric).toBe('lead-time');
    await retry;
    expect(store.status()).toBe('ready');
    expect(store.rows()).toEqual([]);
  });

  it('drops every row on close and ignores a read that lands after it', async () => {
    const store = setup();
    const open = store.open(ALL, { metric: 'cost', bucket: 1 });
    store.close();
    answer(page(FIRST ? [FIRST] : [], null));
    await open;
    expect(store.status()).toBe('idle');
    expect(store.slice()).toBeNull();
    expect(store.rows()).toEqual([]);
  });

  it('lets only the latest slice land', async () => {
    const store = setup();
    const first = store.open(ALL, { metric: 'cost', bucket: 0 });
    const second = store.open(ALL, { metric: 'cost', bucket: 3 });
    answer(page(FIRST ? [FIRST] : [], null));
    answer(page(SECOND ? [SECOND] : [], null));
    await Promise.all([first, second]);
    expect(store.slice()).toEqual({ metric: 'cost', bucket: 3 });
    expect(store.rows().map((row) => row.key)).toEqual([SECOND?.key]);
  });
});
