import { inject, Injectable, signal } from '@angular/core';
import type { OrchestrationPastRunDto, OrchestrationRunSummaryDto } from '@shared/contracts';
import { OrchestrationApi } from './orchestration.api';
import type { OrchestrationFailure, OrchestrationResult } from './orchestration-failure';
import type { OrchestrationStatus } from './orchestration.store';

/**
 * One read kept in memory, provided per view (#1242): the run history and an older run do not change while they are
 * looked at, so neither polls. A read for a project or run since left behind never lands.
 */
abstract class OnceRead<T> {
  private ticket = 0;

  readonly status = signal<OrchestrationStatus>('idle');
  readonly value = signal<T | null>(null);
  readonly failure = signal<OrchestrationFailure | null>(null);
  private reread: (() => Promise<OrchestrationResult<T>>) | null = null;

  /** Reads anew («Повторить»). Never throws. */
  async retry(): Promise<void> {
    if (this.reread !== null) {
      await this.read(this.reread);
    }
  }

  protected async read(call: () => Promise<OrchestrationResult<T>>): Promise<void> {
    this.reread = call;
    const ticket = ++this.ticket;
    this.value.set(null);
    this.failure.set(null);
    this.status.set('loading');
    const answer = await call();
    if (ticket !== this.ticket) {
      return;
    }
    if (answer.ok) {
      this.value.set(answer.value);
      this.status.set('ready');
      return;
    }
    this.failure.set(answer.failure);
    this.status.set('error');
  }
}

/** «Прошлые прогоны» (#1242): the project's latest runs, newest first. */
@Injectable()
export class RunHistoryStore extends OnceRead<readonly OrchestrationRunSummaryDto[]> {
  private readonly api = inject(OrchestrationApi);

  async load(slug: string): Promise<void> {
    await this.read(async () => {
      const answer = await this.api.getRuns(slug);
      return answer.ok ? { ok: true, value: answer.value.runs } : answer;
    });
  }
}

/** One older run's story (#1242), what `?run=` opens from an analytics row or the history. */
@Injectable()
export class PastRunStore extends OnceRead<OrchestrationPastRunDto> {
  private readonly api = inject(OrchestrationApi);

  async load(slug: string, runId: string): Promise<void> {
    await this.read(() => this.api.getPastRun(slug, runId));
  }
}
