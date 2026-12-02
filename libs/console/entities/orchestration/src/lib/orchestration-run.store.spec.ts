import { TestBed } from '@angular/core/testing';
import { IDLE_POLL_MS, LIVE_POLL_MS } from '@console/shared/utils';
import type { OrchestrationRunDto } from '@shared/contracts';
import { OrchestrationApi } from './orchestration.api';
import type { OrchestrationResult } from './orchestration-failure';
import { idleOrchestrationFixture, orchestrationRunFixture } from './orchestration.fixture';
import { OrchestrationRunStore } from './orchestration-run.store';

type Answer = OrchestrationResult<OrchestrationRunDto>;

const ok = (value: OrchestrationRunDto): Answer => ({ ok: true, value });
const offline: Answer = { ok: false, failure: { kind: 'offline', slug: null } };
const idleRun = (): OrchestrationRunDto =>
  orchestrationRunFixture({
    orchestration: idleOrchestrationFixture(),
    steps: [],
    startedAt: null,
    updatedAt: null,
  });

describe('OrchestrationRunStore', () => {
  let answers: Answer[];
  let calls: string[];
  let visibility: ReturnType<typeof vi.spyOn>;

  function setup(): OrchestrationRunStore {
    answers = [];
    calls = [];
    TestBed.configureTestingModule({
      providers: [
        OrchestrationRunStore,
        {
          provide: OrchestrationApi,
          useValue: {
            getRun: (slug: string): Promise<Answer> => {
              calls.push(slug);
              return Promise.resolve(answers.shift() ?? ok(idleRun()));
            },
          },
        },
      ],
    });
    return TestBed.inject(OrchestrationRunStore);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  });

  afterEach(() => {
    visibility.mockRestore();
    vi.useRealTimers();
  });

  it('reads the story at once, then polls often while a run is on and once a minute when idle', async () => {
    const store = setup();
    answers.push(ok(orchestrationRunFixture()), ok(idleRun()));
    const stop = store.watch('team-console');
    expect(store.status()).toBe('loading');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.status()).toBe('ready');
    expect(store.isActive()).toBe(true);
    expect(store.readAt()).not.toBeNull();

    await vi.advanceTimersByTimeAsync(LIVE_POLL_MS);
    expect(calls).toHaveLength(2);
    expect(store.isActive()).toBe(false);
    await vi.advanceTimersByTimeAsync(IDLE_POLL_MS);
    expect(calls).toHaveLength(3);
    stop();
  });

  it('keeps the last story and its time on a failed refresh; a failed first read is an error', async () => {
    const store = setup();
    answers.push(ok(orchestrationRunFixture()), offline);
    const stop = store.watch('team-console');
    await vi.advanceTimersByTimeAsync(0);
    const readAt = store.readAt();
    await store.refresh();
    expect(store.status()).toBe('ready');
    expect(store.run()).toEqual(orchestrationRunFixture());
    expect(store.readAt()).toBe(readAt);
    expect(store.failure()).toEqual({ kind: 'offline', slug: null });
    stop();

    answers.push(offline);
    const again = store.watch('other');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.status()).toBe('error');
    expect(store.run()).toBeNull();
    again();
  });

  it('drops a read that lands after the view moved to another project', async () => {
    const store = setup();
    let answer: ((value: Answer) => void) | undefined;
    TestBed.inject(OrchestrationApi).getRun = () =>
      new Promise<Answer>((resolve) => {
        answer = resolve;
      });
    const stop = store.watch('first');
    expect(store.refreshing()).toBe(true);
    stop();
    expect(store.refreshing()).toBe(false);
    answer?.(ok(orchestrationRunFixture()));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.run()).toBeNull();
  });
});
