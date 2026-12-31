import {
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  OrchestrationApi,
  orchestrationFailureKeyOf,
  OrchestrationStore,
  type OrchestrationFailure,
} from '@console/entities/orchestration';
import { TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { Button, ConfirmFailure, Icon, Sheet } from '@console/shared/ui';
import type { JobKind, OrchestrationDto, RunnerAvailability, StopMode } from '@shared/contracts';
import { firstValueFrom } from 'rxjs';
import { controlsViewOf } from './orchestration-controls.model';
import { RunBoardLine } from './run-board-line';
import { StopSheet } from './stop-sheet';

let nextControlsId = 0;

/** The line under the button after a press: what happened, or why nothing did. */
export interface ControlsOutcome {
  readonly tone: 'positive' | 'neutral' | 'danger';
  readonly key: string;
}

/** Refusals that only say the run already is where the owner wanted it: neutral, not an error. */
const SETTLED: ReadonlySet<OrchestrationFailure['kind']> = new Set(['active', 'idle']);

/**
 * «Запустить команду» / «Остановить» (#1042, ADR 0010): the owner's Start and Stop of the console-driven run, beside
 * Run now on the board. One button that changes with the run, so focus stays on it across a press. Stop is a hard
 * cancel, so it asks first (`Sheet.confirm()`); a refusal there keeps the dialog open with its reason. Start is held
 * back, with the reason under it, when no runner serves the project. Every outcome and refusal is worded by the
 * problem slug, never the Worker's `detail`. Polls the run while shown (`OrchestrationStore`); after a command that
 * changed jobs it emits `changed`, so the host reads «Team jobs» again.
 */
@Component({
  selector: 'tc-orchestration-controls',
  imports: [Button, Icon, RouterLink, RunBoardLine, TranslocoPipe],
  providers: [OrchestrationStore],
  template: `
    <section
      class="orchestration"
      data-testid="orchestration"
      [class.orchestration--headless]="headless()"
      [attr.data-state]="store.run()?.state ?? store.status()"
      [attr.aria-labelledby]="headless() ? null : titleId"
    >
      <!-- Headless, the host's own region names it («Команда» on the run view): a second region of the same name
           inside it would be read twice (#1517 P3-1), so the section stays unnamed. -->
      @if (!headless()) {
        <h4 class="orchestration__title" [id]="titleId">{{ 'orchestration.title' | transloco }}</h4>
        <p class="orchestration__state" data-testid="orchestration-state">
          {{ view().stateKey | transloco: view().stateParams }}
        </p>
        <tc-run-board-line [slug]="slug()" [run]="store.run()" [isStopped]="offReason() !== null" />
      }
      <button
        tc-button
        type="button"
        class="orchestration__action"
        wrap
        data-testid="orchestration-action"
        [attr.data-action]="view().action"
        [variant]="view().action === 'start' ? 'primary' : 'danger'"
        [loading]="view().isBusy"
        [off]="view().isOff"
        [attr.aria-disabled]="view().isOff ? 'true' : null"
        [attr.aria-describedby]="view().reasonKey === null ? null : reasonId"
        (click)="press()"
      >
        @if (view().action === 'start') {
          <tc-icon name="play" size="sm" />
          {{ startKey() | transloco }}
        } @else if (view().action === 'stop-now') {
          <tc-icon name="x" size="sm" />
          {{ 'orchestration.confirm.now' | transloco }}
        } @else {
          <tc-icon name="x" size="sm" />
          {{ 'orchestration.stop' | transloco }}
        }
      </button>
      @if (view().reasonKey; as reason) {
        <p class="orchestration__reason" data-testid="orchestration-reason" [id]="reasonId">
          <tc-icon name="lock" size="sm" />
          <span>{{ reason | transloco }}</span>
        </p>
        @if (view().leadsToRunners) {
          <a tc-button size="sm" routerLink="/settings/runners" data-testid="orchestration-open-runners">
            {{ 'runners.help.openRunners' | transloco }}<tc-icon name="chevron-right" size="sm" />
          </a>
        }
      }
      <!-- One live region for every outcome, so a screen reader hears the answer to the press either way. -->
      <p class="orchestration__outcome" role="status" data-testid="orchestration-outcome">
        @if (outcome(); as line) {
          <span [class]="'orchestration__outcome--' + line.tone" [attr.data-tone]="line.tone">{{
            line.key | transloco
          }}</span>
        } @else if (readFailure(); as failed) {
          <span class="orchestration__outcome--neutral" data-tone="neutral">{{
            failureKey(failed) | transloco
          }}</span>
        }
      </p>
    </section>
  `,
  styles: `
    .orchestration {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: var(--space-2);
    }

    /* In a header row (#1423 O8) the lines under the button take its width instead of widening the row past it. */
    .orchestration--headless .orchestration__reason,
    .orchestration--headless .orchestration__outcome {
      width: 0;
      min-width: 100%;
    }

    .orchestration__title {
      margin: 0;
      font: var(--type-row-title);
    }

    .orchestration__state,
    .orchestration__reason,
    .orchestration__outcome {
      margin: 0;
      font-size: var(--fs-sm);
    }

    .orchestration__state {
      color: var(--text-2);
    }

    .orchestration__reason {
      display: flex;
      align-items: flex-start;
      gap: var(--space-2);
      color: var(--text-2);
    }

    .orchestration__outcome:empty {
      display: none;
    }

    .orchestration__outcome--neutral {
      color: var(--text-2);
    }

    .orchestration__outcome--danger {
      color: var(--danger-text);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OrchestrationControls {
  protected readonly store = inject(OrchestrationStore);
  private readonly api = inject(OrchestrationApi);
  private readonly sheet = inject(Sheet);
  private readonly transloco = inject(TranslocoService);

  readonly slug = input.required<string>();
  /** The jobs list's `runnerAvailability`: Start is held back for `none`, and says the step waits when away. */
  readonly availability = input<RunnerAvailability | null>(null);
  /** The jobs list's `refusedKinds` (#1734): Start is held back while they name a team's steps. */
  readonly refusedKinds = input<readonly JobKind[]>([]);
  /** The i18n key of why nothing may start now (#1559); Stop still ends the run for good. */
  readonly offReason = input<string | null>(null);
  /**
   * The run view's header (#1036): the button, its reason and outcome only — the page says where the run stands and
   * has its own link back, so the title, the state line and the board line are left out.
   */
  readonly headless = input(false, { transform: booleanAttribute });
  /** Start's words: «Запустить команду», or the run view's «Запустить команду снова» after a run ended (#1036 D4). */
  readonly startKey = input('orchestration.start');
  /** A command changed the project's jobs (a step queued, or the run's jobs cancelled). */
  readonly changed = output<OrchestrationDto>();
  /** Refused because the account's work is stopped, which the caller did not know. */
  readonly refusedByStop = output<void>();

  protected readonly titleId = `tc-orchestration-${nextControlsId}`;
  protected readonly reasonId = `tc-orchestration-reason-${nextControlsId++}`;
  protected readonly isPending = signal(false);
  /** Cleared when the reason changes: the reason then says the same, and after a resume it is no longer true. */
  protected readonly outcome = linkedSignal<string | null, ControlsOutcome | null>({
    source: this.offReason,
    computation: () => null,
  });

  protected readonly view = computed(() =>
    controlsViewOf({
      status: this.store.status(),
      run: this.store.run(),
      availability: this.availability(),
      isRefused: this.refusedKinds().includes('orchestrate'),
      offReason: this.offReason(),
      isPending: this.isPending(),
    }),
  );
  /** A failed read of the run, said only while no press has its own line. */
  protected readonly readFailure = computed(() =>
    this.store.status() === 'error' ? this.store.failure() : null,
  );

  constructor() {
    effect((onCleanup) => {
      const slug = this.slug();
      untracked(() => {
        this.outcome.set(null);
        onCleanup(this.store.watch(slug));
      });
    });
  }

  protected async press(): Promise<void> {
    const view = this.view();
    if (view.isOff) {
      return;
    }
    if (view.action === 'start') {
      await this.start();
    } else if (view.action === 'stop') {
      await this.chooseStop();
    } else {
      await this.stop();
    }
  }

  protected failureKey(failure: OrchestrationFailure): string {
    return orchestrationFailureKeyOf(failure);
  }

  private async start(): Promise<void> {
    const slug = this.slug();
    this.isPending.set(true);
    this.outcome.set(null);
    try {
      const result = await this.api.start(slug);
      if (result.ok) {
        this.store.apply(result.value);
        const isRunnerAway = this.availability() === 'offline' || this.availability() === 'paused';
        this.outcome.set({
          tone: 'positive',
          key: isRunnerAway ? 'orchestration.outcome.startedWaiting' : 'orchestration.outcome.started',
        });
        this.changed.emit(result.value);
        return;
      }
      this.outcome.set(this.refusalOf(result.failure));
      if (result.failure.kind === 'account-stopped') {
        this.refusedByStop.emit();
      }
      if (SETTLED.has(result.failure.kind)) {
        await this.store.refresh();
      }
    } finally {
      this.isPending.set(false);
    }
  }

  /**
   * #1035: Stop asks how — finish the current job (graceful) or stop now (the hard cancel). The choice in the sheet is
   * the confirmation, so the call is made at once and its answer is the line under the button.
   */
  private async chooseStop(): Promise<void> {
    const slug = this.slug();
    this.outcome.set(null);
    const ref = this.sheet.open<StopMode>(StopSheet, {
      title: this.transloco.translate('orchestration.confirm.title'),
      role: 'alertdialog',
    });
    const mode = await firstValueFrom(ref.closed);
    if (mode === undefined) {
      return;
    }
    this.isPending.set(true);
    try {
      const result = await this.api.stop(slug, mode);
      if (result.ok) {
        this.store.apply(result.value);
        this.changed.emit(result.value);
        // A graceful stop that has a job to finish is said by the state line; one that ended the run says so.
        this.outcome.set(
          result.value.state === 'idle' ? { tone: 'positive', key: 'orchestration.outcome.stopped' } : null,
        );
        return;
      }
      this.outcome.set(this.refusalOf(result.failure));
      if (SETTLED.has(result.failure.kind)) {
        await this.store.refresh();
      }
    } finally {
      this.isPending.set(false);
    }
  }

  /** The hard cancel behind a confirm: «Остановить сейчас» while a graceful stop is on. */
  private async stop(): Promise<void> {
    const t = (key: string): string => this.transloco.translate(key);
    const slug = this.slug();
    this.outcome.set(null);
    let outcome: ControlsOutcome | null = null;
    const isDone = await this.sheet.confirm({
      title: t('orchestration.confirm.title'),
      message: t('orchestration.confirm.message'),
      note: t('orchestration.confirm.note'),
      tone: 'danger',
      confirmLabel: t('orchestration.confirm.ok'),
      cancelLabel: t('orchestration.confirm.cancel'),
      retryLabel: t('orchestration.confirm.retry'),
      busyLabel: t('orchestration.confirm.busy'),
      errorMessage: t('orchestration.err.error'),
      action: async () => {
        this.isPending.set(true);
        try {
          outcome = await this.stopOutcome(slug, t);
        } finally {
          this.isPending.set(false);
        }
      },
    });
    this.outcome.set(isDone ? outcome : null);
  }

  /** Stop's answer as the line under the button; a refusal the owner can act on keeps the dialog open instead. */
  private async stopOutcome(slug: string, t: (key: string) => string): Promise<ControlsOutcome> {
    const result = await this.api.stop(slug);
    if (result.ok) {
      this.store.apply(result.value);
      this.changed.emit(result.value);
      return { tone: 'positive', key: 'orchestration.outcome.stopped' };
    }
    if (result.failure.kind === 'idle') {
      // Stopped elsewhere (or the run ended) since the last read: nothing to cancel, so the dialog closes.
      await this.store.refresh();
      return this.refusalOf(result.failure);
    }
    throw new ConfirmFailure(t(orchestrationFailureKeyOf(result.failure)));
  }

  private refusalOf(failure: OrchestrationFailure): ControlsOutcome {
    return {
      tone: SETTLED.has(failure.kind) ? 'neutral' : 'danger',
      key: orchestrationFailureKeyOf(failure),
    };
  }
}
