import { computed, inject, Injectable, signal } from '@angular/core';
import type { DecisionLogEntryDto } from '@shared/contracts';
import { DecisionLogApi } from './decision-log.api';
import {
  decisionApiParamsOf,
  decisionLogFailureOf,
  NO_DECISION_FILTERS,
  type DecisionLogFailure,
  type DecisionLogFilters,
} from './decision-log.model';

/**
 * - `loading` until the first read answered (the skeleton);
 * - `forbidden` — 403 on the first read: no visible project;
 * - `error` — the first read failed (with `failure`);
 * - `ready` with the entries (possibly none: the empty and no-results states).
 */
export type DecisionLogStatus = 'idle' | 'loading' | 'ready' | 'forbidden' | 'error';

/**
 * The decision log as the «Решения» screen reads it (#1327 S3): one page at a time, newest first, for the filters in
 * the URL. A later read that fails keeps the list on screen: a refresh or «Показать ещё» sets `staleSince`, a search
 * sets `searchFailed`. Only the newest read lands, so a slow answer never overwrites a newer one. Never throws.
 */
@Injectable({ providedIn: 'root' })
export class DecisionLogStore {
  private readonly api = inject(DecisionLogApi);
  /** Bumped by every read; an answer for an older number is dropped. */
  private generation = 0;

  readonly status = signal<DecisionLogStatus>('idle');
  readonly entries = signal<readonly DecisionLogEntryDto[]>([]);
  readonly total = signal(0);
  readonly next = signal<string | null>(null);
  readonly filters = signal<DecisionLogFilters>(NO_DECISION_FILTERS);
  readonly failure = signal<DecisionLogFailure | null>(null);
  /** A search or filter read is in flight with a list on screen. */
  readonly searching = signal(false);
  readonly loadingMore = signal(false);
  /** The last search or filter read failed; the previous list stays. */
  readonly searchFailed = signal(false);
  /** When the list on screen was read, if a refresh or «Показать ещё» failed since. */
  readonly staleSince = signal<Date | null>(null);
  /** When the list on screen was read. */
  readonly readAt = signal<Date | null>(null);
  /** Bumped when a read completes, so the page announces the count once per read. */
  readonly completedReads = signal(0);
  /** The entry a focused read opened at, until the next read. */
  readonly focused = signal<number | null>(null);

  readonly hasMore = computed(() => this.next() !== null);

  /** Reads the first page for `filters`, or the page that holds `focus`. */
  async load(filters: DecisionLogFilters, focus: number | null = null): Promise<void> {
    const generation = ++this.generation;
    const hasList = this.status() === 'ready';
    this.filters.set(filters);
    if (hasList) {
      this.searching.set(true);
    } else {
      this.status.set('loading');
    }
    try {
      const page = await this.api.list(decisionApiParamsOf(filters, { focus }));
      if (generation !== this.generation) {
        return;
      }
      this.entries.set(page.decisions);
      this.total.set(page.total);
      this.next.set(page.next);
      this.focused.set(focus);
      this.failure.set(null);
      this.searchFailed.set(false);
      this.staleSince.set(null);
      this.readAt.set(new Date());
      this.status.set('ready');
      this.completedReads.update((count) => count + 1);
    } catch (error: unknown) {
      if (generation !== this.generation) {
        return;
      }
      const failure = decisionLogFailureOf(error);
      this.failure.set(failure);
      if (hasList) {
        this.searchFailed.set(true);
      } else {
        this.status.set(failure.kind === 'forbidden' && focus === null ? 'forbidden' : 'error');
      }
    } finally {
      if (generation === this.generation) {
        this.searching.set(false);
      }
    }
  }

  /** Reads the current filters again with the list kept (on return to the app, back online). */
  async refresh(): Promise<void> {
    if (this.status() !== 'ready') {
      return this.load(this.filters());
    }
    const generation = ++this.generation;
    try {
      const page = await this.api.list(decisionApiParamsOf(this.filters()));
      if (generation !== this.generation) {
        return;
      }
      this.entries.set(page.decisions);
      this.total.set(page.total);
      this.next.set(page.next);
      this.staleSince.set(null);
      this.readAt.set(new Date());
    } catch (error: unknown) {
      if (generation === this.generation) {
        this.failure.set(decisionLogFailureOf(error));
        this.staleSince.set(this.readAt());
      }
    }
  }

  /** «Показать ещё»: the next page appended. Returns the first new entry's id, or `null`. */
  async more(): Promise<number | null> {
    const after = this.next();
    if (after === null || this.loadingMore()) {
      return null;
    }
    const generation = this.generation;
    this.loadingMore.set(true);
    try {
      const page = await this.api.list(decisionApiParamsOf(this.filters(), { after }));
      if (generation !== this.generation) {
        return null;
      }
      const known = new Set(this.entries().map((entry) => entry.id));
      const added = page.decisions.filter((entry) => !known.has(entry.id));
      this.entries.update((rows) => [...rows, ...added]);
      this.total.set(page.total);
      this.next.set(page.next);
      this.staleSince.set(null);
      return added[0]?.id ?? null;
    } catch (error: unknown) {
      if (generation === this.generation) {
        this.failure.set(decisionLogFailureOf(error));
        this.staleSince.set(this.readAt());
      }
      return null;
    } finally {
      this.loadingMore.set(false);
    }
  }
}
