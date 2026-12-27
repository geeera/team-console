import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { jobFailureKeyOf, JobsApi, RUN_NOW_KINDS, type RunNowKind } from '@console/entities/job';
import { BOARD_RUNS_QUERY, projectBoardRouteOf } from '@console/entities/project';
import { localDayOf, localTimeOf, TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { Button, Callout } from '@console/shared/ui';
import type { JobKind, NeedsYouProjectRef } from '@shared/contracts';

/** The stalled job as the row needs it: whose, which kind, how often the runner reminded it, when it ended. */
export interface StalledJobInput {
  readonly project: NeedsYouProjectRef;
  readonly kind: JobKind;
  readonly nudges: number;
  /** When the job ended (ISO 8601). */
  readonly since: string;
}

const isRunNowKind = (kind: JobKind): kind is RunNowKind =>
  (RUN_NOW_KINDS as readonly JobKind[]).includes(kind);

let nextStalledId = 0;

/**
 * The Needs-you row of a Run-now orchestrator job the runner's stall watcher gave up on (#1320 S3, owner decision D4):
 * what stopped and when, «Запустить снова» for a kind Run now offers (never `kickoff`, which carries a project's start)
 * with the same `JobsApi` call and double-press guard as `tc-run-now`, and the way to the board's jobs, where the job's
 * summary is. `job-exists` only means the row is stale (a newer job took its place): the host reads the list again.
 * Hosted for an owner only: the Worker sends the row to `canManage` callers.
 */
@Component({
  selector: 'tc-stalled-job',
  imports: [Button, Callout, RouterLink, TranslocoPipe],
  template: `
    <section
      tc-callout
      tone="warning"
      class="stalled-job"
      data-testid="stalled-job"
      [attr.data-project]="job().project.slug"
      [attr.data-kind]="job().kind"
      [attr.aria-labelledby]="titleId"
    >
      <h2 tc-callout-title [id]="titleId">{{ job().project.name }}</h2>
      <p class="stalled-job__body" data-testid="stalled-job-body">
        {{
          'needsYou.stalledJob.body'
            | transloco
              : {
                  kind: ('jobs.kind.' + job().kind | transloco),
                  nudges: job().nudges,
                  day: dayOf(job().since),
                  time: timeOf(job().since),
                }
        }}
      </p>
      <div class="stalled-job__actions">
        @if (againKind(); as kind) {
          <button
            tc-button
            variant="primary"
            type="button"
            data-testid="stalled-job-again"
            [loading]="isPending()"
            [off]="isPending() || offReason() !== null"
            [attr.aria-disabled]="offReason() === null ? null : 'true'"
            [attr.aria-describedby]="
              offReason() !== null ? reasonId : failureKey() === null ? null : failureId
            "
            (click)="runAgain(kind)"
          >
            {{ 'needsYou.stalledJob.again' | transloco }}
          </button>
        }
        <a tc-button data-testid="stalled-job-open" [routerLink]="boardLink()" [queryParams]="boardQuery">{{
          'needsYou.stalledJob.open' | transloco
        }}</a>
      </div>
      @if (offReason(); as reason) {
        <p class="stalled-job__reason" data-testid="stalled-job-reason" [id]="reasonId">
          {{ reason | transloco }}
        </p>
      }
      <p class="stalled-job__failure" role="status" data-testid="stalled-job-failure" [id]="failureId">
        @if (failureKey(); as key) {
          {{ key | transloco }}
        }
      </p>
    </section>
  `,
  styles: `
    .stalled-job__body,
    .stalled-job__failure {
      margin: 0;
    }

    .stalled-job__actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-2);
      margin-top: var(--space-3);
    }

    .stalled-job__reason {
      margin: var(--space-2) 0 0;
      font-size: var(--fs-sm);
    }

    .stalled-job__failure {
      margin-top: var(--space-2);
      font-size: var(--fs-sm);
      color: var(--danger-text);
    }

    .stalled-job__failure:empty {
      display: none;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StalledJob {
  private readonly api = inject(JobsApi);
  private readonly transloco = inject(TranslocoService);

  /** The i18n key of why nothing may start now (#1559); `null` when it may. */
  readonly offReason = input<string | null>(null);
  readonly job = input.required<StalledJobInput>();
  /** A job of the kind was queued: the host says so and reads Needs you again. */
  readonly queued = output<RunNowKind>();
  /** The row was stale (a newer job exists): the host reads Needs you again. */
  readonly resolved = output<void>();
  /** Refused with 409 `account-stopped`: the host reads the stop again. */
  readonly refusedByStop = output<void>();

  protected readonly titleId = `tc-stalled-job-${nextStalledId}`;
  protected readonly failureId = `tc-stalled-job-failure-${nextStalledId++}`;
  protected readonly boardQuery = BOARD_RUNS_QUERY;
  protected readonly reasonId = `${this.failureId}-reason`;
  protected readonly isPending = signal(false);
  /** Cleared when the reason changes: the reason then says the same, and after a resume it is no longer true. */
  protected readonly failureKey = linkedSignal<string | null, string | null>({
    source: this.offReason,
    computation: () => null,
  });
  protected readonly againKind = computed(() => {
    const kind = this.job().kind;
    return isRunNowKind(kind) ? kind : null;
  });
  protected readonly boardLink = computed(() => projectBoardRouteOf(this.job().project.slug));
  /** The same day and time wording as the Actions drift row's «Проверено …», in the active language. */
  protected dayOf(since: string): string {
    return localDayOf(since, this.transloco.getActiveLang());
  }

  protected timeOf(since: string): string {
    return localTimeOf(since, this.transloco.getActiveLang());
  }

  protected async runAgain(kind: RunNowKind): Promise<void> {
    if (this.isPending() || this.offReason() !== null) {
      return;
    }
    this.isPending.set(true);
    this.failureKey.set(null);
    try {
      const result = await this.api.enqueue(this.job().project.slug, kind);
      if (result.ok) {
        this.queued.emit(kind);
      } else if (result.failure.kind === 'exists') {
        this.resolved.emit();
      } else {
        this.failureKey.set(jobFailureKeyOf(result.failure));
        if (result.failure.kind === 'account-stopped') {
          this.refusedByStop.emit();
        }
      }
    } finally {
      this.isPending.set(false);
    }
  }
}
