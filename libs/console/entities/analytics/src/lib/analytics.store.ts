import { Injectable, inject, signal } from '@angular/core';
import type { AnalyticsDto } from '@shared/contracts';
import { AnalyticsApi, type AnalyticsFailure, type AnalyticsRequest } from './analytics.api';

export type AnalyticsStatus = 'idle' | 'loading' | 'ready' | 'error';

function sameRequest(a: AnalyticsRequest | null, b: AnalyticsRequest): boolean {
  return a !== null && a.project === b.project && a.range === b.range;
}

/**
 * The analytics page's numbers (#783 S3), in memory and provided per page. A new scope or range starts over
 * (`loading`, nothing shown from the old one); a failed refresh of the same one keeps the last numbers and their time
 * and only sets `failure` («Не удалось обновить»). Only a failure with nothing to show is `error`.
 */
@Injectable()
export class AnalyticsStore {
  private readonly api = inject(AnalyticsApi);
  private ticket = 0;

  readonly request = signal<AnalyticsRequest | null>(null);
  readonly status = signal<AnalyticsStatus>('idle');
  readonly data = signal<AnalyticsDto | null>(null);
  readonly failure = signal<AnalyticsFailure | null>(null);
  readonly readAt = signal<Date | null>(null);

  /** Reads `request`; the same request again is a refresh that keeps what is on screen. Never throws. */
  async load(request: AnalyticsRequest): Promise<void> {
    if (!sameRequest(this.request(), request)) {
      this.request.set(request);
      this.data.set(null);
      this.readAt.set(null);
      this.failure.set(null);
      this.status.set('loading');
    }
    const ticket = ++this.ticket;
    const read = await this.api.get(request);
    // A read for a scope or range the page has since left must not land on the new one.
    if (ticket !== this.ticket) {
      return;
    }
    if (read.ok) {
      this.data.set(read.value);
      this.failure.set(null);
      this.readAt.set(new Date());
      this.status.set('ready');
      return;
    }
    this.failure.set(read.failure);
    if (this.data() === null) {
      this.status.set('error');
    }
  }

  /** Reads the current request again («Повторить»). */
  async refresh(): Promise<void> {
    const request = this.request();
    if (request !== null) {
      await this.load(request);
    }
  }
}
