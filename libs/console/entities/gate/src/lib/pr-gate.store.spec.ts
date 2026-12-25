import { TestBed } from '@angular/core/testing';
import type { PullRequestDto, VerdictListDto } from '@shared/contracts';
import { GateApi } from './gate.api';
import type { GateResult } from './gate-failure';
import { GATE_HEAD, gateFixture, verdictListFixture } from './gate.fixture';
import type { GateAnswer } from './gate.model';
import { CI_POLL_MAX_MS, CI_POLL_MS, PrGateStore } from './pr-gate.store';

const APPROVED = { verdict: 'APPROVED', current: true, at: '2026-12-25T10:00:00.000Z' } as const;
const READY: GateAnswer = gateFixture({
  passed: true,
  verdicts: { QA: APPROVED, REVIEW: APPROVED, SECURITY: APPROVED },
  missing: [],
  missing_codes: [],
  mergeable: 'clean',
});
const CI_RUNNING: GateAnswer = {
  ...READY,
  passed: false,
  missing: ['CI'],
  missing_codes: ['ci-pending'],
  ci: { state: 'pending' },
};

const PR: PullRequestDto = {
  number: 7,
  title: 'PR',
  state: 'open',
  draft: false,
  headRef: 'feature/1-x',
  headSha: GATE_HEAD,
  baseRef: 'dev',
  author: null,
  url: 'https://github.com/acme/app/pull/7',
  ci: 'success',
  ciStale: false,
  updatedAt: '2026-12-25T10:00:00.000Z',
  syncedAt: '2026-12-25T10:00:00.000Z',
};

interface Call {
  readonly number: number;
  readonly fresh: boolean;
  resolve(value: GateResult<GateAnswer>): void;
}

describe('PrGateStore (#1556)', () => {
  let calls: Call[];

  function setup(): PrGateStore {
    calls = [];
    vi.useFakeTimers();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    TestBed.configureTestingModule({
      providers: [
        PrGateStore,
        {
          provide: GateApi,
          useValue: {
            pullRequest: (_slug: string, number: number): Promise<GateResult<PullRequestDto>> =>
              Promise.resolve({ ok: true, value: { ...PR, number } }),
            verdicts: (): Promise<GateResult<VerdictListDto>> =>
              Promise.resolve({ ok: true, value: verdictListFixture() }),
            gate: (_slug: string, number: number, fresh = false): Promise<GateResult<GateAnswer>> =>
              new Promise((resolve) => calls.push({ number, fresh, resolve })),
          },
        },
      ],
    });
    return TestBed.inject(PrGateStore);
  }

  const ok = (value: GateAnswer): GateResult<GateAnswer> => ({ ok: true, value });
  const failed: GateResult<GateAnswer> = { ok: false, failure: { kind: 'error', slug: null } };
  async function answer(index: number, value: GateResult<GateAnswer>): Promise<void> {
    calls[index]?.resolve(value);
    await vi.advanceTimersByTimeAsync(0);
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reads at once without ?fresh, and a click reads past the cache', async () => {
    const store = setup();
    const stop = store.watch('app', 7);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.map((call) => call.fresh)).toEqual([false]);
    await answer(0, ok(READY));
    expect(store.readiness()?.kind).toBe('ready');

    const refreshed = store.refresh('refresh');
    expect(store.refreshing()).toBe('refresh');
    await vi.advanceTimersByTimeAsync(0);
    expect(calls[1]?.fresh).toBe(true);
    await answer(1, ok(CI_RUNNING));
    expect(await refreshed).toBe(true);
    expect(store.refreshing()).toBeNull();
    expect(store.readiness()?.kind).toBe('ci-running');
    stop();
  });

  it('a click joining a cached poll drops its answer and reads again with ?fresh', async () => {
    const store = setup();
    const stop = store.watch('app', 7);
    await vi.advanceTimersByTimeAsync(0);
    await answer(0, ok(CI_RUNNING));
    await vi.advanceTimersByTimeAsync(CI_POLL_MS);
    expect(calls[1]?.fresh).toBe(false);

    const refreshed = store.refresh('refresh');
    await answer(1, ok(CI_RUNNING));
    expect(calls[2]?.fresh).toBe(true);
    await answer(2, ok(READY));
    expect(await refreshed).toBe(true);
    expect(store.readiness()?.kind).toBe('ready');
    stop();
  });

  it('keeps the last answer on a failed poll, but shows a failed click', async () => {
    const store = setup();
    const stop = store.watch('app', 7);
    await vi.advanceTimersByTimeAsync(0);
    await answer(0, ok(CI_RUNNING));
    await vi.advanceTimersByTimeAsync(CI_POLL_MS);
    await answer(1, failed);
    expect(store.readiness()?.kind).toBe('ci-running');

    const refreshed = store.refresh('retry');
    await vi.advanceTimersByTimeAsync(0);
    await answer(2, failed);
    expect(await refreshed).toBe(true);
    expect(store.readiness()?.kind).toBe('unchecked');
    stop();
  });

  it('a read of the PR watched before never lands after another is watched', async () => {
    const store = setup();
    store.watch('app', 7);
    await vi.advanceTimersByTimeAsync(0);
    const stop = store.watch('app', 8);
    await vi.advanceTimersByTimeAsync(0);
    await answer(1, ok(READY));
    await answer(0, ok(CI_RUNNING));
    expect(store.view()?.pr.state === 'ok' && store.view()?.pr).toMatchObject({ value: { number: 8 } });
    expect(store.readiness()?.kind).toBe('ready');
    stop();
  });

  it('stops following CI after 20 minutes, and a click starts the wait over', async () => {
    const store = setup();
    const stop = store.watch('app', 7);
    await vi.advanceTimersByTimeAsync(0);
    await answer(0, ok(CI_RUNNING));
    for (let index = 1; index <= CI_POLL_MAX_MS / CI_POLL_MS; index += 1) {
      await vi.advanceTimersByTimeAsync(CI_POLL_MS);
      await answer(index, ok(CI_RUNNING));
    }
    expect(store.autoRefreshOver()).toBe(true);
    const count = calls.length;
    await vi.advanceTimersByTimeAsync(CI_POLL_MS * 3);
    expect(calls).toHaveLength(count);

    const refreshed = store.refresh('refresh');
    await vi.advanceTimersByTimeAsync(0);
    await answer(count, ok(CI_RUNNING));
    await refreshed;
    expect(store.autoRefreshOver()).toBe(false);
    stop();
  });
});
