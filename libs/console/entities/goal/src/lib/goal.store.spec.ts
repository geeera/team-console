import { TestBed } from '@angular/core/testing';
import { IDLE_POLL_MS } from '@console/shared/utils';
import type { GoalDto } from '@shared/contracts';
import { GoalApi, type GoalResult } from './goal.api';
import { clearGoal, fullGoal } from './goal.fixture';
import { GoalStore } from './goal.store';

const ok = (value: GoalDto): GoalResult => ({ ok: true, value });
const failed = (
  failure: Extract<GoalResult, { ok: false }>['failure'],
  retryAfterSeconds: number | null = null,
): GoalResult => ({ ok: false, failure, retryAfterSeconds, settingsUrl: null });

describe('GoalStore (#1324 §8)', () => {
  let answers: GoalResult[];
  let calls: string[];
  let visibility: DocumentVisibilityState;

  function setup(): GoalStore {
    answers = [];
    calls = [];
    visibility = 'visible';
    vi.useFakeTimers();
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    TestBed.configureTestingModule({
      providers: [
        GoalStore,
        {
          provide: GoalApi,
          useValue: {
            get: (slug: string): Promise<GoalResult> => {
              calls.push(slug);
              return Promise.resolve(answers.shift() ?? ok(fullGoal));
            },
          },
        },
      ],
    });
    return TestBed.inject(GoalStore);
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reads at once, then once a minute while the page is visible', async () => {
    const store = setup();
    const stop = store.watch('shop');
    expect(store.status()).toBe('loading');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.status()).toBe('ready');
    expect(calls).toEqual(['shop']);
    await vi.advanceTimersByTimeAsync(IDLE_POLL_MS - 1);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
    stop();
  });

  it('reads nothing while hidden and at once on return to the tab', async () => {
    const store = setup();
    const stop = store.watch('shop');
    await vi.advanceTimersByTimeAsync(0);
    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(IDLE_POLL_MS * 3);
    expect(calls).toHaveLength(1);
    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(2);
    stop();
  });

  it('keeps the last answer on a failed refresh; only a failed first read is an error', async () => {
    const store = setup();
    answers.push(ok(fullGoal), failed('offline'));
    const stop = store.watch('shop');
    await vi.advanceTimersByTimeAsync(0);
    await store.refresh();
    expect(store.status()).toBe('ready');
    expect(store.failure()?.failure).toBe('offline');
    expect(store.goal()).toBe(fullGoal);
    answers.push(ok(clearGoal));
    await store.refresh();
    expect(store.failure()).toBeNull();
    expect(store.goal()).toBe(clearGoal);
    stop();

    answers.push(failed('forbidden'));
    const stopAgain = store.watch('other');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.status()).toBe('error');
    expect(store.goal()).toBeNull();
    stopAgain();
  });

  it('holds the poll until a 429’s Retry-After, then reads again by itself', async () => {
    const store = setup();
    answers.push(failed('rate-limited', 120));
    const start = Date.now();
    const stop = store.watch('shop');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.status()).toBe('error');
    expect(store.retryAt()).toBe(start + 120_000);
    // The minute's tick waits for the hold.
    await vi.advanceTimersByTimeAsync(IDLE_POLL_MS);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(120_000 - IDLE_POLL_MS);
    expect(calls).toHaveLength(2);
    expect(store.status()).toBe('ready');
    expect(store.retryAt()).toBeNull();
    stop();
  });

  it('lets Обновить read during a hold', async () => {
    const store = setup();
    answers.push(ok(fullGoal), failed('rate-limited', 300));
    const stop = store.watch('shop');
    await vi.advanceTimersByTimeAsync(0);
    await store.refresh();
    expect(store.retryAt()).not.toBeNull();
    await store.refresh();
    expect(calls).toHaveLength(3);
    stop();
  });

  it('drops a read that lands after the view moved on', async () => {
    const store = setup();
    let release: (value: GoalResult) => void = () => undefined;
    TestBed.inject(GoalApi).get = (slug: string): Promise<GoalResult> => {
      calls.push(slug);
      return new Promise((resolve) => {
        release = resolve;
      });
    };
    const stop = store.watch('shop');
    await vi.advanceTimersByTimeAsync(0);
    stop();
    release(ok(fullGoal));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.goal()).toBeNull();
  });
});
