import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { budgetMoneyOf, budgetMonthOf } from '@console/entities/team-run';
import { intlLocaleOf, localDayOf, TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { Callout } from '@console/shared/ui';
import type { MonthWithBudget } from './budget-month';

/**
 * A waived month (#737): "Resume this month" was chosen, so `waivedAt` is set and the month has a budget — whose amount
 * only the owner is sent (#1428).
 */
export type WaivedMonthDto = MonthWithBudget & { readonly waivedAt: string };

/** The first day of the UTC month after `month` (`YYYY-MM`), when the budget caps the team again; `null` if malformed. */
export function waiverEndOf(month: string): Date | null {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (match === null) {
    return null;
  }
  return new Date(Date.UTC(Number(match[1]), Number(match[2]), 1));
}

/** "1 декабря" / "1 December" of a UTC instant, in UTC: the month ends at UTC midnight, wherever the owner is. */
export function utcDayOf(at: Date, lang: string): string {
  return new Intl.DateTimeFormat(intlLocaleOf(lang), {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(at);
}

const capitalised = (text: string): string => text.charAt(0).toLocaleUpperCase() + text.slice(1);

/**
 * The waived month in Settings › Team › Limits (#688 from #737): the owner chose "Resume this month", so the budget no
 * longer stops the team this month, and a changed budget ends the waiver at once. While the budget is being changed
 * the note turns moss and says the month is capped again at the new figure (the approved wireframe). Read from `GET …/team/status`
 * `budget.waivedAt`, never decided here.
 */
@Component({
  selector: 'tc-waived-month',
  imports: [Callout, TranslocoPipe],
  template: `
    <section
      tc-callout
      data-testid="team-waived"
      aria-labelledby="tc-team-waived-title"
      [tone]="editing() === null ? 'warning' : 'success'"
      [attr.data-editing]="editing() === null ? null : 'true'"
    >
      <h3 tc-callout-title id="tc-team-waived-title">
        {{
          (isMember() ? 'teamConfig.budget.waivedTitleMember' : 'teamConfig.budget.waivedTitle')
            | transloco: { month: words().month }
        }}
      </h3>
      <p class="waived__text" data-testid="team-waived-body">
        {{
          (isMember() ? 'teamConfig.budget.waivedBodyMember' : 'teamConfig.budget.waivedBody')
            | transloco: words()
        }}
      </p>
      @if (editing(); as edit) {
        <p class="waived__text waived__ends" data-testid="team-waived-ends" aria-live="polite">
          @if (edit.usd === null) {
            {{ 'teamConfig.budget.waivedEditingNone' | transloco }}
          } @else {
            {{
              'teamConfig.budget.waivedEditing'
                | transloco: { month: words().monthLower, budget: moneyOf(edit.usd) }
            }}
          }
        </p>
      } @else if (!isMember()) {
        <!-- #1457: "changing the budget ends the waiver" names an owner-only action (#1428 budget, #1446 title) -->
        <p class="waived__text waived__ends" data-testid="team-waived-ends" aria-live="polite">
          {{ 'teamConfig.budget.waivedEnds' | transloco }}
        </p>
      }
    </section>
  `,
  styles: `
    .waived__text {
      margin: 0;
    }

    .waived__ends {
      margin-top: var(--space-2);
      color: var(--text-2);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WaivedMonth {
  private readonly transloco = inject(TranslocoService);
  private readonly lang = toSignal(this.transloco.langChanges$, {
    initialValue: this.transloco.getActiveLang(),
  });

  readonly month = input.required<WaivedMonthDto>();
  /** The budget the owner is typing, while it differs from the stored one; `null` when it is not being changed. */
  readonly editing = input<{ readonly usd: number | null } | null>(null);

  protected readonly words = computed(() => {
    const month = this.month();
    const lang = this.lang();
    const end = waiverEndOf(month.month);
    return {
      month: capitalised(budgetMonthOf(month.month, lang)),
      monthLower: budgetMonthOf(month.month, lang),
      date: localDayOf(month.waivedAt, lang),
      // A member is sent neither the spend (#1419) nor the budget (#1428): the line then names the dates alone.
      spent: month.spentUsd === undefined ? null : budgetMoneyOf(month.spentUsd, lang),
      budget: month.budgetUsd === undefined ? null : budgetMoneyOf(month.budgetUsd, lang),
      until: end === null ? month.month : utcDayOf(end, lang),
    };
  });

  // #1446: a member is sent neither spend nor budget, so the title must not say "no limit" either — that still
  // names the budget's shape (#1428 left only the body worded for a member).
  protected readonly isMember = computed(() => {
    const month = this.month();
    return month.spentUsd === undefined || month.budgetUsd === undefined;
  });

  protected moneyOf(usd: number): string {
    return budgetMoneyOf(usd, this.lang());
  }
}
