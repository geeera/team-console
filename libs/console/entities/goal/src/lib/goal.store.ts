import { DOCUMENT } from '@angular/common';
import { inject, Injectable, signal } from '@angular/core';
import { DEFAULT_RETRY_AFTER_SECONDS } from '@console/shared/api';
import { IDLE_POLL_MS, startVisiblePoll, type VisiblePoll } from '@console/shared/utils';
import type { GoalDto } from '@shared/contracts';
import { GoalApi, type GoalReadFailure } from './goal.api';

export type GoalStatus = 'idle' | 'loading' | 'ready' | 'error';

/**
 * «До цели» of one project (#1324 §8), in memory only and provided per view. Read on arrival, then once a minute while
 * the page is visible (the lists behind it are cached for a minute, so a faster poll shows nothing new), at once on
 * return to the tab and when the network comes back. A failed refresh keeps the last answer and sets `failure`; only a
 * failed first read is `error`. A 429 holds the timer until its `Retry-After` (`retryAt`), and the timer then reads.
 */
@Injectable()
export class GoalStore {
  private readonly api = inject(GoalApi);
  private readonly document = inject(DOCUMENT);
  private poll: VisiblePoll | null = null;
  private ticket = 0;

  readonly slug = signal<string | null>(null);
  readonly status = signal<GoalStatus>('idle');
  readonly goal = signal<GoalDto | null>(null);
  readonly failure = signal<GoalReadFailure | null>(null);
  /** When a rate-limited read is tried again (`Date.now()`); `null` when none is held. */
  readonly retryAt = signal<number | null>(null);

  /** Reads `slug` now and keeps it fresh until the returned function is called. */
  watch(slug: string): () => void {
    this.poll?.stop();
    this.ticket += 1;
    this.slug.set(slug);
    this.goal.set(null);
    this.failure.set(null);
    this.retryAt.set(null);
    this.status.set('loading');
    const poll = startVisiblePoll(
      this.document,
      async () => this.read(),
      (visibility) => {
        if (visibility !== 'visible') {
          return null;
        }
        const retryAt = this.retryAt();
        return retryAt === null ? IDLE_POLL_MS : Math.max(0, retryAt - Date.now());
      },
      { wakeOnOnline: true, runAtStart: true },
    );
    this.poll = poll;
    return () => {
      poll.stop();
      if (this.poll === poll) {
        this.poll = null;
      }
      // A read still on its way must not land in the next project's screen.
      this.ticket += 1;
    };
  }

  /** One read now (Обновить, Повторить); joins a read already under way. Never throws. */
  async refresh(): Promise<void> {
    if (this.poll !== null) {
      await this.poll.runNow();
    }
  }

  private async read(): Promise<void> {
    const slug = this.slug();
    if (slug === null) {
      return;
    }
    const ticket = ++this.ticket;
    const result = await this.api.get(slug);
    if (ticket !== this.ticket) {
      return;
    }
    if (result.ok) {
      this.goal.set(result.value);
      this.failure.set(null);
      this.retryAt.set(null);
      this.status.set('ready');
      return;
    }
    const failure: GoalReadFailure = {
      failure: result.failure,
      retryAfterSeconds: result.retryAfterSeconds,
      settingsUrl: result.settingsUrl,
    };
    this.failure.set(failure);
    if (failure.failure === 'rate-limited') {
      const retryAt = Date.now() + (failure.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS) * 1000;
      this.retryAt.set(retryAt);
      this.poll?.holdUntil(retryAt);
    } else {
      this.retryAt.set(null);
    }
    if (this.status() !== 'ready') {
      this.status.set('error');
    }
  }
}
