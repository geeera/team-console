import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button, Callout, Choice, DialogRef, Icon, SheetFooter } from '@console/shared/ui';

let nextConsentId = 0;

/**
 * The owner's consent before a schedule switches on under a Claude subscription (#1037 Q4): the #630 risk wording,
 * that the runs will start unattended, and a required tick. Switch on without the tick says why and focuses it. Closes
 * with `true` only when confirmed; the Worker records the consent with the save.
 */
@Component({
  selector: 'tc-schedule-consent-sheet',
  imports: [Button, Callout, Choice, Icon, SheetFooter, TranslocoPipe],
  template: `
    <form class="consent" novalidate [id]="id" (submit)="submit($event)">
      <p tc-callout tone="warning" class="consent__line">{{ 'teamConfig.access.risk' | transloco }}</p>
      <p class="consent__line">{{ 'schedule.consent.body' | transloco }}</p>
      <label tc-choice>
        <input
          type="checkbox"
          data-testid="schedule-consent-tick"
          [checked]="ticked()"
          [attr.aria-invalid]="missing() ? 'true' : null"
          [attr.aria-describedby]="missing() ? id + '-missing' : null"
          (change)="onTick($event)"
        />
        {{ 'schedule.consent.tick' | transloco }}
      </label>
      @if (missing()) {
        <p class="consent__missing" role="alert" [id]="id + '-missing'">
          <tc-icon name="alert" size="sm" /><span>{{ 'schedule.consent.missing' | transloco }}</span>
        </p>
      }
    </form>
    <ng-template tcSheetFooter="primary">
      <button tc-button type="submit" variant="primary" data-testid="schedule-consent-ok" [attr.form]="id">
        {{ 'schedule.consent.confirm' | transloco }}
      </button>
    </ng-template>
    <ng-template tcSheetFooter="secondary">
      <button tc-button type="button" (click)="ref.close(false)">{{ 'schedule.cancel' | transloco }}</button>
    </ng-template>
  `,
  styles: `
    .consent {
      display: flex;
      flex-direction: column;
      gap: var(--space-4);
    }

    .consent__line,
    .consent__missing {
      margin: 0;
    }

    .consent__missing {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      color: var(--danger-text);
      font-size: var(--fs-sm);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ScheduleConsentSheet {
  protected readonly ref = inject<DialogRef<boolean>>(DialogRef);

  protected readonly id = `tc-schedule-consent-${nextConsentId++}`;
  protected readonly ticked = signal(false);
  protected readonly missing = signal(false);

  protected onTick(event: Event): void {
    if (event.target instanceof HTMLInputElement) {
      this.ticked.set(event.target.checked);
      this.missing.set(false);
    }
  }

  protected submit(event: Event): void {
    event.preventDefault();
    if (this.ticked()) {
      this.ref.close(true);
      return;
    }
    this.missing.set(true);
    (event.target as HTMLFormElement | null)
      ?.querySelector<HTMLInputElement>('input[type="checkbox"]')
      ?.focus();
  }
}
