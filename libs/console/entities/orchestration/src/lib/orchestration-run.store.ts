import { DOCUMENT } from '@angular/common';
import { computed, inject, Injectable, signal } from '@angular/core';
import { IDLE_POLL_MS, LIVE_POLL_MS, pollWhileVisible } from '@console/shared/utils';
import type { OrchestrationRunDto } from '@shared/contracts';
import { OrchestrationApi } from './orchestration.api';
import type { OrchestrationFailure } from './orchestration-failure';
import type { OrchestrationStatus } from './orchestration.store';

/**
 * The run view's story (#1036): `GET …/orchestration/run`, kept in memory only and provided per view. Polls at the jobs
 * cadence while a run is on, only while the page is visible. A failed refresh keeps the last story and its time
 * (`readAt`) and sets `failure`, so the view never blanks (UX spec S10); only a failed first read is `error`.
 */
@Injectable()
export class OrchestrationRunStore {
  private readonly api = inject(OrchestrationApi);
  private readonly document = inject(DOCUMENT);
  private ticket = 0;

  readonly slug = signal<string | null>(null);
  readonly status = signal<OrchestrationStatus>('idle');
  readonly run = signal<OrchestrationRunDto | null>(null);
  readonly failure = signal<OrchestrationFailure | null>(null);
  /** When the shown story was read. */
  readonly readAt = signal<Date | null>(null);
  readonly refreshing = signal(false);

  readonly isActive = computed(() => {
    const run = this.run();
    return run !== null && run.orchestration.state !== 'idle';
  });

  /** Reads `slug` now and keeps it fresh until the returned function is called. */
  watch(slug: string): () => void {
    this.ticket += 1;
    this.slug.set(slug);
    this.run.set(null);
    this.failure.set(null);
    this.readAt.set(null);
    this.status.set('loading');
    const stop = pollWhileVisible(
      this.document,
      async () => this.refresh(),
      () => (this.isActive() ? LIVE_POLL_MS : IDLE_POLL_MS),
    );
    return () => {
      stop();
      // A read still on its way must not land in the next project's view.
      this.ticket += 1;
      this.refreshing.set(false);
    };
  }

  /** One read of the story. Never throws. */
  async refresh(): Promise<void> {
    const slug = this.slug();
    if (slug === null) {
      return;
    }
    const ticket = ++this.ticket;
    this.refreshing.set(true);
    const read = await this.api.getRun(slug);
    if (ticket !== this.ticket) {
      return;
    }
    this.refreshing.set(false);
    if (read.ok) {
      this.run.set(read.value);
      this.failure.set(null);
      this.readAt.set(new Date());
      this.status.set('ready');
      return;
    }
    this.failure.set(read.failure);
    if (this.status() !== 'ready') {
      this.status.set('error');
    }
  }
}
