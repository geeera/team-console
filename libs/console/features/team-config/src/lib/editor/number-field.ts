import {
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Field, NumberInput } from '@console/shared/ui';

/**
 * A bounded whole number of the team setup (#688) in the kit's `NumberInput` (#1423 S7): the typed text stays as
 * typed, a valid value goes to the draft at once, an invalid one stays on screen with the range as its error and never
 * reaches the draft. `allowEmpty` makes an empty field a value of its own (`null`: the budget's "no limit"); text
 * that is not a number is never empty, so it is never "no limit". ↑/↓ step inside the range. `suffix` is the unit
 * after the number, read as part of the field's description. Read-only shows the value as text; `compact` is a
 * matrix cell (#1423 S4a): the label names the input for assistive tech only.
 */
@Component({
  selector: 'tc-team-number',
  imports: [Field, FormsModule, NumberInput],
  template: `
    @if (readOnly() && compact()) {
      <span class="number__value" [attr.data-testid]="'value-' + path()">{{ shown() }}</span>
    } @else if (readOnly()) {
      <div class="number__read">
        <span class="number__label">{{ label() }}</span>
        <span class="number__value" [attr.data-testid]="'value-' + path()">{{ shown() }}</span>
      </div>
    } @else {
      <tc-field
        [label]="label()"
        [labelHidden]="compact()"
        [optionalHint]="!compact()"
        [hint]="hint()"
        [note]="note()"
        [error]="errorText()"
      >
        <tc-number-input
          class="number__input"
          [attr.data-control]="path()"
          [testId]="'input-' + path()"
          [min]="min()"
          [max]="max()"
          [suffix]="suffix()"
          [placeholder]="placeholder() ?? ''"
          [ngModel]="value()"
          (ngModelChange)="onNumber($event)"
          (input)="onTyped()"
        />
      </tc-field>
    }
  `,
  styles: `
    .number__read {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: var(--space-2);
    }

    .number__label {
      color: var(--text-2);
    }

    .number__value {
      font-weight: var(--fw-semibold);
    }

    .number__input {
      max-width: var(--field-w-short);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'number' },
})
export class NumberField {
  /** The document path, for the 422 focus and the test hooks. */
  readonly path = input.required<string>();
  readonly label = input.required<string>();
  readonly hint = input('');
  readonly note = input('');
  readonly placeholder = input<string | null>(null);
  /** The unit after the number («дн.», «USD»), already translated. */
  readonly suffix = input('');
  readonly value = input.required<number | null>();
  readonly min = input.required<number>();
  readonly max = input.required<number>();
  readonly allowEmpty = input(false);
  readonly readOnly = input(false);
  /** A cell of a matrix: the label is for assistive tech only (the row and column say it on screen). */
  readonly compact = input(false, { transform: booleanAttribute });
  /** The worded error from the page (a 422 on this path); the range error is this field's own. */
  readonly error = input<string | null>(null);
  /** The empty value in words for read-only ("no limit"). */
  readonly emptyText = input('');
  /** Bumped by the page when it drops every edit (Discard): typed text goes even if the value did not change. */
  readonly epoch = input(0);
  /** The range error, already worded with `min` and `max`. */
  readonly rangeText = input.required<string>();

  /** A valid value: a whole number inside the bound, or `null` when empty is allowed. */
  readonly valueChange = output<number | null>();
  /** The typed text is invalid (`true`) or valid again (`false`), for the page to block the review. */
  readonly typedInvalid = output<boolean>();

  private readonly numberInput = viewChild(NumberInput);
  protected readonly isRangeError = signal(false);
  protected readonly errorText = computed(() =>
    this.isRangeError() ? this.rangeText() : (this.error() ?? ''),
  );
  protected readonly shown = computed(() => {
    const value = this.value();
    return value === null ? this.emptyText() : String(value);
  });

  constructor() {
    // A value set from outside (Discard bumps the epoch; a preset, a merge) replaces whatever was typed. Only the
    // value, the epoch and the field are tracked: the kit's own state (its problem on blur) must never write the
    // saved value back over invalid text, and the draft echoing the value this field just sent keeps the text.
    let lastEpoch: number | null = null;
    effect(() => {
      const value = this.value();
      const epoch = this.epoch();
      const field = this.numberInput();
      untracked(() => {
        const isEcho = epoch === lastEpoch && field !== undefined && field.value() === value;
        lastEpoch = epoch;
        if (field === undefined || isEcho) {
          return;
        }
        field.writeValue(value);
        if (this.isRangeError()) {
          this.isRangeError.set(false);
          this.typedInvalid.emit(false);
        }
      });
    });
  }

  /** What the field reports, per keystroke and per ↑/↓: `null` is either an empty field or text that is no number. */
  protected onNumber(read: number | null): void {
    if (this.judge(read)) {
      this.valueChange.emit(read);
    }
  }

  /**
   * Every keystroke, after the report: text that is no number while the value is already `null` (an empty budget,
   * then «abc») reports nothing, so it is judged from the text here.
   */
  protected onTyped(): void {
    const field = this.numberInput();
    if (field !== undefined) {
      this.judge(field.typedNumber());
    }
  }

  /**
   * Marks the range error and tells the page when it appears or clears; `true` when `read` may go to the draft
   * (`null`: an empty field).
   */
  private judge(read: number | null): boolean {
    const isEmpty = read === null && (this.numberInput()?.typed() ?? '').trim() === '';
    const isValid = isEmpty
      ? this.allowEmpty()
      : read !== null && Number.isInteger(read) && read >= this.min() && read <= this.max();
    if (this.isRangeError() === isValid) {
      this.isRangeError.set(!isValid);
      this.typedInvalid.emit(!isValid);
    }
    return isValid;
  }
}
