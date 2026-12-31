import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  viewChild,
} from '@angular/core';
import {
  jobFailureKeyOf,
  JobsApi,
  RUN_NOW_KINDS,
  type JobFailure,
  type RunNowKind,
} from '@console/entities/job';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { Button, Field, Icon, Select } from '@console/shared/ui';
import type { JobDto, JobKind } from '@shared/contracts';

let nextRunNowId = 0;

/**
 * What a queued job waits for (#775, #810): a runner that is offline or paused, the team's pause, or a Claude limit
 * that holds every eligible runner at zero (#1326 §4.4).
 */
export type RunNowWait = 'runner' | 'team' | 'limit';

const QUEUED_KEY: Readonly<Record<RunNowWait, string>> = {
  runner: 'jobs.runNow.queuedWaiting',
  team: 'jobs.runNow.queuedTeamPaused',
  limit: 'jobs.runNow.queuedLimited',
};

/**
 * Run now (#464, ADR 0008 row 2-E): a kind picker and one button that queues a job of that kind for the project
 * (`POST …/jobs`). The button waits while the request is out, so a double press queues nothing twice (the Worker's
 * dedupe key answers a repeat slot with 409 `job-exists` anyway). A refusal is said under the button, worded by the
 * problem slug; the queued job is emitted for the view to show at once. With no runner online (#775) the button still
 * works, so it is never disabled for that: the outcome says the job waits for the runner instead.
 */
