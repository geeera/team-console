import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { orchestrationFailureKeyOf, PastRunStore } from '@console/entities/orchestration';
import { projectRunRouteOf } from '@console/entities/project';
import { LocalTimePipe, TranslocoPipe } from '@console/shared/i18n';
import { Button, Icon, Ledger, LedgerRow, StateBlock } from '@console/shared/ui';
import type { OrchestrationLastRunDto, OrchestrationRunStepDto } from '@shared/contracts';
import { RunLastCard } from './run-last-card';
import { RunStep } from './run-step';

/**
 * An older run, read-only (#1242): what `?run=` opens from an analytics row or «Прошлые прогоны». Its steps newest
 * first with their children, its tasks by outcome, and how it ended when that is still recorded (the project's last
 * run only). No controls and no polling: the run is over, or is the one the live view shows. «К текущему прогону»
 * goes back to the live view.
 */
@Component({
  selector: 'tc-past-run-view',
  imports: [
    Button,
    Icon,
    Ledger,
    LedgerRow,
    LocalTimePipe,
    RouterLink,
    RunLastCard,
    RunStep,
    StateBlock,
    TranslocoPipe,
  ],
  providers: [PastRunStore],
  template: `
    <section class="run-view__frame" aria-labelledby="tc-past-run-title" data-testid="past-run">
      <header class="run-view__header">
        <h1 #heading id="tc-past-run-title" class="run-view__title" tabindex="-1">
          @if (story()?.startedAt; as started) {
            {{ 'run.past.title' | transloco: { time: (started | localTime) } }}
          } @else {
            {{ 'teamGraph.title' | transloco }}
          }
        </h1>
        <a
          tc-button
          variant="quiet"
          size="sm"
          class="run-view__analytics"
          data-testid="past-run-back"
          [routerLink]="liveRoute()"
        >
          <tc-icon name="chevron-left" size="sm" />{{ 'run.past.back' | transloco }}
        </a>
      </header>

      @switch (store.status()) {
        @case ('error') {
          @if (store.failure()?.kind === 'not-found') {
            <tc-state-block
              kind="empty"
              compact
              data-testid="past-run-not-found"
              [title]="'run.past.notFound' | transloco"
            />
          } @else {
            <tc-state-block
              kind="error"
              compact
              data-testid="past-run-error"
              [title]="'jobs.view.errorTitle' | transloco"
              [description]="failureKey() | transloco"
            >
              <button tc-button tc-state-action type="button" (click)="store.retry()">
                {{ 'ui.error.retry' | transloco }}
              </button>
            </tc-state-block>
          }
        }
        @case ('ready') {
          @if (story(); as run) {
            @if (run.isLatest) {
              <p class="run-view__note" data-testid="past-run-latest">{{ 'run.past.latest' | transloco }}</p>
            }
            @if (ending(); as last) {
              <tc-run-last-card [last]="last" />
            } @else {
              <section
                class="run-view__tally"
                aria-labelledby="tc-past-run-tasks"
                data-testid="past-run-tally"
              >
                <h2 id="tc-past-run-tasks" class="run-view__block-title">
                  {{ 'run.past.tasks' | transloco }}
                </h2>
                <dl tc-ledger>
                  <div tc-ledger-row [label]="'jobs.state.finished' | transloco">
                    {{ run.children.finished }}
                  </div>
                  <div tc-ledger-row [label]="'jobs.state.failed' | transloco">{{ run.children.failed }}</div>
                  <div tc-ledger-row [label]="'jobs.state.cancelled' | transloco">
                    {{ run.children.cancelled }}
                  </div>
                </dl>
                @if (!run.isLatest) {
                  <p class="run-view__note">{{ 'run.past.noEnding' | transloco }}</p>
                }
              </section>
            }
            @if (run.steps.length > 0) {
              <section class="run-view__steps" aria-labelledby="tc-past-run-steps">
                <h2 id="tc-past-run-steps" class="run-view__block-title">
                  {{ 'run.steps.title' | transloco }}
                </h2>
                <ol class="run-view__step-list" reversed data-testid="past-run-steps">
                  @for (step of run.steps; track step.job.id; let index = $index) {
                    <li [attr.value]="step.n">
                      <tc-run-step
                        [step]="step"
                        [open]="isOpen(step, index)"
                        [repo]="repo()"
                        [nowMs]="readAtMs()"
                        (toggled)="toggle(step, index)"
                      />
                    </li>
                  }
                </ol>
              </section>
            }
          }
        }
        @default {
          <tc-state-block
            kind="loading"
            compact
            data-testid="past-run-loading"
            [title]="'jobs.view.loading' | transloco"
          />
        }
      }
    </section>
  `,
  styleUrl: './run-view.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'run-view' },
})
export class PastRunView {
  protected readonly store = inject(PastRunStore);

  readonly slug = input.required<string>();
  readonly runId = input.required<string>();
  /** `owner/name`: the only repository a PR link is built for. */
  readonly repo = input<string | null>(null);

  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');

  protected readonly story = this.store.value;
  protected readonly liveRoute = computed(() => projectRunRouteOf(this.slug()));
  /** The moment of the read: a step's times are judged against it, as the live view judges against its own. */
  protected readonly readAtMs = signal(0);

  /** How it ended, in the last run's card: known only while it is the project's last run. */
  protected readonly ending = computed((): OrchestrationLastRunDto | null => {
    const run = this.story();
    if (run === null || run.ending === null) {
      return null;
    }
    return {
      runId: run.runId,
      reason: run.ending.reason,
      endedAt: run.ending.endedAt,
      steps: run.steps[0]?.n ?? 0,
      children: run.children,
    };
  });

  /** Which steps the reader opened or closed; the newest is open until they say otherwise. */
  private readonly toggled = signal<ReadonlyMap<string, boolean>>(new Map());

  constructor() {
    effect(() => {
      const slug = this.slug();
      const runId = this.runId();
      untracked(() => {
        this.toggled.set(new Map());
        this.readAtMs.set(Date.now());
        // The store never throws: a failed read is its `error` status.
        void this.store.load(slug, runId);
      });
    });
  }

  /** On the phone the heading takes focus on arrival, as the live view's does. */
  focusHeading(): void {
    this.heading().nativeElement.focus();
  }

  protected isOpen(step: OrchestrationRunStepDto, index: number): boolean {
    return this.toggled().get(step.job.id) ?? index === 0;
  }

  protected toggle(step: OrchestrationRunStepDto, index: number): void {
    const next = new Map(this.toggled());
    next.set(step.job.id, !this.isOpen(step, index));
    this.toggled.set(next);
  }

  protected failureKey(): string {
    return orchestrationFailureKeyOf(this.store.failure() ?? { kind: 'error', slug: null });
  }
}
