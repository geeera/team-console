import { computed, inject, Injectable, signal } from '@angular/core';
import type { DecisionLogEntryDto, DecisionLogRef } from '@shared/contracts';
import { DecisionLogApi } from './decision-log.api';
import {
  decisionApiParamsOf,
  decisionLogFailureOf,
  NO_DECISION_FILTERS,
  searchQueryOf,
  withoutRefusedFilter,
  withSupersedeLink,
  type DecisionLogFailure,
  type DecisionLogFilters,
} from './decision-log.model';

/** A read refuses at most this many filters in a row (kind, project, then a 422 field) before it is an error. */
const DROPPED_FILTERS_MAX = 4;

/**
 * - `loading` until the first read answered (the skeleton);
 * - `forbidden` — 403 on the first read that no dropped filter explains: no visible project;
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

  /**
   * Reads the first page for `filters`, or the page that holds `focus`. A filter the API refuses (a kind the caller
   * may not filter on, a project it cannot see, a malformed value) is dropped and the rest read again, so a shared or
   * stale URL shows the list rather than an error (UX §5.2); `filters` then holds what was read, for the URL to follow.
   */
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
      const page = await this.readDroppingRefused(filters, focus, generation);
      if (page === null || generation !== this.generation) {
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

  /** One read; each filter the API refuses is dropped (into `filters`) and the read repeated. `null`: superseded. */
  private async readDroppingRefused(
    filters: DecisionLogFilters,
    focus: number | null,
    generation: number,
  ): Promise<Awaited<ReturnType<DecisionLogApi['list']>> | null> {
    let current = filters;
    for (let dropped = 0; ; dropped += 1) {
      try {
        const page = await this.api.list(decisionApiParamsOf(current, { focus }));
        if (focus !== null || page.total > 0 || typeof current.epic !== 'number') {
          return page;
        }
        if (await this.epicHasDecisions(current)) {
          return page;
        }
        if (generation !== this.generation) {
          return null;
        }
        // An epic with no visible decision is dropped like an unknown project (UX §5.2); the API cannot say it is
        // unknown (it would also tell whether a hidden epic exists), so the log's own answer decides.
        current = { ...current, epic: null };
        this.filters.set(current);
      } catch (error: unknown) {
        const narrower =
          focus === null && dropped < DROPPED_FILTERS_MAX
            ? withoutRefusedFilter(current, decisionLogFailureOf(error))
            : null;
        if (narrower === null) {
          throw error;
        }
        if (generation !== this.generation) {
          return null;
        }
        current = narrower;
        this.filters.set(current);
      }
    }
  }

  /** Whether the chosen epic has any decision the caller sees, with the search, kind and item left out. */
  private async epicHasDecisions(filters: DecisionLogFilters): Promise<boolean> {
    const { q, kind, item } = filters;
    if (searchQueryOf(q) === null && kind === null && item === null) {
      return false;
    }
    const probe = await this.api.list({
      ...decisionApiParamsOf({ ...NO_DECISION_FILTERS, project: filters.project, epic: filters.epic }),
      limit: '1',
    });
    return probe.total > 0;
  }

  /**
   * The owner's «Заменено» mark landed (#1327 S5): both entries on screen show the link at once, as the next read
   * would.
   */
  markSuperseded(earlier: DecisionLogRef, later: DecisionLogRef): void {
    this.entries.update((rows) => rows.map((entry) => withSupersedeLink(entry, { earlier, later })));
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
