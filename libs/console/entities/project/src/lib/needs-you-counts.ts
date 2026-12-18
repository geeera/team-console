import { DOCUMENT } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { computed, ErrorHandler, inject, Injectable, signal } from '@angular/core';
import { httpFailureOf, retryAtOf, type HttpFailureTable } from '@console/shared/api';
import type { NeedsYouItemDto } from '@shared/contracts';
import { firstValueFrom } from 'rxjs';
import { ProjectsStore } from './projects.store';
import { AnsweredItems } from './answered-items';

export const NEEDS_YOU_URL = '/api/v1/needs-you';
/** Badges are a hint, not a feed: one poll a minute while the app is visible is enough. */
export const NEEDS_YOU_REFRESH_MS = 60_000;

/**
 * A setup page the console links to: an https page on github.com itself, read by the URL parser rather than by its
 * prefix (#1423 S9b), so credentials, a port or a look-alike host never pass; `null` for anything else.
 */
function githubPageOf(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    // Not a URL at all (`URL.canParse` is Safari 17+, and iOS 16.4 is supported): nothing to link to.
    return null;
  }
  const isGitHub =
    url.protocol === 'https:' &&
    url.hostname === 'github.com' &&
    url.port === '' &&
    url.username === '' &&
    url.password === '';
  return isGitHub ? url.href : null;
}

/**
 * Why a refresh got no counts. Every kind keeps the last counts: a stale badge beats a flickering one, and a badge
 * never shows an error of its own.
 * - `rate` — 429: polls skip until its Retry-After (or a minute) has passed;
 * - `session-expired` — polling stops until the next `start()`: every poll would fail the same way, and the app root
 *   already shows «Сессия истекла»;
 * - `offline`, `unavailable` — no answer, or any other answer (not deployed yet, 5xx): the next poll tries again;
 * - `unexpected` — not an HTTP failure, a bug: reported to the `ErrorHandler`, then treated as `unavailable`.
 */
export type NeedsYouFailure = 'rate' | 'session-expired' | 'offline' | 'unavailable' | 'unexpected';

