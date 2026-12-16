import { HttpErrorResponse } from '@angular/common/http';
import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import { DecisionLogApi } from '@console/entities/decision-log';
import { ProjectsStore } from '@console/entities/project';
import type { DecisionImportDto } from '@shared/contracts';
import {
  hasLiveImport,
  importPhaseOf,
  importRowsOf,
  importTotalsOf,
  isImportPending,
  type ImportProjectRow,
} from './import-decisions.model';

/** How often a live import is read again: the Cron advances it every 5 minutes, pages land in between. */
export const IMPORT_POLL_MS = 15_000;

export type ImportStatus = 'idle' | 'loading' | 'ready' | 'error';

/** Why a start or a stop did not land: offline, refused (403, 409) or anything else. */
export type ImportActionFailure = 'offline' | 'refused' | 'failed';

function failureOf(error: unknown): ImportActionFailure {
  if (error instanceof HttpErrorResponse) {
    if (error.status === 0) {
      return 'offline';
    }
    if (error.status === 403 || error.status === 409) {
      return 'refused';
    }
  }
  return 'failed';
}

/**
 * The owner's one-time import (#1327 S4), as the import screen, the log's banner and its empty state read it: each
 * project's latest run, read again every `IMPORT_POLL_MS` while one is live. The runs advance on the server (the
 * Cron); leaving the page loses nothing. Never throws.
 */
@Injectable({ providedIn: 'root' })
export class DecisionImportStore {
  private readonly api = inject(DecisionLogApi);
  private readonly projects = inject(ProjectsStore);
  private readonly runs = signal<ReadonlyMap<string, DecisionImportDto | null>>(new Map());
  private timer: ReturnType<typeof setTimeout> | null = null;
  private watchers = 0;

  readonly status = signal<ImportStatus>('idle');
  readonly busy = signal(false);
  /** Whose comments the import reads: the connected owner's GitHub login. */
  readonly ownerLogin = signal<string | null>(null);
  readonly actionFailure = signal<ImportActionFailure | null>(null);
  readonly rows = computed((): ImportProjectRow[] => importRowsOf(this.projects.active(), this.runs()));
  readonly phase = computed(() => importPhaseOf(this.rows()));
  readonly totals = computed(() => importTotalsOf(this.rows()));
  readonly isLive = computed(() => hasLiveImport(this.rows()));
  readonly isPending = computed(() => this.status() === 'ready' && isImportPending(this.rows()));

  /** Reads every GitHub project's latest run; polls while one is live for as long as someone watches. */
  async load(): Promise<void> {
    if (this.status() !== 'ready') {
      this.status.set('loading');
    }
    try {
      await this.projects.ready();
      const slugs = this.rows().flatMap((row) => (row.kind === 'github' ? [row.project.slug] : []));
      const read = await Promise.all(
        slugs.map(async (slug) => [slug, await this.api.importStatusOf(slug)] as const),
      );
      this.runs.set(new Map(read.map(([slug, status]) => [slug, status.import])));
      this.ownerLogin.set(read[0]?.[1].ownerLogin ?? null);
      this.status.set('ready');
    } catch {
      if (this.status() !== 'ready') {
        this.status.set('error');
      }
    }
    this.schedule();
  }

  /** Keeps the runs fresh while the caller lives (the screen, the banner); the last one to leave stops the polling. */
  watch(destroyRef: DestroyRef): void {
    this.watchers += 1;
    destroyRef.onDestroy(() => {
      this.watchers -= 1;
      if (this.watchers === 0) {
        this.clearTimer();
      }
    });
    void this.load();
  }

  /** Starts (or resumes) the import of `slugs`; `true` when every one landed. */
  async start(slugs: readonly string[]): Promise<boolean> {
    return this.act(slugs, (slug) => this.api.startImport(slug));
  }

  /** Stops every live run after its current page; what was imported stays. */
  async stopAll(): Promise<boolean> {
    const live = this.rows().flatMap((row) =>
      row.kind === 'github' && row.run !== null && (row.run.state === 'queued' || row.run.state === 'running')
        ? [row.project.slug]
        : [],
    );
    return this.act(live, (slug) => this.api.stopImport(slug));
  }

  private async act(
    slugs: readonly string[],
    action: (slug: string) => Promise<DecisionImportDto>,
  ): Promise<boolean> {
    this.busy.set(true);
    this.actionFailure.set(null);
    let failure: ImportActionFailure | null = null;
    const updated = new Map(this.runs());
    for (const slug of slugs) {
      try {
        updated.set(slug, await action(slug));
      } catch (error: unknown) {
        failure ??= failureOf(error);
      }
    }
    this.runs.set(updated);
    this.actionFailure.set(failure);
    this.busy.set(false);
    this.schedule();
    return failure === null;
  }

  private schedule(): void {
    this.clearTimer();
    if (this.watchers > 0 && this.isLive()) {
      this.timer = setTimeout(() => void this.load(), IMPORT_POLL_MS);
    }
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
