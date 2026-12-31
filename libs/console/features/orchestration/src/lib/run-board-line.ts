import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { isRunActive } from '@console/entities/orchestration';
import { projectRunRouteOf } from '@console/entities/project';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button, Icon, Monitor, TeamGlyph } from '@console/shared/ui';
import { ORCHESTRATE_MAX_STEPS, type OrchestrationDto } from '@shared/contracts';

/**
 * The board card's one line about the team run (#1036, UX spec D1): «Идёт · шаг n из 20» while a run is on, and the
 * link to the run view either way. Presentational: the run comes from the host's store; without one (a member's board,
 * which never reads the run, #1042) it is the link alone. A one-line monitor (#1182).
 */
@Component({
  selector: 'tc-run-board-line',
  imports: [Button, Icon, Monitor, RouterLink, TeamGlyph, TranslocoPipe],
  template: `
    <p tc-monitor class="run-board-line" data-testid="run-board-line">
      <tc-team-glyph class="run-board-line__glyph" name="orchestrator" size="sm" />
      @if (active(); as run) {
        <span data-testid="run-board-line-state">{{
          lineKey() | transloco: { n: run.steps, max: max }
        }}</span>
      }
      <!-- #1549: the one «Открыть …» treatment — a small secondary button with a chevron, on-ink inside the monitor. -->
      <a tc-button size="sm" data-testid="run-open" [routerLink]="link()">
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

    .run-board-line__glyph {
      color: var(--role-plan);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RunBoardLine {
  readonly slug = input.required<string>();
  readonly run = input<OrchestrationDto | null>(null);
  /** The account's work is stopped (#1559): the run waits for the resume, no step of it runs. */
  readonly isStopped = input(false);

  protected readonly max = ORCHESTRATE_MAX_STEPS;
  protected readonly link = computed(() => projectRunRouteOf(this.slug()));
  protected readonly lineKey = computed(() =>
    this.isStopped()
      ? 'run.boardLineStopped'
      : this.run()?.state === 'waiting-owner'
        ? 'run.boardLineWaiting'
        : 'run.boardLine',
  );
  protected readonly active = computed(() => {
    const run = this.run();
    return run !== null && isRunActive(run) ? run : null;
  });
}
