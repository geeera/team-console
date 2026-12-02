import { ChangeDetectionStrategy, Component, computed, effect, inject, input, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { isRunActive, OrchestrationStore } from '@console/entities/orchestration';
import { projectRunRouteOf } from '@console/entities/project';
import { TranslocoPipe } from '@console/shared/i18n';
import { Icon } from '@console/shared/ui';
import { ORCHESTRATE_MAX_STEPS, type OrchestrationDto } from '@shared/contracts';

/**
 * The board card's one line about the team run (#1036, UX spec D1): «Идёт · шаг n из 20» while a run is on, and the
 * link to the run view either way. Presentational: the run comes from the host's store.
 */
@Component({
  selector: 'tc-run-board-line',
  imports: [Icon, RouterLink, TranslocoPipe],
  template: `
    <p class="run-board-line" data-testid="run-board-line">
      @if (active(); as run) {
        <span data-testid="run-board-line-state">{{
          'run.boardLine' | transloco: { n: run.steps, max: max }
        }}</span>
      }
      <a class="run-board-line__link" data-testid="run-open" [routerLink]="link()">
        {{ 'run.openRun' | transloco }}<tc-icon name="chevron-right" size="sm" />
      </a>
    </p>
  `,
  styles: `
    .run-board-line {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--space-1) var(--space-3);
      margin: 0;
      color: var(--text-2);
      font-size: var(--fs-sm);
    }

    .run-board-line__link {
      display: inline-flex;
      align-items: center;
      gap: var(--space-1);
      min-height: var(--control-h-touch);
      color: var(--accent-text);
      font-weight: var(--fw-semibold);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RunBoardLine {
  readonly slug = input.required<string>();
  readonly run = input<OrchestrationDto | null>(null);

  protected readonly max = ORCHESTRATE_MAX_STEPS;
  protected readonly link = computed(() => projectRunRouteOf(this.slug()));
  protected readonly active = computed(() => {
    const run = this.run();
    return run !== null && isRunActive(run) ? run : null;
  });
}

/**
 * The same line for a reader without the controls (a member of the account, #1036 S14): it reads the run itself, at
 * the controls' cadence.
 */
@Component({
  selector: 'tc-run-board-summary',
  imports: [RunBoardLine],
  providers: [OrchestrationStore],
  template: `<tc-run-board-line [slug]="slug()" [run]="store.run()" />`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RunBoardSummary {
  protected readonly store = inject(OrchestrationStore);
  readonly slug = input.required<string>();

  constructor() {
    effect((onCleanup) => {
      const slug = this.slug();
      untracked(() => onCleanup(this.store.watch(slug)));
    });
  }
}
