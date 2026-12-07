import { Injectable, inject, signal } from '@angular/core';
import type { AnalyticsMetric, AnalyticsRowDto } from '@shared/contracts';
import { AnalyticsApi, type AnalyticsFailure, type AnalyticsRequest } from './analytics.api';

/** One number opened for its rows: a metric over a bucket of the range (`null`: the whole range). */
export interface AnalyticsSlice {
  readonly metric: AnalyticsMetric;
  readonly bucket: number | null;
}

export type AnalyticsDrillStatus = 'idle' | 'loading' | 'ready' | 'error';

/**
 * The drill-down's rows (#783 S4, #1164), in memory and provided per dashboard. Opening a slice starts over; «Ещё»
 * appends the next page by the Worker's cursor and keeps what is shown if it fails. Closing drops every row, so
 * nothing behind a number outlives the panel. A read for a slice that was since closed or replaced never lands.
 */
@Injectable()
export class AnalyticsDrillStore {
  private readonly api = inject(AnalyticsApi);
  private ticket = 0;
  private request: AnalyticsRequest | null = null;

  readonly slice = signal<AnalyticsSlice | null>(null);
  readonly status = signal<AnalyticsDrillStatus>('idle');
  readonly rows = signal<readonly AnalyticsRowDto[]>([]);
  readonly next = signal<string | null>(null);
  readonly failure = signal<AnalyticsFailure | null>(null);
  readonly isLoadingMore = signal(false);

  /** Reads the first page of `slice` within `request`'s scope and range. Never throws. */
  async open(request: AnalyticsRequest, slice: AnalyticsSlice): Promise<void> {
    this.request = request;
    this.slice.set(slice);
    this.rows.set([]);
    this.next.set(null);
    this.failure.set(null);
    this.isLoadingMore.set(false);
    this.status.set('loading');
    await this.read(null);
  }

  /** Appends the next page; nothing to do on the last one or while a read is out. Never throws. */
  async more(): Promise<void> {
    const after = this.next();
    if (after === null || this.status() !== 'ready' || this.isLoadingMore()) {
      return;
    }
    this.isLoadingMore.set(true);
    await this.read(after);
  }

  /** Reads the first page of the open slice again («Повторить»). */
  async retry(): Promise<void> {
    const slice = this.slice();
    if (this.request !== null && slice !== null) {
      await this.open(this.request, slice);
    }
  }

  close(): void {
    this.ticket++;
    this.request = null;
    this.slice.set(null);
    this.rows.set([]);
    this.next.set(null);
    this.failure.set(null);
    this.isLoadingMore.set(false);
    this.status.set('idle');
  }

  private async read(after: string | null): Promise<void> {
    const request = this.request;
    const slice = this.slice();
    if (request === null || slice === null) {
      return;
    }
    const ticket = ++this.ticket;
    const read = await this.api.items({ ...request, ...slice, after });
    if (ticket !== this.ticket) {
      return;
    }
    this.isLoadingMore.set(false);
    if (!read.ok) {
      this.failure.set(read.failure);
      // A failed «Ещё» keeps the rows already shown; only a first page with nothing to show is an error.
      if (after === null) {
        this.status.set('error');
      }
      return;
    }
    this.failure.set(null);
    this.rows.update((rows) => (after === null ? read.value.rows : [...rows, ...read.value.rows]));
    this.next.set(read.value.next);
    this.status.set('ready');
  }
}
