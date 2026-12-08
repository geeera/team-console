import { TestBed } from '@angular/core/testing';
import { IDLE_POLL_MS, LIVE_POLL_MS } from '@console/shared/utils';
import type { TeamGraphDto } from '@shared/contracts';
import { TeamGraphApi, type TeamGraphResult } from './team-graph.api';
import { teamGraphFixture } from './team-graph.fixture';
import { TeamGraphStore } from './team-graph.store';

const ok = (value: TeamGraphDto): TeamGraphResult => ({ ok: true, value });
const merged = (n: number, window: 'run' | 'today' = 'run'): TeamGraphDto =>
  teamGraphFixture({ window, merge: { open: 0, passed: 0, waitingVerdicts: 0, blockedCi: 0, merged: n } });

describe('TeamGraphStore', () => {
  let answers: TeamGraphResult[];
  let calls: string[];

  function setup(): TeamGraphStore {
    answers = [];
    calls = [];
    vi.useFakeTimers();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    TestBed.configureTestingModule({
      providers: [
        TeamGraphStore,
        {
          provide: TeamGraphApi,
          useValue: {
            get: (slug: string): Promise<TeamGraphResult> => {
              calls.push(slug);
              return Promise.resolve(answers.shift() ?? ok(teamGraphFixture()));
            },
          },
        },
      ],
    });
    return TestBed.inject(TeamGraphStore);
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reads at once, then live while a run is on and once a minute otherwise', async () => {
    const store = setup();
    answers.push(ok(merged(0, 'run')), ok(merged(0, 'today')));
    const stop = store.watch('tc');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.status()).toBe('ready');
    expect(calls).toEqual(['tc']);
    await vi.advanceTimersByTimeAsync(LIVE_POLL_MS);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(LIVE_POLL_MS);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(IDLE_POLL_MS - LIVE_POLL_MS);
    expect(calls).toHaveLength(3);
    stop();
  });

  it('keeps the last graph on a failed refresh; only a failed first read is an error', async () => {
    const store = setup();
    answers.push(ok(merged(1)), { ok: false, failure: 'offline' });
    const stop = store.watch('tc');
    await vi.advanceTimersByTimeAsync(0);
    await store.refresh();
    expect(store.status()).toBe('ready');
    expect(store.failure()).toBe('offline');
    expect(store.graph()?.merge.merged).toBe(1);
    stop();

    answers.push({ ok: false, failure: 'forbidden' });
    const stopAgain = store.watch('other');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.status()).toBe('error');
    expect(store.graph()).toBeNull();
    stopAgain();
  });

  it('counts merges seen between two reads for the stamp, never on the first read', async () => {
    const store = setup();
    answers.push(ok(merged(2)), ok(merged(3)), ok(merged(3)));
    const stop = store.watch('tc');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.mergedSinceLastRead()).toBe(0);
    await store.refresh();
    expect(store.mergedSinceLastRead()).toBe(1);
    await store.refresh();
    expect(store.mergedSinceLastRead()).toBe(0);
    stop();
  });

  it('drops a read that lands after the watch stopped', async () => {
    const store = setup();
    let release: (value: TeamGraphResult) => void = () => undefined;
    TestBed.inject(TeamGraphApi).get = () => new Promise((resolve) => (release = resolve));
    const stop = store.watch('tc');
    stop();
    release(ok(merged(9)));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.graph()).toBeNull();
  });
});
