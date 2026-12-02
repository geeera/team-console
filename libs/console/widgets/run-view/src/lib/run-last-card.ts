import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { LocalTimePipe, TranslocoPipe } from '@console/shared/i18n';
import { Icon, Ledger, LedgerRow, StatusCard, type StatusCardTone } from '@console/shared/ui';
import {
  ORCHESTRATE_MAX_STEPS,
  type OrchestrationEndReason,
  type OrchestrationLastRunDto,
} from '@shared/contracts';

let nextCardId = 0;

const TONES: Readonly<Record<OrchestrationEndReason, StatusCardTone>> = {
  done: 'success',
  cap: 'warning',
  stopped: 'neutral',
};

/**
 * «Прошлый прогон» (UX spec #1036 D3, S7–S9): how the last run ended — done, the step cap said plainly as an automatic
 * stop (D4), or stopped by the owner — and its tasks by outcome. Shown while idle; Start again is the header's button.
 */
@Component({
  selector: 'tc-run-last-card',
  imports: [Icon, Ledger, LedgerRow, LocalTimePipe, StatusCard, TranslocoPipe],
  template: `
    <article
      tc-status-card
      data-testid="run-last"
      [tone]="tone()"
      [attr.data-reason]="last().reason"
      [attr.aria-labelledby]="titleId"
    >
      <div tc-status-card-row>
        <span tc-status-card-mark aria-hidden="true"><tc-icon [name]="mark()" size="sm" /></span>
        <h2 tc-status-card-title [id]="titleId">{{ 'run.last.title' | transloco }}</h2>
      </div>
      <p tc-status-card-body data-testid="run-last-text">
        @switch (last().reason) {
          @case ('done') {
            {{ 'run.last.done' | transloco: { n: last().steps } }}
          }
          @case ('cap') {
            {{ 'run.last.cap' | transloco: { max: max } }}
          }
          @case ('stopped') {
            {{ 'run.last.stopped' | transloco: { time: (last().endedAt | localTime), n: last().steps } }}
          }
        }
      </p>
      <dl tc-ledger>
        <div tc-ledger-row [label]="'jobs.state.finished' | transloco">{{ last().children.finished }}</div>
        <div tc-ledger-row [label]="'jobs.state.failed' | transloco">{{ last().children.failed }}</div>
        <div tc-ledger-row [label]="'jobs.state.cancelled' | transloco">{{ last().children.cancelled }}</div>
      </dl>
    </article>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RunLastCard {
  readonly last = input.required<OrchestrationLastRunDto>();

  protected readonly max = ORCHESTRATE_MAX_STEPS;
  protected readonly titleId = `tc-run-last-${nextCardId++}`;
  protected readonly tone = computed(() => TONES[this.last().reason]);
  protected readonly mark = computed(() =>
    this.last().reason === 'done' ? 'check' : this.last().reason === 'cap' ? 'alert' : 'minus',
  );
}
