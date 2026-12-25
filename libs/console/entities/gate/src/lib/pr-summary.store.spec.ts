import { TestBed } from '@angular/core/testing';
import type { PullRequestSummaryDto } from '@shared/contracts';
import { GateApi } from './gate.api';
import type { GateResult } from './gate-failure';
import { PrSummaryStore } from './pr-summary.store';

interface Call {
  readonly number: number;
  resolve(value: GateResult<PullRequestSummaryDto>): void;
}

const text = (number: number, value: string): GateResult<PullRequestSummaryDto> => ({
  ok: true,
  value: { number, text: value, truncated: false },
});
const failed = (kind: 'error' | 'not-found'): GateResult<PullRequestSummaryDto> => ({
  ok: false,
  failure: { kind, slug: null },
});

describe('PrSummaryStore (#1556 slice 2)', () => {
  let calls: Call[];

  function setup(): PrSummaryStore {
    calls = [];
    TestBed.configureTestingModule({
      providers: [
        PrSummaryStore,
        {
          provide: GateApi,
          useValue: {
            pullRequestSummary: (_slug: string, number: number): Promise<GateResult<PullRequestSummaryDto>> =>
              new Promise((resolve) => calls.push({ number, resolve })),
          },
        },
      ],
    });
    return TestBed.inject(PrSummaryStore);
  }

  const settle = async (): Promise<void> => {
    await Promise.resolve();
    await Promise.resolve();
  };

  it('shows loading, then the text; null text reads as missing', async () => {
    const store = setup();
    store.watch('app', 7);
    expect(store.state()).toEqual({ kind: 'loading' });
    calls[0]?.resolve(text(7, 'Faster board.'));
    await settle();
    expect(store.state()).toEqual({ kind: 'text', text: 'Faster board.', truncated: false });

    store.watch('app', 8);
    calls[1]?.resolve({ ok: true, value: { number: 8, text: null, truncated: false } });
    await settle();
    expect(store.state()).toEqual({ kind: 'missing' });
  });

  it('a failed read is failed, and a 404 (an API without the read) hides the block', async () => {
    const store = setup();
    store.watch('app', 7);
    calls[0]?.resolve(failed('error'));
    await settle();
    expect(store.state()).toEqual({ kind: 'failed' });
    store.watch('app', 7);
    calls[1]?.resolve(failed('not-found'));
    await settle();
    expect(store.state()).toBeNull();
  });

  it('never lets an older answer replace a newer one, nor one of another PR', async () => {
    const store = setup();
    store.watch('app', 7);
    void store.refresh();
    calls[1]?.resolve(text(7, 'newer'));
    await settle();
    calls[0]?.resolve(text(7, 'older'));
    await settle();
    expect(store.state()).toEqual({ kind: 'text', text: 'newer', truncated: false });

    const stop = store.watch('app', 7);
    stop();
    store.watch('app', 9);
    calls[2]?.resolve(text(7, 'PR 7'));
    await settle();
    expect(store.state()).toEqual({ kind: 'loading' });
    calls[3]?.resolve(text(9, 'PR 9'));
    await settle();
    expect(store.state()).toEqual({ kind: 'text', text: 'PR 9', truncated: false });
  });

  it('an old watch’s stop leaves a newer watch reading', async () => {
    const store = setup();
    const stopOld = store.watch('app', 7);
    store.watch('app', 8);
    stopOld();
    calls[1]?.resolve(text(8, 'PR 8'));
    await settle();
    expect(store.state()).toEqual({ kind: 'text', text: 'PR 8', truncated: false });
  });

  it('«Повторить» reads once while one is on its way and clears its busy state when it lands', async () => {
    const store = setup();
    store.watch('app', 7);
    calls[0]?.resolve(failed('error'));
    await settle();
    void store.retry();
    void store.retry();
    expect(calls).toHaveLength(2);
    expect(store.retrying()).toBe(true);
    calls[1]?.resolve(text(7, 'back'));
    await settle();
    expect(store.retrying()).toBe(false);
    expect(store.state()).toEqual({ kind: 'text', text: 'back', truncated: false });
  });
});
