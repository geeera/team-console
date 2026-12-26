import { LeaseFence } from './lease-fence';

describe('LeaseFence', () => {
  let lapses: number;
  let fence: LeaseFence;

  beforeEach(() => {
    vi.useFakeTimers();
    lapses = 0;
    fence = new LeaseFence({
      leaseMs: 300_000,
      now: () => new Date(),
      onLapse: () => {
        lapses += 1;
      },
    });
  });

  afterEach(() => {
    fence.disarm();
    vi.useRealTimers();
  });

  it('fires before the lease ends when no heartbeat was ever accepted', () => {
    vi.advanceTimersByTime(269_999);
    expect(lapses).toBe(0);
    vi.advanceTimersByTime(1);
    expect(lapses).toBe(1);
  });

  it('counts from when the accepted heartbeat was sent, not from its answer', () => {
    const sentAt = new Date();
    vi.advanceTimersByTime(25_000);
    fence.held(sentAt);
    vi.advanceTimersByTime(245_000);
    expect(lapses).toBe(1);
  });

  it('starts over with each accepted heartbeat, and an older answer that arrives late takes nothing back', () => {
    const older = new Date();
    vi.advanceTimersByTime(60_000);
    fence.held(new Date());
    fence.held(older);
    vi.advanceTimersByTime(269_999);
    expect(lapses).toBe(0);
    vi.advanceTimersByTime(1);
    expect(lapses).toBe(1);
  });

  it('judges a failed heartbeat by the clock, which goes on while the host sleeps', () => {
    fence.check();
    expect(lapses).toBe(0);
    vi.setSystemTime(Date.now() + 15 * 60_000);
    fence.check();
    expect(lapses).toBe(1);
  });

  it('is not stretched by a clock that was set back', () => {
    vi.setSystemTime(Date.now() - 60 * 60_000);
    fence.held(new Date());
    vi.advanceTimersByTime(270_000);
    expect(lapses).toBe(1);
  });

  it('stays quiet once disarmed, also after the job’s last heartbeat', () => {
    fence.disarm();
    fence.held(new Date());
    vi.advanceTimersByTime(600_000);
    fence.check();
    expect(lapses).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
