import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import type { TeamGraphHelper } from '@console/entities/team-graph';
import { TranslocoPipe } from '@console/shared/i18n';
import { LiveDot } from '@console/shared/ui';
import type { TeamRole } from '@shared/contracts';
import { TeamGraphModel } from '../node/team-graph-model';
import { roleNameKeyOf } from '../team-graph-words';

/**
 * «Помогают» (UX spec N10): the six supporting roles in a quiet row under the flow, a separate group from the graph's
 * roving stops. A role lights up with a live dot while it has a job; a switched-off one is dashed.
 */
@Component({
  selector: 'tc-team-graph-helpers',
  imports: [LiveDot, TeamGraphModel, TranslocoPipe],
  template: `
    <span id="tc-team-graph-helpers" class="tg-helpers__title">{{ 'teamGraph.helpers' | transloco }}</span>
    <ul class="tg-helpers__list">
      @for (helper of helpers(); track helper.role) {
        <li>
          <button
            type="button"
            class="tg-helpers__role"
            [class.tg-helpers__role--off]="helper.isOff"
            [class.tg-helpers__role--live]="helper.running > 0"
            [class.tg-helpers__role--selected]="selectedRole() === helper.role"
            [attr.data-select]="'helper:' + helper.role"
            [attr.aria-expanded]="selectedRole() === helper.role"
            (click)="opened.emit(helper.role)"
          >
            @if (helper.running > 0) {
              <tc-live-dot [paused]="!isMoving()" />
            }
            <span>{{ roleKey(helper.role) | transloco }}</span>
            @if (helper.running > 0) {
              <span class="tc-sr-only">{{
                'teamGraph.state.working' | transloco: { n: helper.running }
              }}</span>
            }
            @if (helper.isOff || helper.model !== null) {
              <tc-team-graph-model [model]="helper.model" [isOff]="helper.isOff" />
            }
          </button>
        </li>
      }
    </ul>
  `,
  styleUrl: './team-graph-helpers.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'group', 'aria-labelledby': 'tc-team-graph-helpers' },
})
export class TeamGraphHelpers {
  readonly helpers = input.required<readonly TeamGraphHelper[]>();
  readonly selectedRole = input<TeamRole | null>(null);
  readonly isMoving = input(false);
  readonly opened = output<TeamRole>();

  protected readonly roleKey = roleNameKeyOf;
}