@Component({
  selector: 'tc-run-now',
  imports: [Button, Field, Icon, RouterLink, Select, TranslocoPipe],
  template: `
    <form class="run-now" data-testid="run-now" [attr.aria-labelledby]="titleId" (submit)="run($event)">
      <h4 class="run-now__title" [id]="titleId">{{ 'jobs.runNow.title' | transloco }}</h4>
      <div class="run-now__row">
        <tc-field
          class="run-now__kind"
          [label]="'jobs.runNow.kind' | transloco"
          [hint]="'jobs.runNow.hint' | transloco"
          required
        >
          <tc-select
            data-testid="run-now-kind"
            [options]="kindOptions()"
            [value]="selected()"
            [disabled]="submitting()"
            (valueChange)="choose($event)"
          />
        </tc-field>
        <button
          tc-button
          variant="primary"
          type="submit"
          class="run-now__submit"
          data-testid="run-now-submit"
          [loading]="submitting()"
          [disabled]="submitting()"
          [off]="blockedReason() !== null"
          [attr.aria-disabled]="blockedReason() === null ? null : 'true'"
          [attr.aria-describedby]="blockedReason() === null ? null : reasonId"
        >
          <tc-icon name="play" size="sm" />
          {{ 'jobs.runNow.submit' | transloco }}
        </button>
      </div>
      @if (blockedReason(); as reason) {
        <p class="run-now__reason" data-testid="run-now-reason" [id]="reasonId">
          <tc-icon name="lock" size="sm" />
          <span>{{ reason | transloco }}</span>
        </p>
        @if (reason === kindNotRunReason) {
          <div>
            <a tc-button size="sm" routerLink="/settings/runners" data-testid="run-now-open-runners">
              {{ 'runners.help.openRunners' | transloco }}<tc-icon name="chevron-right" size="sm" />
            </a>
          </div>
        }
      }
      <!-- One live region for both outcomes, so a screen reader hears the answer to the press either way. -->
      <p class="run-now__outcome" role="status" data-testid="run-now-outcome">
        @if (failure(); as failed) {
          <span class="run-now__error" data-testid="run-now-error" [attr.data-kind]="failed.kind">{{
            failureKey(failed) | transloco
          }}</span>
        } @else if (queuedKind(); as kind) {
          <span data-testid="run-now-queued">{{
            queuedKey() | transloco: { kind: ('jobs.kind.' + kind | transloco) }
          }}</span>
        }
      </p>
    </form>
  `,
  styles: `
    .run-now {
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
    }

    .run-now__title {
      margin: 0;
      font: var(--type-row-title);
    }

    .run-now__row {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      gap: var(--space-2);
    }

    .run-now__kind {
      flex: 1 1 var(--card-min-w);
    }

    .run-now__reason {
      display: flex;
      align-items: flex-start;
      gap: var(--space-2);
      margin: 0;
      color: var(--text-2);
      font-size: var(--fs-sm);
    }

    .run-now__outcome {
      margin: 0;
      font-size: var(--fs-sm);
    }

    .run-now__outcome:empty {
      display: none;
    }

    .run-now__error {
      color: var(--danger-text);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RunNow {
  private readonly api = inject(JobsApi);
  private readonly transloco = inject(TranslocoService);

  readonly slug = input.required<string>();
  /** Nothing can take the job now (a runner offline or paused, or the team paused): the outcome says what it waits for. */
  readonly waiting = input<RunNowWait | null>(null);
  /** The i18n key of why nothing may start now (#1559); the button then stays focusable and says it. */
  readonly offReason = input<string | null>(null);
  /** The jobs list's `refusedKinds` (#1734): the button is off while such a kind is picked, the others stay open. */
  readonly refusedKinds = input<readonly JobKind[]>([]);
  /** The job the Worker queued. */
  readonly enqueued = output<JobDto>();
  /** Refused because the account's work is stopped, which the caller did not know. */
  readonly refusedByStop = output<void>();

  private readonly kindSelect = viewChild.required(Select);
  private readonly lang = toSignal(this.transloco.langChanges$, {
    initialValue: this.transloco.getActiveLang(),
  });

  protected readonly titleId = `tc-run-now-${nextRunNowId}`;
  protected readonly reasonId = `tc-run-now-reason-${nextRunNowId++}`;
  protected readonly kindOptions = computed(() => {
    this.lang();
    return RUN_NOW_KINDS.map((kind) => ({
      value: kind,
      label: this.transloco.translate(`jobs.kind.${kind}`),
    }));
  });
  protected readonly selected = signal<RunNowKind>(RUN_NOW_KINDS[0]);
  protected readonly kindNotRunReason = 'jobs.err.kindNotRun';
  protected readonly blockedReason = computed(
    () => this.offReason() ?? (this.refusedKinds().includes(this.selected()) ? this.kindNotRunReason : null),
  );
  protected readonly submitting = signal(false);
  /** Cleared when the reason changes: the reason then says the same, and after a resume it is no longer true. */
  protected readonly failure = linkedSignal<string | null, JobFailure | null>({
    source: this.blockedReason,
    computation: () => null,
  });
  protected readonly queuedKind = signal<RunNowKind | null>(null);
  protected readonly queuedKey = computed(() => {
    const wait = this.waiting();
    return wait === null ? 'jobs.runNow.queued' : QUEUED_KEY[wait];
  });

  /** The header's «Run» lands here (#775): the kind picker is the form's first control. */
  focus(): void {
    this.kindSelect().focus();
  }

  protected choose(value: string): void {
    const kind = RUN_NOW_KINDS.find((candidate) => candidate === value);
    if (kind !== undefined) {
      this.selected.set(kind);
    }
  }

  protected async run(event: Event): Promise<void> {
    event.preventDefault();
    if (this.submitting() || this.blockedReason() !== null) {
      return;
    }
    const kind = this.selected();
    this.submitting.set(true);
    this.failure.set(null);
    this.queuedKind.set(null);
    try {
      const result = await this.api.enqueue(this.slug(), kind);
      if (result.ok) {
        this.queuedKind.set(kind);
        this.enqueued.emit(result.value);
      } else {
        this.failure.set(result.failure);
        if (result.failure.kind === 'account-stopped') {
          this.refusedByStop.emit();
        }
      }
    } finally {
      this.submitting.set(false);
    }
  }

  protected failureKey(failure: JobFailure): string {
    return jobFailureKeyOf(failure);
  }
}
