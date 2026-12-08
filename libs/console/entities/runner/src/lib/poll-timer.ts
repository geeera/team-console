import { signal } from '@angular/core';
import { startVisiblePoll, type VisiblePoll } from '@console/shared/utils';

/** How often a poll reads, and for how long it reads on its own. */
export interface PollRates {
  readonly visibleMs: number;
  readonly hiddenMs: number;
  /** After this long only `checkNow()` reads (`gaveUp` turns true); `null` polls until stopped. */
  readonly limitMs: number | null;
}

/** One read. `isCurrent()` turns false once the poll is stopped or restarted, so a late answer is dropped. */
export type PollRead = (isCurrent: () => boolean) => Promise<void>;

/**
 * An owner-facing poll of Settings › Runners (#634 PR 4, #1059 PR 3), shared by `EnrolmentWatch` and
 * `RunnerCheckWatch`. The timers are the shared `startVisiblePoll` (#1261): a read every `visibleMs` while the page
 * is visible and every `hiddenMs` while it is hidden, one at once when the page is shown again or the network comes
 * back, none before a 429's `Retry-After` has passed (wake-ups included). On top it keeps what the watches show: no
 * timed read after `limitMs` (`gaveUp`), the missed reads in a row and the 429's wait. It knows nothing of what is
 * read: the watch decides when a read is done (`stop()`), answered (`answered()`), refused for now
 * (`rateLimited()`) or missed (`missed()`).
 */
export class PollTimer {
  readonly gaveUp = signal(false);
  /** Reads in a row that got no usable answer; a 429 is an answer and resets it. */
  readonly failedPolls = signal(0);
  /** Seconds the last 429 asked to wait; `null` once a read succeeds again. */
  readonly rateLimitedFor = signal<number | null>(null);

  private poll: VisiblePoll | null = null;
  /** Bumped by every start and stop, so an answer to an older read is dropped. */
  private generation = 0;
  private limitTimer: ReturnType<typeof setTimeout> | null = null;
  /** No read before this (`Date.now()`). It survives a restart: the limit is the caller's, not the target's. */
  private heldUntil = 0;

  constructor(
    private readonly document: Document,
    private readonly read: PollRead,
    /** A read that threw (a bug, never a refusal): reported here, and the poll goes on. */
    private readonly onError: (error: unknown) => void,
  ) {}

  get isActive(): boolean {
    return this.poll !== null;
  }

  /** Starts over at these rates: the first read is one interval away. */
  start(rates: PollRates): void {
    this.reset();
    const generation = this.generation;
    this.poll = startVisiblePoll(
      this.document,
      () => this.tick(generation),
      (visibility) => {
        if (this.gaveUp()) {
          return null;
        }
        return visibility === 'hidden' ? rates.hiddenMs : rates.visibleMs;
      },
      { wakeOnOnline: true },
    );
    this.poll.holdUntil(this.heldUntil);
    if (rates.limitMs !== null) {
      this.limitTimer = setTimeout(() => this.giveUp(), rates.limitMs);
    }
  }

  stop(): void {
    this.reset();
  }

  /** Stops for good; the owner calls it once, on destroy. */
  dispose(): void {
    this.stop();
  }

  /** One read now, whatever the timer says; joins a read already under way. */
  checkNow(): Promise<void> {
    return this.poll?.runNow() ?? Promise.resolve();
  }

  answered(): void {
    this.failedPolls.set(0);
    this.rateLimitedFor.set(null);
  }

  /** A 429: the console answered, so this is not "no connection", and reading sooner would only be refused again. */
  rateLimited(waitMs: number): void {
    this.heldUntil = Date.now() + waitMs;
    this.poll?.holdUntil(this.heldUntil);
    this.failedPolls.set(0);
    this.rateLimitedFor.set(Math.ceil(waitMs / 1000));
  }

  missed(): void {
    this.failedPolls.update((count) => count + 1);
  }

  private async tick(generation: number): Promise<void> {
    const isCurrent = (): boolean => generation === this.generation;
    try {
      await this.read(isCurrent);
    } catch (error: unknown) {
      // A bug in a guard or a signal must not end the polling silently.
      this.onError(error);
      if (isCurrent()) {
        this.missed();
      }
    }
  }

  private giveUp(): void {
    this.limitTimer = null;
    this.gaveUp.set(true);
    this.poll?.reschedule();
  }

  private reset(): void {
    this.generation += 1;
    this.poll?.stop();
    this.poll = null;
    if (this.limitTimer !== null) {
      clearTimeout(this.limitTimer);
      this.limitTimer = null;
    }
    this.gaveUp.set(false);
    this.failedPolls.set(0);
    this.rateLimitedFor.set(null);
  }
}
