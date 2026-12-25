import {
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  forwardRef,
  HostAttributeToken,
  inject,
  input,
  numberAttribute,
  output,
  signal,
  viewChild,
} from '@angular/core';
import {
  NG_VALIDATORS,
  NG_VALUE_ACCESSOR,
  type ControlValueAccessor,
  type ValidationErrors,
  type Validator,
} from '@angular/forms';
import { TranslocoService } from '@console/shared/i18n';
import { Field } from '../field/field';
import { Icon } from '../icon/icon';
import {
  isClockTime,
  parseTypedTime,
  shiftTime,
  timeProblemOf,
  type TimeBounds,
  type TimeProblemKind,
} from './time-math';

export type { TimeBounds, TimeProblemKind } from './time-math';

export interface TimeFieldProblem {
  readonly kind: TimeProblemKind;
  /** Already translated, for the field's error line. */
  readonly message: string;
}

/**
 * The kit's time field (#1423 S3): a 24-hour `HH:MM` typed into the kit's input box with a clock in front, after
 * `DatePicker`'s pattern — the value is `HH:MM` or `null` through `ControlValueAccessor`; typed text is read on blur
 * and Enter, never per keystroke, and takes «9», «9:5», «0930» or «9.30» as 09:00, 09:05, 09:30. ↑/↓ move by `step`
 * minutes (5 by default), inside `min`/`max` when they are set and around the clock otherwise. There is no popover:
 * the numeric keyboard is the faster picker for a time, and `tools/design-lint` keeps native time inputs out.
 *
 * Inside `tc-field` it takes the field's id, description and error; elsewhere `label`, `inputId`, `describedBy` and
 * `invalid` say the same. Its own problems — text that is not a time, a time outside the bounds — are `problem()`
 * (and `problemChange`), and a validator error for forms.
 *
 * ```html
 * <tc-field [label]="t('schedule.time')" [error]="time.problem()?.message ?? ''" required>
 *   <tc-time-field #time [(ngModel)]="entry.time" />
 * </tc-field>
 * ```
 */
@Component({
  selector: 'tc-time-field',
  imports: [Icon],
  template: `
    <div class="tc-time-field__group">
      <tc-icon class="tc-time-field__icon" name="clock" size="sm" />
      <input
        #textInput
        class="tc-time-field__input tc-field-edge"
        type="text"
        inputmode="numeric"
        autocomplete="off"
        enterkeyhint="done"
        [id]="controlId()"
        [attr.data-testid]="testId"
        [attr.aria-label]="ownLabel()"
        [attr.aria-describedby]="describedByIds()"
        [attr.aria-invalid]="isInvalid() ? 'true' : null"
        [attr.aria-required]="field?.required() ? 'true' : null"
        [placeholder]="placeholder()"
        [value]="text()"
        [disabled]="isDisabled()"
        [readOnly]="readonly()"
        (input)="onInput($event)"
        (blur)="onBlur()"
        (keydown)="onKeydown($event)"
      />
    </div>
  `,
  styleUrl: './time-field.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => TimeField), multi: true },
    { provide: NG_VALIDATORS, useExisting: forwardRef(() => TimeField), multi: true },
  ],
  host: {
    class: 'tc-time-field',
    // The test id moves to the text input, which is what a spec fills and reads.
    '[attr.data-testid]': 'null',
    '[class.tc-time-field--disabled]': 'isDisabled()',
    '[class.tc-time-field--invalid]': 'isInvalid()',
  },
})
export class TimeField implements ControlValueAccessor, Validator {
  /** Bounds, `HH:MM`, both inclusive. */
  readonly min = input<string | null>(null);
  readonly max = input<string | null>(null);
  /** Minutes per ↑/↓ press. */
  readonly step = input(5, { transform: numberAttribute });
  /** The accessible name outside `tc-field`. */
  readonly label = input('');
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly readonly = input(false, { transform: booleanAttribute });
  /** Outside `tc-field`: the input's id, its description and whether the caller found the value wrong. */
  readonly inputId = input<string | null>(null);
  readonly describedBy = input<string | null>(null);
  readonly invalid = input(false, { transform: booleanAttribute });

  readonly problemChange = output<TimeFieldProblem | null>();

  protected readonly field = inject(Field, { optional: true });
  /** The host's static `data-testid`, moved to the text input. */
  protected readonly testId = inject(new HostAttributeToken('data-testid'), { optional: true });
  private readonly transloco = inject(TranslocoService);
  private readonly textInput = viewChild.required<ElementRef<HTMLInputElement>>('textInput');

  /** The committed value. */
  readonly value = signal<string | null>(null);
  /** What the input shows: the value, or what the owner typed. */
  protected readonly text = signal('');
  private readonly problemState = signal<TimeFieldProblem | null>(null);
  readonly problem = this.problemState.asReadonly();
  private readonly formDisabled = signal(false);

