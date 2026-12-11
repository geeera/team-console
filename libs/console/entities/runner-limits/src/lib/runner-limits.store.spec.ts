import { TestBed } from '@angular/core/testing';
import { DEFAULT_LIMIT_POLICY } from '@shared/contracts';
import { RunnerLimitsApi, type LimitsReadResult } from './runner-limits.api';
import { accountLimitsFixture } from './runner-limits.fixture';
import { RunnerLimitsStore } from './runner-limits.store';

const NOW = new Date('2026-12-11T12:00:00.000Z');

function setUp(reads: LimitsReadResult[]) {
  const api = {
    get: vi.fn(
      async () => reads.shift() ?? { ok: false as const, failure: 'error' as const, retryAfterSeconds: null },
    ),
    savePolicy: vi.fn(),
  };
  TestBed.configureTestingModule({
    providers: [RunnerLimitsStore, { provide: RunnerLimitsApi, useValue: api }],
  });
  return { api, store: TestBed.inject(RunnerLimitsStore) };
}

describe('RunnerLimitsStore', () => {
  it('reads the account and is ready', async () => {
    const { store, api } = setUp([{ ok: true, value: accountLimitsFixture(NOW) }]);
    await store.start('acc-1');
    expect(api.get).toHaveBeenCalledWith('acc-1');
    expect(store.status()).toBe('ready');
    expect(store.data()?.runners).toHaveLength(2);
    store.stop();
  });

  it('is forbidden for a member and stops reading', async () => {
    const { store } = setUp([{ ok: false, failure: 'forbidden', retryAfterSeconds: null }]);
    await store.start('acc-1');
    expect(store.status()).toBe('forbidden');
  });

  it('is an error when nothing ever loaded, and keeps the numbers with the reason when a refresh fails', async () => {
    const { store } = setUp([
      { ok: false, failure: 'offline', retryAfterSeconds: null },
      { ok: true, value: accountLimitsFixture(NOW) },
      { ok: false, failure: 'rate-limited', retryAfterSeconds: 30 },
    ]);
    await store.start('acc-1');
    expect(store.status()).toBe('error');
    await store.refresh();
    expect(store.status()).toBe('ready');
    await store.refresh();
    expect(store.status()).toBe('ready');
    expect(store.data()).not.toBeNull();
    expect(store.refreshFailure()).toBe('rate-limited');
    expect(store.retryAt()?.getTime()).toBeGreaterThan(Date.now());
    store.stop();
  });

  it('applies a saved policy at once', async () => {
    const { store, api } = setUp([{ ok: true, value: accountLimitsFixture(NOW) }]);
    await store.start('acc-1');
    const saved = {
      policy: { ...DEFAULT_LIMIT_POLICY, enabled: false },
      isDefault: false,
      revision: 1,
      changed: null,
    };
    api.savePolicy.mockResolvedValue({ ok: true, value: saved });
    const result = await store.savePolicy(saved.policy, 0);
    expect(result.ok).toBe(true);
    expect(api.savePolicy).toHaveBeenCalledWith('acc-1', { policy: saved.policy, revision: 0 });
    expect(store.data()?.policy).toEqual(saved);
    store.stop();
  });
});
