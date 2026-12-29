import { TestBed } from '@angular/core/testing';
import type { AccountStopStatusDto } from '@shared/contracts';
import { AccountStopApi, type AccountStopResult } from './account-stop.api';
import { ACCOUNT_FIXTURE_ID, stopJobFixture, stopStatusFixture } from './account-stop.fixture';
import { ACCOUNT_STOP_LIVE_MS, AccountStopReader } from './account-stop-reader';

const NOW = new Date('2026-12-25T12:10:00.000Z');

describe('AccountStopReader', () => {
  let answers: AccountStopResult<AccountStopStatusDto>;
  let reads: number;
  let reader: AccountStopReader;

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    reads = 0;
    TestBed.configureTestingModule({
      providers: [
        AccountStopReader,
        {
          provide: AccountStopApi,
          useValue: {
            read: () => {
              reads += 1;
              return Promise.resolve(answers);
            },
          },
        },
      ],
    });
    reader = TestBed.inject(AccountStopReader);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });

  it('asks every 10 s while a computer is awaited, every minute after five', async () => {
    answers = { ok: true, value: stopStatusFixture(NOW) };
    await reader.start(ACCOUNT_FIXTURE_ID);
    expect(reads).toBe(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reads).toBe(2);
    await vi.advanceTimersByTimeAsync(ACCOUNT_STOP_LIVE_MS);
    const settled = reads;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads).toBe(settled + 1);
  });

  it('asks once a minute when no computer is awaited', async () => {
    answers = { ok: true, value: stopStatusFixture(NOW, { jobs: [] }) };
    await reader.start(ACCOUNT_FIXTURE_ID);
    await vi.advanceTimersByTimeAsync(50_000);
    expect(reads).toBe(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reads).toBe(2);
  });

  it('keeps the last answer when a later read fails, and has news only when a computer answered', async () => {
    answers = { ok: true, value: stopStatusFixture(NOW, { jobs: [stopJobFixture(NOW)] }) };
    await reader.start(ACCOUNT_FIXTURE_ID);
    expect(reader.news()).toBeNull();

    answers = { ok: false, failure: 'unknown' };
    await reader.refresh();
    expect(reader.status()).toBe('ready');
    expect(reader.failure()).toBe('unknown');
    expect(reader.details()?.jobs).toHaveLength(1);

    answers = {
      ok: true,
      value: stopStatusFixture(NOW, {
        jobs: [stopJobFixture(NOW, { state: 'ended', endedAt: NOW.toISOString() })],
      }),
    };
    await reader.refresh();
    expect(reader.failure()).toBeNull();
    expect(reader.news()).toEqual({ ended: 1, runners: ['mac-studio'], stillWaiting: 0, inActions: 0 });
  });

  it('says when the first read failed', async () => {
    answers = { ok: false, failure: 'unknown' };
    await reader.start(ACCOUNT_FIXTURE_ID);
    expect(reader.status()).toBe('error');
  });
});
