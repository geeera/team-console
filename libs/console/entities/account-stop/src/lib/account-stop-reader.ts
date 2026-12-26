import { DestroyRef, DOCUMENT, inject, Injectable, signal } from '@angular/core';
import { IDLE_POLL_MS, LIVE_POLL_MS, startVisiblePoll, type VisiblePoll } from '@console/shared/utils';
import type { AccountStopDetailsDto } from '@shared/contracts';
import { AccountStopApi, type AccountStopFailure } from './account-stop.api';
import { accountStopNewsOf, type AccountStopNews } from './account-stop.model';
import { AccountStopsStore } from './account-stops.store';

/** How long computers that have not answered are asked about every 10 s; a silent one is then likely off. */
export const ACCOUNT_STOP_LIVE_MS = 5 * 60_000;

export type AccountStopReadStatus = 'loading' | 'ready' | 'error';

/**
 * One account's newest stop while its page is open (#1559), provided per component. Reads at once, then every 10 s
 * while a computer has not answered (every minute after five), and whenever the page is shown again or the network
 * returns. A failed read keeps what is shown and says so in `failure`.
 */
@Injectable()
export class AccountStopReader {
  private readonly api = inject(AccountStopApi);
  private readonly stops = inject(AccountStopsStore);
  private readonly document = inject(DOCUMENT);

  readonly status = signal<AccountStopReadStatus>('loading');
  readonly failure = signal<AccountStopFailure | null>(null);
  readonly details = signal<AccountStopDetailsDto | null>(null);
  readonly readAt = signal<Date | null>(null);
  readonly isReading = signal(false);
  /** What the last read brought, for one announcement; a read that changed nothing leaves it. */
  readonly news = signal<AccountStopNews | null>(null);
  /** The stop this page saw open: once lifted, its page says the work was resumed rather than that none is stopped. */
  readonly seenOpen = signal<string | null>(null);

  private accountId: string | null = null;
  private poll: VisiblePoll | null = null;
  private liveUntil = 0;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.poll?.stop());
  }

  async start(accountId: string): Promise<void> {
    this.accountId = accountId;
    this.liveUntil = Date.now() + ACCOUNT_STOP_LIVE_MS;
    this.poll ??= startVisiblePoll(
      this.document,
      () => this.read(),
      (visibility) => (visibility === 'visible' ? this.delay() : null),
      { wakeOnOnline: true },
    );
    await this.poll.runNow();
  }

  /** Reads again now; after a press here the answers are awaited closely again. */
  async refresh(): Promise<void> {
    this.liveUntil = Date.now() + ACCOUNT_STOP_LIVE_MS;
    await this.poll?.runNow();
  }

  private delay(): number {
    const isWaiting = this.details()?.jobs.some((job) => job.state === 'waiting') ?? false;
    return isWaiting && Date.now() < this.liveUntil ? LIVE_POLL_MS : IDLE_POLL_MS;
  }

  private async read(): Promise<void> {
    if (this.accountId === null) {
      return;
    }
    this.isReading.set(true);
    const result = await this.api.read(this.accountId);
    this.isReading.set(false);
    if (!result.ok) {
      this.failure.set(result.failure);
      if (this.status() !== 'ready') {
        this.status.set('error');
      }
      return;
    }
    const { stoppedAt, details } = result.value;
    const before = this.details();
    if (before !== null && details !== null) {
      const news = accountStopNewsOf(before, details);
      if (news !== null) {
        this.news.set(news);
      }
    }
    if (details !== null && stoppedAt !== null) {
      this.seenOpen.set(details.id);
    }
    this.details.set(details);
    this.readAt.set(new Date());
    this.failure.set(null);
    this.status.set('ready');
    this.stops.applyStoppedAt(this.accountId, stoppedAt);
  }
}
