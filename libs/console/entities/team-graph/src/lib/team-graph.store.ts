import { DOCUMENT } from '@angular/common';
import { inject, Injectable, signal } from '@angular/core';
import { IDLE_POLL_MS, LIVE_POLL_MS, pollWhileVisible } from '@console/shared/utils';
import type { TeamGraphDto } from '@shared/contracts';
import { TeamGraphApi, type TeamGraphFailure } from './team-graph.api';
import { isTeamGraphLive, mergedBetween } from './team-graph.model';

export type TeamGraphStatus = 'idle' | 'loading' | 'ready' | 'error';

/**
 * The team graph of one project (#781 S3): `GET …/team/graph`, in memory only and provided per view. Polled while the
 * page is visible, at the run view's cadence (live while a run is on or any job is live, else once a minute). A failed
 * refresh keeps the last graph and its time and sets `failure` (G8); only a failed first read is `error` (G9).
 */
@Injectable()
export class TeamGraphStore {
  private readonly api = inject(TeamGraphApi);
  private readonly document = inject(DOCUMENT);
  private ticket = 0;

  readonly slug = signal<string | null>(null);
  readonly status = signal<TeamGraphStatus>('idle');
  readonly graph = signal<TeamGraphDto | null>(null);
  readonly failure = signal<TeamGraphFailure | null>(null);
  readonly readAt = signal<Date | null>(null);
  /** Merges the last read found beyond the one before it, in the same window: the «Влито» stamp. */
  readonly mergedSinceLastRead = signal(0);

  /** Reads `slug` now and keeps it fresh until the returned function is called. */
  watch(slug: string): () => void {
    this.ticket += 1;
    this.slug.set(slug);
    this.graph.set(null);
    this.failure.set(null);
    this.readAt.set(null);
    this.mergedSinceLastRead.set(0);
    this.status.set('loading');
    const stop = pollWhileVisible(
      this.document,
      async () => this.refresh(),
      () => {
        const graph = this.graph();
        return graph !== null && isTeamGraphLive(graph) ? LIVE_POLL_MS : IDLE_POLL_MS;
      },
    );
    return () => {
      stop();
      // A read still on its way must not land in the next project's graph.
      this.ticket += 1;
    };
  }

  /** One read. Never throws. */
  async refresh(): Promise<void> {
    const slug = this.slug();
    if (slug === null) {
      return;
    }
    const ticket = ++this.ticket;
    const read = await this.api.get(slug);
    if (ticket !== this.ticket) {
      return;
    }
    if (read.ok) {
      this.mergedSinceLastRead.set(mergedBetween(this.graph(), read.value));
      this.graph.set(read.value);
      this.failure.set(null);
      this.readAt.set(new Date());
      this.status.set('ready');
      return;
    }
    this.failure.set(read.failure);
    this.mergedSinceLastRead.set(0);
    if (this.status() !== 'ready') {
      this.status.set('error');
    }
  }
}
