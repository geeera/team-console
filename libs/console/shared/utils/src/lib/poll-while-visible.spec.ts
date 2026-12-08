import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pollWhileVisible, startVisiblePoll } from './poll-while-visible';

describe('pollWhileVisible', () => {
  let visibility: DocumentVisibilityState;

  beforeEach(() => {
    vi.useFakeTimers();
    visibility = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const setVisibility = (value: DocumentVisibilityState): void => {
    visibility = value;
    document.dispatchEvent(new Event('visibilitychange'));
  };

  it('runs at once, then after each delay the last run asked for', async () => {
    const tick = vi.fn(() => Promise.resolve());
    let delay = 100;
    const stop = pollWhileVisible(document, tick, () => delay);
    await vi.advanceTimersByTimeAsync(0);
    expect(tick).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(100);
    expect(tick).toHaveBeenCalledTimes(2);

    delay = 500;
    await vi.advanceTimersByTimeAsync(100);
    expect(tick).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(499);
    expect(tick).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(tick).toHaveBeenCalledTimes(4);
    stop();
  });

  it('holds while the page is hidden and runs once when it comes back, however many events arrive', async () => {
    const tick = vi.fn(() => Promise.resolve());
    const stop = pollWhileVisible(document, tick, () => 100);
    await vi.advanceTimersByTimeAsync(0);

    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(tick).toHaveBeenCalledTimes(1);

    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(tick).toHaveBeenCalledTimes(2);
    stop();
  });

  it('schedules nothing after stop, even for a run that was in flight', async () => {
    let finish: () => void = () => undefined;
    const tick = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const stop = pollWhileVisible(document, tick, () => 100);
    stop();
    finish();
    await vi.advanceTimersByTimeAsync(1_000);
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(tick).toHaveBeenCalledTimes(1);
  });
});

describe('startVisiblePoll (#1261)', () => {
  let visibility: DocumentVisibilityState;
  const NOW = Date.parse('2026-12-09T10:00:00.000Z');

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    visibility = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const rates = (visibleMs: number, hiddenMs: number | null) => (state: 'visible' | 'hidden') =>
    state === 'visible' ? visibleMs : hiddenMs;

  it('runs first one delay away, and at the hidden rate while the page is hidden', async () => {
    const tick = vi.fn(() => Promise.resolve());
    const poll = startVisiblePoll(document, tick, rates(100, 1_000));
    await vi.advanceTimersByTimeAsync(99);
    expect(tick).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(tick).toHaveBeenCalledTimes(1);

    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(999);
    expect(tick).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(tick).toHaveBeenCalledTimes(2);
    poll.stop();
  });

  it('runs at once when the network comes back only with wakeOnOnline', async () => {
    const quiet = vi.fn(() => Promise.resolve());
    const woken = vi.fn(() => Promise.resolve());
    const quietPoll = startVisiblePoll(document, quiet, rates(10_000, null));
    const wokenPoll = startVisiblePoll(document, woken, rates(10_000, null), { wakeOnOnline: true });
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(quiet).not.toHaveBeenCalled();
    expect(woken).toHaveBeenCalledTimes(1);
    quietPoll.stop();
    wokenPoll.stop();
  });

  it('holds timed runs and wake-ups until holdUntil, but runNow still runs', async () => {
    const tick = vi.fn(() => Promise.resolve());
    const poll = startVisiblePoll(document, tick, rates(100, null), { wakeOnOnline: true });
    poll.holdUntil(NOW + 5_000);
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(4_999);
    expect(tick).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(tick).toHaveBeenCalledTimes(1);

    poll.holdUntil(Date.now() + 5_000);
    await poll.runNow();
    expect(tick).toHaveBeenCalledTimes(2);
    poll.stop();
  });

  it('runs nothing on a timer or a wake-up once the delay is null, until runNow', async () => {
    const tick = vi.fn(() => Promise.resolve());
    let idle = false;
    const poll = startVisiblePoll(document, tick, (state) => (idle ? null : rates(100, null)(state)), {
      wakeOnOnline: true,
    });
    idle = true;
    poll.reschedule();
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(tick).not.toHaveBeenCalled();

    await poll.runNow();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(tick).toHaveBeenCalledTimes(1);
    poll.stop();
  });

  it('joins a run already under way instead of starting a second', async () => {
    let finish: () => void = () => undefined;
    const tick = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const poll = startVisiblePoll(document, tick, rates(100, null));
    const first = poll.runNow();
    const second = poll.runNow();
    expect(second).toBe(first);
    finish();
    await first;
    expect(tick).toHaveBeenCalledTimes(1);
    poll.stop();
  });

  it('keeps polling after a tick that rejects, and the caller of runNow sees the rejection', async () => {
    const tick = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(undefined);
    const poll = startVisiblePoll(document, tick, rates(100, null));
    await expect(poll.runNow()).rejects.toThrow('boom');
    await vi.advanceTimersByTimeAsync(100);
    expect(tick).toHaveBeenCalledTimes(2);
    poll.stop();
  });

  it('stops listening to the page once stopped', async () => {
    const tick = vi.fn(() => Promise.resolve());
    const poll = startVisiblePoll(document, tick, rates(100, 100), { wakeOnOnline: true });
    poll.stop();
    window.dispatchEvent(new Event('online'));
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(tick).not.toHaveBeenCalled();
  });
});
