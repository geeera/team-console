import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { JobEventTail, jobStateIconOf, jobStateKeyOf } from '@console/entities/job';
import { isLeaseLapsed, jobOutcomeTextOf, stepNextKeyOf } from '@console/entities/orchestration';
import { LocalTimePipe, TranslocoPipe } from '@console/shared/i18n';
import { Icon } from '@console/shared/ui';
import type { JobEventDto, OrchestrationRunStepDto } from '@shared/contracts';
import { RunChild } from './run-child';
import { RunSummary } from './run-summary';
import { RunWatchLine } from './run-watch-line';

let nextStepId = 0;

/**
 * One step of the run (UX spec #1036 §3.5, §6): a disclosure whose button names the step, its state and time; open, it
 * shows what the step asked for next, its summary, its own event tail while it runs, and its children. Expanding keeps
 * focus on the toggle. The step's watch line (#1320 S3) sits under the toggle whether it is open or not.
 */
@Component({
  selector: 'tc-run-step',
  imports: [Icon, JobEventTail, LocalTimePipe, RunChild, RunSummary, RunWatchLine, TranslocoPipe],
  template: `
    <div
      class="run-step"
      data-testid="run-step"
      [attr.data-state]="step().job.state"
      [attr.data-n]="step().n"
    >
      <button
        type="button"
        class="run-step__toggle"
        data-testid="run-step-toggle"
        [attr.aria-expanded]="open()"
        [attr.aria-controls]="bodyId"
        (click)="toggled.emit()"
      >
        <tc-icon [name]="open() ? 'chevron-down' : 'chevron-right'" size="sm" />
        <tc-icon [name]="mark()" size="sm" />
        <span class="run-step__title">{{ 'run.step.title' | transloco: { n: step().n } }}</span>
        <span class="run-step__meta"
          >{{ stateKey() | transloco }} ·
          <time [attr.datetime]="step().job.createdAt">{{ step().job.createdAt | localTime }}</time></span
        >
        @if (nextKey(); as key) {
          <span class="run-step__meta">· {{ key | transloco }}</span>
        }
        <span class="tc-sr-only">{{
          (open() ? 'run.step.collapse' : 'run.step.expand') | transloco: { n: step().n }
        }}</span>
      </button>
      <!-- #1320 S3: outside the toggle, so it shows while collapsed and stays out of the button's name. -->
      <tc-run-watch-line class="run-step__watch" [job]="step().job" [nowMs]="nowMs()" />
      @if (open()) {
        <div class="run-step__body" data-testid="run-step-body" [id]="bodyId">
          @if (summary(); as text) {
            <tc-run-summary [text]="text" />
          }
          @if (isLapsed()) {
            <p class="run-step__note" data-testid="run-step-lapsed">
              <tc-icon name="alert" size="sm" />{{ 'run.leaseLapsed' | transloco }}
            </p>
          }
          @if (isHeld()) {
            <tc-job-event-tail
              [events]="eventsOf()(step().job.id)"
              [label]="'run.events.toggle' | transloco"
            />
          }
          @if (step().children.length > 0) {
            <ul class="run-step__children" data-testid="run-step-children">
              @for (child of step().children; track child.job.id) {
                <li>
                  <tc-run-child
                    [child]="child"
                    [repo]="repo()"
                    [nowMs]="nowMs()"
                    [events]="eventsOf()(child.job.id)"
                  />
                </li>
              }
            </ul>
          } @else if (!isLive()) {
            <p class="run-step__note" data-testid="run-step-no-children">
              {{ 'run.child.noChildren' | transloco }}
            </p>
          }
        </div>
      }
    </div>
  `,
  styles: `
    .run-step__toggle {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--space-1) var(--space-2);
      inline-size: 100%;
      min-height: var(--control-h-touch);
      padding: var(--space-1) 0;
      border: 0;
      background: none;
      color: inherit;
      font: inherit;
      text-align: start;
      cursor: pointer;
    }

    .run-step__title {
      font-weight: var(--fw-semibold);
    }

    .run-step__meta,
    .run-step__note {
      color: var(--text-2);
      font-size: var(--fs-sm);
    }

    .run-step__watch {
      padding-inline-start: var(--space-5);
      padding-block-end: var(--space-1);
    }

    .run-step__body {
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
      padding-inline-start: var(--space-5);
      padding-block-end: var(--space-2);
    }

    .run-step__note {
      display: flex;
      align-items: flex-start;
      gap: var(--space-1);
      margin: 0;
    }

    .run-step__children {
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
      margin: 0;
      padding: 0;
      list-style: none;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RunStep {
  readonly step = input.required<OrchestrationRunStepDto>();
  readonly open = input(false);
  readonly repo = input<string | null>(null);
  readonly nowMs = input.required<number>();
  /** The tail of a held job's events, from the view's jobs store; empty for any other job. */
  readonly eventsOf = input<(jobId: string) => readonly JobEventDto[]>(() => []);
  readonly toggled = output<void>();

  protected readonly bodyId = `tc-run-step-${nextStepId++}`;
  protected readonly mark = computed(() => jobStateIconOf(this.step().job));
  protected readonly stateKey = computed(() => jobStateKeyOf(this.step().job));
  protected readonly nextKey = computed(() => stepNextKeyOf(this.step()));
  protected readonly isHeld = computed(() => {
    const state = this.step().job.state;
    return state === 'claimed' || state === 'running';
  });
  protected readonly isLive = computed(() => this.isHeld() || this.step().job.state === 'queued');
  protected readonly isLapsed = computed(() => isLeaseLapsed(this.step().job, this.nowMs()));
  protected readonly summary = computed(() => jobOutcomeTextOf(this.step().job));
}
