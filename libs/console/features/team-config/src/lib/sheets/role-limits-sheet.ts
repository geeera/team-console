import { ChangeDetectionStrategy, Component, ElementRef, inject, signal } from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';
import { FormsModule } from '@angular/forms';
import { Button, DIALOG_DATA, DialogRef, Field, NumberInput, numberInputValueOf, SheetFooter } from '@console/shared/ui';
import { TEAM_CONFIG_BOUNDS, type TeamRoleSettings } from '@shared/contracts';
import { boundedIntegerOf } from '../team-fields';

export type RoleLimits = Pick<TeamRoleSettings, 'max_minutes' | 'max_turns' | 'max_parallel'>;

const LIMITS = [
  {
    key: 'max_minutes',
    label: 'teamConfig.limits.minutes',
    unit: 'teamConfig.unit.minutes',
    bound: TEAM_CONFIG_BOUNDS.maxMinutes,
  },
  { key: 'max_turns', label: 'teamConfig.limits.turns', unit: null, bound: TEAM_CONFIG_BOUNDS.maxTurns },
  {
    key: 'max_parallel',
    label: 'teamConfig.limits.parallel',
    unit: null,
    bound: TEAM_CONFIG_BOUNDS.maxParallel,
  },
] as const;

let nextLimitsId = 0;

/**
 * A role's per-job limits (#688, ADR 0009 d.6): minutes, turns and parallel jobs, each a whole number inside the
 * schema's bound with the range said under the field, in the kit's `NumberInput` (#1423 S7; minutes with their unit).
 * Done with a value out of range marks the field and focuses it; the draft changes only once all three are valid.
 */
@Component({
  selector: 'tc-role-limits-sheet',
  imports: [Button, Field, FormsModule, NumberInput, SheetFooter, TranslocoPipe],
  template: `
    <form class="limits" ngNoForm novalidate [id]="id" (submit)="done($event)">
      @for (limit of limits; track limit.key) {
        <tc-field
          [label]="limit.label | transloco"
          [hint]="'teamConfig.limits.range' | transloco: { min: limit.bound.min, max: limit.bound.max }"
          [error]="
            invalid().includes(limit.key)
              ? ('teamConfig.limits.range' | transloco: { min: limit.bound.min, max: limit.bound.max })
              : ''
          "
        >
          <tc-number-input
            [testId]="'limit-' + limit.key"
            [min]="limit.bound.min"
            [max]="limit.bound.max"
            [suffix]="limit.unit === null ? '' : (limit.unit | transloco)"
            [ngModel]="numberOf(values()[limit.key])"
            (ngModelChange)="onNumber(limit.key, $event)"
          />
        </tc-field>
      }
    </form>
    <ng-template tcSheetFooter="primary">
      <button tc-button type="submit" variant="primary" data-testid="limits-done" [attr.form]="id">
        {{ 'teamConfig.common.done' | transloco }}
      </button>
    </ng-template>
    <ng-template tcSheetFooter="secondary">
      <button tc-button type="button" (click)="ref.close()">
        {{ 'teamConfig.common.cancel' | transloco }}
      </button>
    </ng-template>
  `,
  styles: `
    .limits {
      display: flex;
      flex-direction: column;
      gap: var(--space-4);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RoleLimitsSheet {
  private readonly data = inject<RoleLimits>(DIALOG_DATA);
  protected readonly ref = inject<DialogRef<RoleLimits>>(DialogRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly id = `tc-role-limits-${nextLimitsId++}`;
  protected readonly limits = LIMITS;
  protected readonly values = signal<Record<keyof RoleLimits, string>>({
    max_minutes: String(this.data.max_minutes),
    max_turns: String(this.data.max_turns),
    max_parallel: String(this.data.max_parallel),
  });
  protected readonly invalid = signal<readonly (keyof RoleLimits)[]>([]);

  protected readonly numberOf = numberInputValueOf;

  /** The field reads a number (or `null`: empty, or text that is no number); Done judges it against the bound. */
  protected onNumber(key: keyof RoleLimits, read: number | null): void {
    this.values.update((values) => ({ ...values, [key]: read === null ? '' : String(read) }));
    this.invalid.update((keys) => keys.filter((invalid) => invalid !== key));
  }

  protected done(event: Event): void {
    event.preventDefault();
    const parsed = LIMITS.map(
      (limit) =>
        [limit.key, boundedIntegerOf(this.values()[limit.key], limit.bound.min, limit.bound.max)] as const,
    );
    const invalid = parsed.filter(([, value]) => value === null).map(([key]) => key);
    this.invalid.set(invalid);
    const first = invalid[0];
    if (first !== undefined) {
      this.host.nativeElement.querySelector<HTMLElement>(`[data-testid="limit-${first}"]`)?.focus();
      return;
    }
    this.ref.close(Object.fromEntries(parsed) as unknown as RoleLimits);
  }
}
