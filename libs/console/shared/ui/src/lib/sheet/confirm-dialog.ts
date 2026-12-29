import { Dialog, DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, forwardRef, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { Button } from '../button/button';
import { DatePicker, type DatePickerProblem } from '../date-picker/date-picker';
import { Icon } from '../icon/icon';
import { SheetFooter } from './sheet-footer';

/**
 * What `ConfirmInput.check` says about the current value, re-evaluated on every keystroke or date pick (#218: the
 * freeze days of a chosen demo date). Already translated.
 */
export interface ConfirmCheck {
  /** Why the value cannot be sent; shown under the field, the field is `aria-invalid` and Confirm does nothing. */
  readonly error?: string;
  /** Replaces the field's `hint` while there is no error. */
  readonly hint?: string;
  /** A caution under the hint in the warning tone; it does not block Confirm. */
  readonly warning?: string;
  /** Confirm's label for this value, e.g. "Move to 16 October". */
  readonly confirmLabel?: string;
  /** The value is valid but sending it changes nothing (the same date): Confirm does nothing. */
  readonly isBlocked?: boolean;
}

/** An optional field in a confirmation (#114: the reason for a pause; #218: a date); its value goes to `action`. */
export interface ConfirmInput {
  readonly label: string;
  readonly hint?: string;
  readonly maxLength?: number;
  /** `date` is the kit's `DatePicker` (`YYYY-MM-DD` values, typed as `ДД.ММ.ГГГГ`); text by default. */
  readonly type?: 'text' | 'date';
  /** The value the field opens with. */
  readonly value?: string;
  /** Bounds of a date field, `YYYY-MM-DD`: days outside are off in the calendar; `check` and the server decide. */
  readonly min?: string;
  readonly max?: string;
  /** A date field's decorations (#346): the current day circled, a run of days (the freeze) hatched; translated words. */
  readonly marked?: { readonly day: string; readonly label: string };
  readonly hatched?: { readonly from: string; readonly to: string; readonly label: string };
  readonly check?: (value: string) => ConfirmCheck;
}

/**
 * Thrown by a confirmation's `action` to say why it did not happen, in words the owner can act on (a rate limit and
 * when to try again). The dialog stays open with the message as an alert; any other error shows `errorMessage`.
 * `refill` replaces the field's value (a conflict: the live value the owner should look at before sending again).
 * `link` is the one place the refusal is fixed (#750: "Set the token"); following it closes every open sheet.
 * `next` says what the buttons do from here when trying the same again is not the answer (#1559).
 */
export class ConfirmFailure extends Error {
  constructor(
    message: string,
    readonly refill?: string,
    readonly link?: ConfirmFailureLink,
    readonly next?: ConfirmFailureNext,
  ) {
    super(message);
    this.name = 'ConfirmFailure';
  }
}

/** A way out of a refusal: router commands and their label, already translated. */
export interface ConfirmFailureLink {
  readonly label: string;
  readonly route: readonly string[];
}

/** The buttons after one failure (#1559), already translated; a new attempt puts the dialog's own back. */
export interface ConfirmFailureNext {
  /** `retry` (the default) runs the action again, `close` only closes the dialog as cancelled, `none` hides Confirm. */
  readonly confirm?: 'retry' | 'close' | 'none';
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
}

/** What a running `action` can tell its dialog. */
export interface ConfirmProgress {
  /** The outcome is unknown and being looked up (#1559): `message` replaces Confirm until the action settles. */
  checking(message: string): void;
}

/** A point of a confirmation; `lead` is a run-in in bold ("Kept:"). */
export interface ConfirmItem {
  readonly lead?: string;
  readonly text: string;
}

/**
 * An external page to read before deciding (#370: an untrusted item's GitHub source), already translated; opens in
 * a new tab, between the message and the buttons, so the dialog stays open while the owner reads it there.
 */
export interface ConfirmLink {
  readonly label: string;
  readonly href: string;
}

export interface ConfirmOptions {
  readonly title: string;
  /** Left out when the points say it all. */
  readonly message?: string;
  /** Points under the message, e.g. what happens to runs in progress. */
  readonly items?: readonly (string | ConfirmItem)[];
  /** A quieter second paragraph under the message, e.g. what is left behind. */
  readonly note?: string;
  /** Shown above the message in the danger tone: something to check before confirming. */
  readonly warning?: string;
  /** Between the message and the buttons (#370); the one place to read more before deciding. */
  readonly link?: ConfirmLink;
  readonly input?: ConfirmInput;
  /** Defaults to the kit's "Confirm" / "Cancel". */
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
  /** Confirm's label after a failed action; the kit's "Try again" by default. */
  readonly retryLabel?: string;
  /** `danger` for destructive answers such as archiving. */
  readonly tone?: 'default' | 'danger';
  /**
   * The work behind Confirm, given the field's trimmed value ('' without one). While it runs the dialog stays open,
   * Confirm reads `busyLabel` and Escape, the scrim and the close button do nothing; a rejection keeps the dialog
   * open with the `ConfirmFailure` message (or `errorMessage`) as an alert, and Confirm becomes Try again.
   * The dialog always passes `progress`; it is optional because an action also runs without a dialog to tell.
   */
  readonly action?: (input: string, progress?: ConfirmProgress) => Promise<unknown>;
  readonly busyLabel?: string;
  readonly errorMessage?: string;
}

/** What `ConfirmDialog` receives: the options plus the id `Sheet.confirm()` gave the message for `aria-describedby`. */
export interface ConfirmDialogData extends ConfirmOptions {
  readonly messageId: string;
}

let nextFieldId = 0;

/** The body of `Sheet.confirm()`: warning, message, points, note, optional field, error, Cancel (focused first), Confirm. */
@Component({
  selector: 'tc-confirm-dialog',
  // forwardRef: DatePicker opens its calendar through `Sheet`, which opens this dialog — a module cycle.
  imports: [Button, forwardRef(() => DatePicker), FormsModule, Icon, RouterLink, SheetFooter, TranslocoPipe],
  template: `
    @if (options.warning) {
      <p class="tc-confirm__warning"><tc-icon name="alert" size="sm" />{{ options.warning }}</p>
    }
    <div class="tc-confirm__text" [id]="options.messageId">
      @if (options.message) {
        <p class="tc-confirm__message">{{ options.message }}</p>
      }
      @if (items.length > 0) {
        <ul class="tc-confirm__items">
          @for (item of items; track $index) {
            @if (item.lead) {
              <li>
                <b>{{ item.lead }}</b> {{ item.text }}
              </li>
            } @else {
              <li>{{ item.text }}</li>
            }
          }
        </ul>
      }
    </div>
    @if (options.link; as link) {
      <a
        class="tc-confirm__link"
        data-testid="confirm-link"
        [href]="link.href"
        target="_blank"
        rel="noopener noreferrer"
        >{{ link.label }}<span class="tc-sr-only"> {{ 'ui.frame.newTab' | transloco }}</span
        ><tc-icon name="external" size="sm"
      /></a>
    }
    @if (options.note) {
      <p class="tc-confirm__note">{{ options.note }}</p>
    }
    @if (options.input; as field) {
      <div class="tc-confirm__field">
        <label class="tc-confirm__label" [for]="fieldId">{{ field.label }}</label>
        @if (field.type === 'date') {
          <tc-date-picker
            class="tc-confirm__date"
            [inputId]="fieldId"
            [label]="field.label"
            [min]="field.min ?? null"
            [max]="field.max ?? null"
            [markedDay]="field.marked?.day ?? null"
            [markedLabel]="field.marked?.label ?? ''"
            [hatchedRange]="field.hatched ? { min: field.hatched.from, max: field.hatched.to } : null"
            [hatchedLabel]="field.hatched?.label ?? ''"
            [describedBy]="hasHint() ? fieldId + '-hint' : null"
            [invalid]="!!checked()?.error"
            [readonly]="running()"
            [ngModel]="value()"
            (ngModelChange)="value.set($event ?? '')"
            (problemChange)="pickerProblem.set($event)"
            (keydown.enter)="onDateEnter($event)"
          />
        } @else {
          <input
            class="tc-confirm__input tc-field-edge"
            autocomplete="off"
            enterkeyhint="done"
            type="text"
            [id]="fieldId"
            [attr.maxlength]="field.maxLength ?? null"
            [attr.aria-describedby]="hasHint() ? fieldId + '-hint' : null"
            [attr.aria-invalid]="checked()?.error ? 'true' : null"
            [readOnly]="running()"
            [value]="value()"
            (input)="value.set($any($event.target).value)"
            (keydown.enter)="$event.preventDefault(); confirm()"
          />
        }
        @if (field.check || field.type === 'date') {
          <!-- Follows the value: polite, so a freeze range or a refusal is read after the pick, not over it. -->
          <div class="tc-confirm__check" [id]="fieldId + '-hint'" aria-live="polite">
            @if (checked()?.error; as error) {
              <p class="tc-confirm__invalid"><tc-icon name="alert" size="sm" />{{ error }}</p>
            } @else {
              @if (checked()?.hint ?? field.hint; as hint) {
                <p class="tc-confirm__hint">{{ hint }}</p>
              }
              @if (checked()?.warning; as warning) {
                <p class="tc-confirm__caution"><tc-icon name="alert" size="sm" />{{ warning }}</p>
              }
            }
          </div>
        } @else if (field.hint) {
          <p class="tc-confirm__hint" [id]="fieldId + '-hint'">{{ field.hint }}</p>
        }
      </div>
    }
    @if (failure(); as message) {
      <p class="tc-confirm__error" role="alert"><tc-icon name="alert" size="sm" />{{ message }}</p>
      @if (failureLink(); as link) {
        <a
          class="tc-confirm__link"
          data-testid="confirm-failure-link"
          [routerLink]="link.route"
          (click)="leave()"
        >
          {{ link.label }}<tc-icon name="chevron-right" size="sm" />
        </a>
      }
    }
    <!-- Always there, so the words that arrive in it are announced. -->
    <p class="tc-confirm__checking" role="status">{{ checking() }}</p>
    <!-- In the frame's footer, so Cancel and Confirm stay in view however long the text is (#274). -->
    <ng-template tcSheetFooter="primary">
      @if (hasConfirm()) {
        <button
          tc-button
          type="button"
          class="tc-confirm__ok"
          [variant]="options.tone === 'danger' && next()?.confirm !== 'close' ? 'danger' : 'primary'"
          [loading]="running()"
          [attr.aria-disabled]="running() || isHeld() ? 'true' : null"
          (click)="confirm()"
        >
          @if (running() && options.busyLabel) {
            {{ options.busyLabel }}
          } @else if (failure() !== null && !isHeld()) {
            {{ next()?.confirmLabel || options.retryLabel || ('ui.error.retry' | transloco) }}
          } @else {
            {{ checked()?.confirmLabel || options.confirmLabel || ('ui.confirm.ok' | transloco) }}
          }
        </button>
      }
    </ng-template>
    <ng-template tcSheetFooter="secondary">
      <button
        tc-button
        type="button"
        class="tc-confirm__cancel"
        [attr.aria-disabled]="running() ? 'true' : null"
        (click)="cancel()"
      >
        {{ next()?.cancelLabel || options.cancelLabel || ('ui.confirm.cancel' | transloco) }}
      </button>
    </ng-template>
  `,
  styleUrl: './confirm-dialog.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConfirmDialog {
  protected readonly options = inject<ConfirmDialogData>(DIALOG_DATA);
  private readonly ref = inject<DialogRef<boolean>>(DialogRef);
  private readonly dialogs = inject(Dialog);
  private readonly transloco = inject(TranslocoService);
  private readonly document = inject(DOCUMENT);

  protected readonly items: readonly ConfirmItem[] = (this.options.items ?? []).map((item) =>
    typeof item === 'string' ? { text: item } : item,
  );
  protected readonly fieldId = `tc-confirm-field-${nextFieldId++}`;
  protected readonly running = signal(false);
  /** The alert after a failed action; `null` while none failed. */
  protected readonly failure = signal<string | null>(null);
  protected readonly failureLink = signal<ConfirmFailureLink | null>(null);
  /** What the last failure made of the buttons. */
  protected readonly next = signal<ConfirmFailureNext | null>(null);
  /** The words while the action looks up what happened; empty otherwise. */
  protected readonly checking = signal('');
  protected readonly hasConfirm = computed(() => this.checking() === '' && this.next()?.confirm !== 'none');
  protected readonly value = signal(this.options.input?.value ?? '');
  /** The date field's own finding (text that is not a date, a day outside min/max); `null` for a text field. */
  protected readonly pickerProblem = signal<DatePickerProblem | null>(null);
  /**
   * The caller's check, except that text which is not a date is the picker's to explain; the picker's min/max finding
   * shows only when the check found nothing (#307 spec §5: the feature's own messages come first).
   */
  protected readonly checked = computed((): ConfirmCheck | null => {
    const problem = this.pickerProblem();
    if (problem?.kind === 'invalid') {
      return { error: problem.message };
    }
    const checked = this.options.input?.check?.(this.value()) ?? null;
    if (problem !== null && checked?.error === undefined) {
      return { ...checked, error: problem.message };
    }
    return checked;
  });
  /** The field's value cannot be sent as it is: Confirm stays focusable and says nothing new. */
  protected readonly isHeld = computed(() => {
    const checked = this.checked();
    return checked !== null && (checked.error !== undefined || checked.isBlocked === true);
  });
  protected readonly hasHint = computed(
    () =>
      this.options.input?.check !== undefined ||
      this.options.input?.type === 'date' ||
      (this.options.input?.hint ?? '') !== '',
  );

  /** Enter in the typed date sends the form, as in a text field; Enter on the calendar button opens the calendar. */
  protected onDateEnter(event: Event): void {
    if (event.target instanceof HTMLInputElement) {
      event.preventDefault();
      void this.confirm();
    }
  }

  /** The failure's link leads to another screen: no sheet stays over it (the commands sheet below this one too). */
  protected leave(): void {
    this.dialogs.closeAll();
  }

  protected cancel(): void {
    if (!this.running()) {
      this.ref.close(false);
    }
  }

  protected async confirm(): Promise<void> {
    if (this.next()?.confirm === 'close') {
      this.ref.close(false);
      return;
    }
    const action = this.options.action;
    if (action === undefined) {
      this.ref.close(true);
      return;
    }
    if (this.running() || this.isHeld()) {
      return;
    }
    this.running.set(true);
    this.failure.set(null);
    this.failureLink.set(null);
    this.next.set(null);
    // aria-disabled, not disabled: the focused Confirm keeps focus while the work runs.
    this.ref.disableClose = true;
    try {
      await action(this.value().trim(), {
        checking: (message) => {
          this.leaveConfirm();
          this.checking.set(message);
        },
      });
    } catch (error: unknown) {
      // The caller's action owns its own logging; the dialog only says why it did not happen.
      this.failure.set(
        error instanceof ConfirmFailure
          ? error.message
          : this.options.errorMessage || this.transloco.translate('ui.error.title'),
      );
      if (error instanceof ConfirmFailure && error.refill !== undefined) {
        this.value.set(error.refill);
      }
      this.failureLink.set(error instanceof ConfirmFailure ? (error.link ?? null) : null);
      const next = error instanceof ConfirmFailure ? (error.next ?? null) : null;
      if (next?.confirm === 'none') {
        this.leaveConfirm();
      }
      this.next.set(next);
      return;
    } finally {
      this.checking.set('');
      this.running.set(false);
      this.ref.disableClose = false;
    }
    this.ref.close(true);
  }

  /** Confirm is about to go: Cancel, which stays, takes its focus, so it never drops to the page behind. */
  private leaveConfirm(): void {
    if (this.document.activeElement?.classList.contains('tc-confirm__ok') === true) {
      this.document.querySelector<HTMLElement>('.tc-confirm__cancel')?.focus();
    }
  }
}
