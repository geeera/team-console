import { booleanAttribute, ChangeDetectionStrategy, Component, computed, input, model } from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';
import { Choice, ChoiceGroup } from '@console/shared/ui';
import type { RunnerProjectScope } from '@shared/contracts';
import { RunnerProjectsPicker, type RunnerProjectOption } from './runner-projects-picker';

let nextPickerId = 0;

/**
 * Which projects a runner serves (#775, `runners.project_scope`): every project of the account, present and future
 * (`all`, the default for a new runner), or only the ticked ones (`selected`, the projects picker below the radio).
 * Used by enrolment and by the scope editor. The hint under `all` says plainly what it covers.
 *
 * Owner decision D3 (a subscription runner takes only the enrolling owner's projects) is its own visible line, shown
 * unless the account is known to have exactly one owner (`ownerCount`), so the safe text wins while the count is
 * unknown. An unknown count gets the conditional wording (#878): it never claims owners the account may not have.
 *
 * What serving a project lets the runner read is said here, where the owner decides it (#1695, SECURITY C9): shown under
 * both scopes and independent of any switch, because it is the owner's consent, not a report of today's access.
 *
 * `allowedProjects` stays as the owner left it when they switch to `all`, so switching back restores the list; the
 * Worker stores `[]` under `all`.
 */
@Component({
  selector: 'tc-runner-scope-picker',
  imports: [Choice, ChoiceGroup, RunnerProjectsPicker, TranslocoPipe],
  template: `
    <div class="runner-scope">
      <fieldset tc-choice-group [legend]="legend()" [attr.aria-describedby]="groupName + '-reads'">
        <label tc-choice>
          <input
            type="radio"
            value="all"
            data-testid="runner-scope-all"
            [name]="groupName"
            [checked]="scope() === 'all'"
            [disabled]="disabled() || allLocked()"
            [attr.aria-describedby]="
              showsOwners() ? groupName + '-all-hint ' + groupName + '-all-owners' : groupName + '-all-hint'
            "
            (change)="scope.set('all')"
          />
          {{ 'runners.scope.all' | transloco }}
          <small tc-choice-hint [id]="groupName + '-all-hint'">{{
            'runners.scope.allHint' | transloco
          }}</small>
          @if (showsOwners()) {
            <small tc-choice-hint data-testid="runner-scope-owners" [id]="groupName + '-all-owners'">{{
              ownersKey() | transloco
            }}</small>
          }
        </label>
        <label tc-choice>
          <input
            type="radio"
            value="selected"
            data-testid="runner-scope-selected"
            [name]="groupName"
            [checked]="scope() === 'selected'"
            [disabled]="disabled()"
            [attr.aria-describedby]="groupName + '-selected-hint'"
            (change)="scope.set('selected')"
          />
          {{ 'runners.scope.selected' | transloco }}
          <small tc-choice-hint [id]="groupName + '-selected-hint'">{{
            'runners.scope.selectedHint' | transloco
          }}</small>
        </label>
      </fieldset>
      <div class="runner-scope__reads" data-testid="runner-scope-reads" [id]="groupName + '-reads'">
        <p class="runner-scope__reads-title">{{ 'runners.scope.readsTitle' | transloco }}</p>
        <p>{{ 'runners.scope.reads' | transloco }}</p>
      </div>
      @if (scope() === 'selected') {
        <tc-runner-projects-picker
          [legend]="projectsLegend()"
          [projects]="projects()"
          [disabled]="disabled()"
          [lockedSlugs]="lockedSlugs()"
          [(selected)]="selected"
        />
      }
    </div>
  `,
  styles: `
    .runner-scope {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: var(--space-4);
    }

    .runner-scope__reads {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: var(--space-1);
      font-size: var(--fs-sm);
      color: var(--text-2);
    }

    .runner-scope__reads p {
      margin: 0;
    }

    .runner-scope__reads .runner-scope__reads-title {
      font-weight: var(--fw-semibold);
      color: var(--text);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RunnerScopePicker {
  /** Already translated. */
  readonly legend = input.required<string>();
  /** The projects picker's legend under `selected`; already translated. */
  readonly projectsLegend = input.required<string>();
  readonly projects = input.required<readonly RunnerProjectOption[]>();
  readonly scope = model<RunnerProjectScope>('all');
  readonly selected = model<readonly string[]>([]);
  readonly disabled = input(false, { transform: booleanAttribute });
  /** `all` may not be chosen now (#825: it would add projects a non-enroller cannot add); the screen says why. */
  readonly allLocked = input(false, { transform: booleanAttribute });
  /** Project rows that may not be ticked now, as `RunnerProjectsPicker.lockedSlugs`. */
  readonly lockedSlugs = input<ReadonlySet<string>>(new Set());
  /** The account's owners; `null` while unknown or unread. Only a known `1` hides the D3 line. */
  readonly ownerCount = input<number | null>(null);

  protected readonly showsOwners = computed(() => this.ownerCount() !== 1);
  protected readonly ownersKey = computed(() =>
    this.ownerCount() === null ? 'runners.scope.allOwnersUnknown' : 'runners.scope.allOwners',
  );

  protected readonly groupName = `tc-runner-scope-${nextPickerId++}`;
}
