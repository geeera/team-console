/**
 * A clock specs move by hand (#1320 S2): `now` and `arm` stand in for `Date` and `setTimeout` in the watchers' deps, so
 * minutes of silence or backoff pass without a spec sleeping (architect note §9: CI runs these on a slow macOS host).
 * Timers shorter than `autoFireBelowMs` fire on their own on the next tick, with the clock moved to their due time; the
 * rest wait for `advance`.
 */
export class FakeClock {
  at: number;
  /** Every delay ever armed, in order. */
  readonly armed: number[] = [];
  private timers: { readonly due: number; readonly fire: () => void }[] = [];

  constructor(
    private readonly autoFireBelowMs = 0,
    start = Date.parse('2026-12-10T12:00:00Z'),
  ) {
    this.at = start;
  }

  readonly now = (): Date => new Date(this.at);

  readonly arm = (fire: () => void, ms: number): (() => void) => {
    const timer = { due: this.at + ms, fire };
    this.armed.push(ms);
    this.timers.push(timer);
    if (ms < this.autoFireBelowMs) {
      setImmediate(() => {
        if (this.timers.includes(timer)) {
          this.advance(Math.max(0, timer.due - this.at));
        }
      });
    }
    return () => {
      this.timers = this.timers.filter((pending) => pending !== timer);
    };
  };

  /** Timers still waiting. */
  get pending(): number {
    return this.timers.length;
  }

  /** Moves the clock and fires every timer now due, earliest first. */
  advance(ms: number): void {
    this.at += ms;
    const due = this.timers.filter((timer) => timer.due <= this.at).sort((a, b) => a.due - b.due);
    this.timers = this.timers.filter((timer) => !due.includes(timer));
    for (const timer of due) {
      timer.fire();
    }
  }
}

/** Polls `condition` until it holds; fails after `timeoutMs`. */
export async function until(
  condition: () => boolean,
  timeoutMs = 20_000,
  label = 'a condition',
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${label}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
