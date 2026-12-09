import { Injectable, inject, signal } from '@angular/core';
import type {
  AnalyticsLoadSlotDto,
  AnalyticsMetric,
  AnalyticsOutcome,
  AnalyticsRowDto,
} from '@shared/contracts';
import { AnalyticsApi, type AnalyticsFailure, type AnalyticsRequest } from './analytics.api';

/** A column of «Влито по спринтам»: a sprint of one project, also on the account scope. */
export interface AnalyticsSprintRef {
  readonly project: string;
  readonly number: number;
}

/**
 * One number opened for its rows: a metric over a bucket of the range (`null`: the whole range), a sprint's done
 * items (#1228), the jobs that ended one way, or one cell of a runner's load strip (#1242).
 */
export interface AnalyticsSlice {
  readonly metric: AnalyticsMetric;
  readonly bucket: number | null;
  readonly sprint?: AnalyticsSprintRef | null;
  readonly outcome?: AnalyticsOutcome | null;
  readonly slot?: AnalyticsLoadSlotDto | null;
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
  /** The sprint's read stopped at its cap (#1242): the list ends short of the column's count. */
  readonly truncated = signal(false);

  /** Reads the first page of `slice` within `request`'s scope and range. Never throws. */
  async open(request: AnalyticsRequest, slice: AnalyticsSlice): Promise<void> {
    this.request = request;
    this.slice.set(slice);
    this.rows.set([]);
    this.next.set(null);
    this.failure.set(null);
    this.isLoadingMore.set(false);
    this.truncated.set(false);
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
    this.truncated.set(false);
    this.status.set('idle');
  }

  private async read(after: string | null): Promise<void> {
    const request = this.request;
    const slice = this.slice();
    if (request === null || slice === null) {
      return;
    }
    const ticket = ++this.ticket;
    const sprint = slice.sprint ?? null;
    // A sprint number names a sprint of one project: its rows are read in that project's scope.
    const read = await this.api.items({
      ...request,
      project: sprint?.project ?? request.project,
      metric: slice.metric,
      bucket: slice.bucket,
      sprint: sprint?.number ?? null,
      outcome: slice.outcome ?? null,
      slot: slice.slot ?? null,
      after,
    });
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
    this.truncated.set(read.value.truncated);
    this.status.set('ready');
  }
}
