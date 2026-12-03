import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { Button } from '../button/button';
import { Callout } from '../callout/callout';
import { Choice } from '../choice/choice';
import { Icon } from '../icon/icon';
import { SheetFooter } from './sheet-footer';

/** What a `TickConfirmSheet` says, already translated by the caller. */
export interface TickConfirmData {
  /** The risk, in the warning tone, first. */
  readonly warning: string;
  /** Further lines under the warning, one paragraph each. */
  readonly lines?: readonly string[];
  /** The statement the reader must tick. */
  readonly tick: string;
  /** Said and focused when Confirm is pressed without the tick. */
  readonly missing: string;
  readonly confirm: string;
  readonly cancel: string;
  /** `data-testid`s of the tick box and the confirm button, so a page keeps its own. */
  readonly testIds: { readonly tick: string; readonly confirm: string };
}

let nextTickConfirmId = 0;

/**
 * An explicit consent to a risk (#688's subscription choice, #1037's unattended schedule): the warning, any further
 * lines, and a required tick. Confirm without the tick says why and focuses it. Opened with `Sheet.open` and
 * `role: 'alertdialog'`; closes with `true` only when confirmed.
 */
@Component({
  selector: 'tc-tick-confirm-sheet',
  imports: [Button, Callout, Choice, Icon, SheetFooter],
  template: `
    <form class="tick-confirm" novalidate [id]="id" (submit)="submit($event)">
      <p tc-callout tone="warning" class="tick-confirm__line">{{ data.warning }}</p>
      @for (line of data.lines ?? []; track $index) {
        <p class="tick-confirm__line">{{ line }}</p>
      }
      <label tc-choice>
        <input
          type="checkbox"
          [attr.data-testid]="data.testIds.tick"
          [checked]="ticked()"
          [attr.aria-invalid]="missing() ? 'true' : null"
          [attr.aria-describedby]="missing() ? id + '-missing' : null"
          (change)="onTick($event)"
        />
        {{ data.tick }}
      </label>
      @if (missing()) {
        <p class="tick-confirm__missing" role="alert" [id]="id + '-missing'">
          <tc-icon name="alert" size="sm" /><span>{{ data.missing }}</span>
        </p>
      }
    </form>
    <ng-template tcSheetFooter="primary">
      <button
        tc-button
        type="submit"
        variant="primary"
        [attr.data-testid]="data.testIds.confirm"
        [attr.form]="id"
      >
        {{ data.confirm }}
      </button>
    </ng-template>
    <ng-template tcSheetFooter="secondary">
      <button tc-button type="button" (click)="ref.close(false)">{{ data.cancel }}</button>
    </ng-template>
  `,
  styles: `
    .tick-confirm {
      display: flex;
      flex-direction: column;
      gap: var(--space-4);
    }

    .tick-confirm__line,
    .tick-confirm__missing {
      margin: 0;
    }

    .tick-confirm__missing {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      color: var(--danger-text);
      font-size: var(--fs-sm);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TickConfirmSheet {
  protected readonly ref = inject<DialogRef<boolean>>(DialogRef);
  protected readonly data = inject<TickConfirmData>(DIALOG_DATA);

  protected readonly id = `tc-tick-confirm-${nextTickConfirmId++}`;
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
