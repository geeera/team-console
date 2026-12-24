import type { LiveAnnouncer } from '@angular/cdk/a11y';

/** Long enough for files that finish together to be said together, short enough to follow the press. */
export const SETTLE_MS = 150;
/** The next message waits until a screen reader has had time to pick this one up. */
export const HOLD_MS = 1000;

/**
 * Says every message once in the page's polite live region. `LiveAnnouncer` holds one text at a time and replaces it with
 * the next, so files finishing close together would leave only the last one heard: what arrives together is joined, and
 * what arrives while that is being said waits its turn.
 */
export class PoliteQueue {
  private waiting: string[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly announcer: Pick<LiveAnnouncer, 'announce'>) {}

  say(text: string): void {
    this.waiting.push(text);
    this.timer ??= setTimeout(() => this.flush(), SETTLE_MS);
  }

  /** What was not said yet no longer matters: the message went, or its form is gone. */
  clear(): void {
    this.waiting = [];
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private flush(): void {
    this.timer = null;
    if (this.waiting.length === 0) {
      return;
    }
    const text = this.waiting.join('. ');
    this.waiting = [];
    this.timer = setTimeout(() => this.flush(), HOLD_MS);
    void this.announcer.announce(text, 'polite');
  }
}
