import { TestBed } from '@angular/core/testing';
import { AnalyticsApi, type AnalyticsRequest, type AnalyticsResult } from './analytics.api';
import { analyticsFixture } from './analytics.fixture';
import { AnalyticsStore } from './analytics.store';

const ALL: AnalyticsRequest = { project: null, range: '30d' };
const PROJECT: AnalyticsRequest = { project: 'team-console', range: '30d' };

describe('AnalyticsStore', () => {
  let pending: { request: AnalyticsRequest; resolve: (result: AnalyticsResult) => void }[];

  function setup(): AnalyticsStore {
    pending = [];
    TestBed.configureTestingModule({
      providers: [
        AnalyticsStore,
        {
          provide: AnalyticsApi,
          useValue: {
            get: (request: AnalyticsRequest): Promise<AnalyticsResult> =>
              new Promise((resolve) => pending.push({ request, resolve })),
          },
        },
      ],
    });
    return TestBed.inject(AnalyticsStore);
  }

  function answer(result: AnalyticsResult): void {
    const next = pending.shift();
    if (next === undefined) {
      throw new Error('no read in flight');
    }
    next.resolve(result);
  }

  it('loads, then shows the numbers with the time they were read', async () => {
    const store = setup();
    const load = store.load(ALL);
    expect(store.status()).toBe('loading');
    answer({ ok: true, value: analyticsFixture() });
    await load;
    expect(store.status()).toBe('ready');
    expect(store.data()).toEqual(analyticsFixture());
    expect(store.readAt()).not.toBeNull();
    expect(store.failure()).toBeNull();
  });

  it('keeps the last numbers when a refresh fails, and says so', async () => {
    const store = setup();
    const first = store.load(ALL);
    answer({ ok: true, value: analyticsFixture() });
    await first;
    const readAt = store.readAt();

    const refresh = store.refresh();
    answer({ ok: false, failure: 'offline' });
    await refresh;

    expect(store.status()).toBe('ready');
    expect(store.data()).toEqual(analyticsFixture());
    expect(store.readAt()).toBe(readAt);
    expect(store.failure()).toBe('offline');
  });

  it('is an error only when nothing was ever loaded', async () => {
    const store = setup();
    const load = store.load(ALL);
    answer({ ok: false, failure: 'forbidden' });
    await load;
    expect(store.status()).toBe('error');
    expect(store.data()).toBeNull();
  });

  it('starts over for another scope and never lets a late answer of the old one land', async () => {
    const store = setup();
    const first = store.load(ALL);
    answer({ ok: true, value: analyticsFixture() });
    await first;

    const old = store.refresh();
    const next = store.load(PROJECT);
    expect(store.status()).toBe('loading');
    expect(store.data()).toBeNull();

    answer({ ok: true, value: analyticsFixture('owner') });
    answer({ ok: true, value: analyticsFixture('project') });
    await Promise.all([old, next]);

    expect(store.request()).toEqual(PROJECT);
    expect(store.data()).toEqual(analyticsFixture('project'));
  });

  it('clears the failure once a refresh succeeds', async () => {
    const store = setup();
    const first = store.load(ALL);
    answer({ ok: true, value: analyticsFixture() });
    await first;
    const failed = store.refresh();
    answer({ ok: false, failure: 'timeout' });
    await failed;

    const retried = store.refresh();
    answer({ ok: true, value: analyticsFixture() });
    await retried;
    expect(store.failure()).toBeNull();
  });
});
