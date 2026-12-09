import { TestBed } from '@angular/core/testing';
import type { OrchestrationPastRunDto, OrchestrationRunHistoryDto } from '@shared/contracts';
import { OrchestrationApi } from './orchestration.api';
import type { OrchestrationResult } from './orchestration-failure';
import { pastRunFixture, runHistoryFixture } from './orchestration.fixture';
import { PastRunStore, RunHistoryStore } from './run-history.store';

type Pending<T> = { readonly args: string[]; readonly resolve: (answer: OrchestrationResult<T>) => void };

describe('RunHistoryStore and PastRunStore (#1242)', () => {
  let runs: Pending<OrchestrationRunHistoryDto>[];
  let stories: Pending<OrchestrationPastRunDto>[];

  function setup(): { history: RunHistoryStore; past: PastRunStore } {
    runs = [];
    stories = [];
    TestBed.configureTestingModule({
      providers: [
        RunHistoryStore,
        PastRunStore,
        {
          provide: OrchestrationApi,
          useValue: {
            getRuns: (slug: string) =>
              new Promise<OrchestrationResult<OrchestrationRunHistoryDto>>((resolve) =>
                runs.push({ args: [slug], resolve }),
              ),
            getPastRun: (slug: string, runId: string) =>
              new Promise<OrchestrationResult<OrchestrationPastRunDto>>((resolve) =>
                stories.push({ args: [slug, runId], resolve }),
              ),
          },
        },
      ],
    });
    return { history: TestBed.inject(RunHistoryStore), past: TestBed.inject(PastRunStore) };
  }

  it('reads the history once, its runs as the value', async () => {
    const { history } = setup();
    const load = history.load('team-console');
    expect(history.status()).toBe('loading');
    expect(runs[0]?.args).toEqual(['team-console']);
    runs[0]?.resolve({ ok: true, value: { runs: runHistoryFixture() } });
    await load;
    expect(history.status()).toBe('ready');
    expect(history.value()).toEqual(runHistoryFixture());
  });

  it('says why an older run could not be read, and reads it again on retry', async () => {
    const { past } = setup();
    const runId = pastRunFixture().runId;
    const load = past.load('team-console', runId);
    stories[0]?.resolve({ ok: false, failure: { kind: 'not-found', slug: 'run-not-found' } });
    await load;
    expect(past.status()).toBe('error');
    expect(past.failure()).toEqual({ kind: 'not-found', slug: 'run-not-found' });

    const retry = past.retry();
    expect(past.status()).toBe('loading');
    expect(stories[1]?.args).toEqual(['team-console', runId]);
    stories[1]?.resolve({ ok: true, value: pastRunFixture() });
    await retry;
    expect(past.status()).toBe('ready');
    expect(past.failure()).toBeNull();
    expect(past.value()?.runId).toBe(runId);
  });

  it('never lets an answer for a run since left behind land', async () => {
    const { past } = setup();
    const first = past.load('team-console', 'A');
    const second = past.load('team-console', 'B');
    stories[1]?.resolve({ ok: true, value: pastRunFixture({ runId: '01M6YSNJ00000000000000R00B' }) });
    await second;
    stories[0]?.resolve({ ok: true, value: pastRunFixture({ runId: '01M6YSNJ00000000000000R00A' }) });
    await first;
    expect(past.value()?.runId).toBe('01M6YSNJ00000000000000R00B');
  });
});