  protected readonly isDisabled = computed(() => this.disabled() || this.formDisabled());
  protected readonly controlId = computed(() => this.inputId() ?? this.field?.controlId ?? null);
  protected readonly ownLabel = computed(() =>
    this.field === null && this.label() !== '' ? this.label() : null,
  );
  protected readonly describedByIds = computed(() => this.describedBy() ?? this.field?.describedBy() ?? null);
  protected readonly isInvalid = computed(
    () => this.invalid() || this.problemState() !== null || (this.field?.shownError() ?? '') !== '',
  );
  protected readonly placeholder = computed(() => this.t('ui.timeField.placeholder'));

  private onChange: (value: string | null) => void = () => undefined;
  private isReporting = false;
  private onTouched: () => void = () => undefined;
  private onValidatorChange: () => void = () => undefined;

  writeValue(value: unknown): void {
    const time = isClockTime(value) ? value : null;
    // A parent that writes our own report straight back (`null` for text that is not a time) must not wipe the
    // text; any other write — `reset()`, `setValue(null)` — is the form's word and replaces the text and the problem.
    if (this.isReporting && time === this.value()) {
      return;
    }
    this.value.set(time);
    this.text.set(time ?? '');
    this.setProblem(time === null ? null : this.problemOf(time));
  }

  registerOnChange(fn: (value: string | null) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.formDisabled.set(isDisabled);
  }

  validate(): ValidationErrors | null {
    const problem = this.problemState();
    return problem === null ? null : { timeField: { kind: problem.kind } };
  }

  registerOnValidatorChange(fn: () => void): void {
    this.onValidatorChange = fn;
  }

  /** For callers that focus the field (a story's play, a dialog's autoFocus). */
  focus(): void {
    this.textInput().nativeElement.focus();
  }

  protected onInput(event: Event): void {
    this.text.set((event.target as HTMLInputElement).value);
  }

  protected onBlur(): void {
    this.commitText();
    this.onTouched();
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      // Committed first; the event then goes on to the form around the field.
      this.commitText();
      return;
    }
    if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !this.isDisabled() && !this.readonly()) {
      event.preventDefault();
      // What is typed but not yet committed comes first, so ↑ on «14» over a committed 09:00 gives 14:05; text
      // that does not read as a time steps from the committed value, and an emptied field starts over.
      const typed = this.text().trim();
      const from = typed === '' ? null : (parseTypedTime(typed) ?? this.value());
      this.commit(shiftTime(from, event.key === 'ArrowUp' ? 1 : -1, this.step(), this.bounds()));
    }
  }

  private commit(time: string): void {
    this.text.set(time);
    this.setProblem(this.problemOf(time));
    if (time !== this.value()) {
      this.value.set(time);
      this.report(time);
    }
  }

  private commitText(): void {
    const text = this.text().trim();
    if (text === '') {
      this.setProblem(null);
      if (this.value() !== null) {
        this.value.set(null);
        this.report(null);
      }
      return;
    }
    const time = parseTypedTime(text);
    if (time === null) {
      // The text stays as typed so it can be fixed; the value is gone until it reads as a time.
      this.setProblem({ kind: 'invalid', message: this.t('ui.timeField.invalid', { example: '09:30' }) });
      if (this.value() !== null) {
        this.value.set(null);
        this.report(null);
      }
      return;
    }
    this.commit(time);
  }

  /** Out-of-bounds times are still the value: the caller's own check may explain them better. */
  private problemOf(time: string): TimeFieldProblem | null {
    const bounds = this.bounds();
    const kind = timeProblemOf(time, bounds);
    switch (kind) {
      case null:
        return null;
      case 'min':
        return { kind, message: this.t('ui.timeField.min', { time: bounds.min }) };
      case 'max':
        return { kind, message: this.t('ui.timeField.max', { time: bounds.max }) };
      case 'invalid':
        return { kind, message: this.t('ui.timeField.invalid', { example: '09:30' }) };
    }
  }

  private report(value: string | null): void {
    this.isReporting = true;
    try {
      this.onChange(value);
    } finally {
      this.isReporting = false;
    }
  }

  private setProblem(problem: TimeFieldProblem | null): void {
    const current = this.problemState();
    if (current?.kind === problem?.kind && current?.message === problem?.message) {
      return;
    }
    this.problemState.set(problem);
    this.problemChange.emit(problem);
    this.onValidatorChange();
  }

  private bounds(): TimeBounds {
    const min = this.min();
    const max = this.max();
    return { min: isClockTime(min) ? min : null, max: isClockTime(max) ? max : null };
  }

  private t(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }
}