const NEEDS_YOU_FAILURES: HttpFailureTable<NeedsYouFailure> = {
  unexpected: 'unexpected',
  sessionExpired: 'session-expired',
  offline: 'offline',
  byStatus: { 429: 'rate' },
  otherwise: 'unavailable',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** One waiting item as the badges need it: its project and, when the body carries it, its issue number. */
export interface NeedsYouRef {
  readonly slug: NeedsYouItemDto['project']['slug'];
  readonly number: NeedsYouItemDto['number'] | null;
}

/**
 * The waiting items of a `GET /api/v1/needs-you` body (`NeedsYouDto`: `{ items }`, each tagged with
 * `project: { slug, name }`). Tolerant on purpose — a bare array or a slug string also count, anything else is
 * ignored — so a badge never breaks the shell.
 */
export function needsYouRefsOf(body: unknown): NeedsYouRef[] {
  const items: unknown = Array.isArray(body) ? body : isRecord(body) ? body['items'] : undefined;
  if (!Array.isArray(items)) {
    return [];
  }
  const refs: NeedsYouRef[] = [];
  for (const item of items) {
    if (!isRecord(item)) {
      continue;
    }
    const project = item['project'];
    const slug = typeof project === 'string' ? project : isRecord(project) ? project['slug'] : undefined;
    if (typeof slug === 'string' && slug !== '') {
      const number = item['number'];
      refs.push({ slug, number: typeof number === 'number' && Number.isSafeInteger(number) ? number : null });
    }
  }
  return refs;
}

/** A project whose setup is unfinished (#1423 C3): where to finish it, when the server names a GitHub page. */
export interface NeedsYouSetup {
  readonly url: string | null;
}

/**
 * The projects of a `GET /api/v1/needs-you` body whose setup is unfinished (`projects[].setup`), by slug. Tolerant like
 * `needsYouRefsOf`; a setup URL off github.com is dropped, the project still counts.
 */
export function needsYouSetupsOf(body: unknown): ReadonlyMap<string, NeedsYouSetup> {
  const projects: unknown = isRecord(body) ? body['projects'] : undefined;
  const setups = new Map<string, NeedsYouSetup>();
  if (!Array.isArray(projects)) {
    return setups;
  }
  for (const project of projects) {
    if (!isRecord(project) || project['setup'] !== true) {
      continue;
    }
    const slug = project['slug'];
    const url = project['setupUrl'];
    if (typeof slug === 'string' && slug !== '') {
      setups.set(slug, { url: githubPageOf(url) });
    }
  }
  return setups;
}

/**
 * Items per project slug. A `Map`, not an object: a slug such as `constructor` or `__proto__` must not meet
 * `Object.prototype`.
 */
export function countNeedsYouBySlug(body: unknown): ReadonlyMap<string, number> {
  return countRefs(needsYouRefsOf(body));
}

function countRefs(refs: readonly NeedsYouRef[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const { slug } of refs) {
    counts.set(slug, (counts.get(slug) ?? 0) + 1);
  }
  return counts;
}

/**
 * Open "needs you" items per project slug, for the switcher badges. A failed refresh keeps the last counts
 * (`NeedsYouFailure`). Items the owner has answered from this device are not counted while GitHub still lists them
 * (`AnsweredItems`).
 */
@Injectable({ providedIn: 'root' })
export class NeedsYouCounts {
  private readonly http = inject(HttpClient);
  private readonly document = inject(DOCUMENT);
  private readonly projects = inject(ProjectsStore);

  private readonly answered = inject(AnsweredItems);
  private readonly errors = inject(ErrorHandler);

  private inFlight: Promise<void> | null = null;
  /** Epoch ms before which polls are skipped after a 429; null when not rate-limited. */
  private pollsResumeAt: number | null = null;
  private stopPolling: (() => void) | null = null;
  private readonly refs = signal<readonly NeedsYouRef[]>([]);
  private readonly setups = signal<ReadonlyMap<string, NeedsYouSetup>>(new Map());

  /** When the last refresh succeeded (epoch ms); null until the first one, so nothing reads 0 before it knows. */
  readonly refreshedAt = signal<number | null>(null);

  readonly counts = computed(() =>
    countRefs(this.refs().filter((ref) => ref.number === null || !this.answered.has(ref.slug, ref.number))),
  );
  /** Active projects only once the list is known: an archived project leaves the badge at once (#24). */
  readonly total = computed(() => {
    const isKnown = this.projects.status() === 'ready';
    return [...this.counts().entries()]
      .filter(([slug]) => !isKnown || this.projects.isActive(slug))
      .reduce((sum, [, count]) => sum + count, 0);
  });

  countOf(slug: string): number {
    return this.counts().get(slug) ?? 0;
  }

  /**
   * The project's unfinished setup from the same poll (#1423 C3), so an empty Questions screen never says the team is
   * at work while it is not set up; `null` once read and set up, `undefined` until the first refresh succeeds.
   */
  setupOf(slug: string): NeedsYouSetup | null | undefined {
    return this.refreshedAt() === null ? undefined : (this.setups().get(slug) ?? null);
  }

  refresh(): Promise<void> {
    if (this.inFlight !== null) {
      return this.inFlight;
    }
    this.inFlight = (async () => {
      try {
        const body = await firstValueFrom(this.http.get<unknown>(NEEDS_YOU_URL));
        this.refs.set(needsYouRefsOf(body));
        this.setups.set(needsYouSetupsOf(body));
        this.refreshedAt.set(Date.now());
        this.pollsResumeAt = null;
      } catch (error: unknown) {
        this.onFailure(error);
      } finally {
        this.inFlight = null;
      }
    })();
    return this.inFlight;
  }

  private onFailure(error: unknown): void {
    const { kind, problem } = httpFailureOf(error, NEEDS_YOU_FAILURES);
    switch (kind) {
      case 'rate':
        this.pollsResumeAt = Date.parse(retryAtOf(problem, Date.now()));
        return;
      case 'session-expired':
        this.stopPolling?.();
        return;
      case 'unexpected':
        this.errors.handleError(error);
        return;
      case 'offline':
      case 'unavailable':
        return;
    }
  }

  private poll(): void {
    if (this.pollsResumeAt !== null && Date.now() < this.pollsResumeAt) {
      return;
    }
    void this.refresh();
  }

  /**
   * Refreshes now, when the app comes back to the foreground, and every minute while it is visible.
   * Returns the function that stops all of it; the shell ties it to its own destruction.
   */
  start(): () => void {
    let timer: ReturnType<typeof setInterval> | null = null;
    const stopTimer = (): void => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    const startTimer = (): void => {
      stopTimer();
      timer = setInterval(() => this.poll(), NEEDS_YOU_REFRESH_MS);
    };
    const onVisibility = (): void => {
      if (this.document.visibilityState === 'visible') {
        this.poll();
        startTimer();
      } else {
        stopTimer();
      }
    };
    const stop = (): void => {
      stopTimer();
      this.document.removeEventListener('visibilitychange', onVisibility);
      if (this.stopPolling === stop) {
        this.stopPolling = null;
      }
    };
    this.stopPolling?.();
    this.stopPolling = stop;
    this.document.addEventListener('visibilitychange', onVisibility);
    void this.refresh();
    if (this.document.visibilityState === 'visible') {
      startTimer();
    }
    return stop;
  }
}
