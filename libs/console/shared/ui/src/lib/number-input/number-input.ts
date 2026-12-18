import {
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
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
  decimalsOf,
  formatNumber,
  numberProblemOf,
  parseTypedNumber,
  stepNumber,
  type NumberBounds,
  type NumberProblemKind,
} from './number-math';

export type { NumberBounds, NumberProblemKind } from './number-math';

export interface NumberInputProblem {
  readonly kind: NumberProblemKind;
  /** Already translated, for the field's error line. */
  readonly message: string;
}

export type NumberInputSize = 'md' | 'sm';

let nextNumberInputId = 0;

/**
 * The kit's number field (#1423 S3): a text input with the numeric keyboard (`inputmode`), an optional unit after the
 * number (`suffix`) and optional −/+ cells (`steppers`). The value is a `number` or `null` through
 * `ControlValueAccessor`; typing reports the number as soon as it reads as one, and the bounds (`min`, `max`, `step`)
 * are judged on blur and Enter, so a value on its way to 12 is never told it is under 10. ↑/↓ move one step, as a
 * native number input does, with or without the cells.
 *
 * Inside `tc-field` it takes the field's id, description and error, and reports its own problem to the field, which
 * shows it on its one error line when the caller passes no error of its own (#1423 S9b); elsewhere `label`, `inputId`,
 * `describedBy` and `invalid` say the same, and the caller words the problem (`problem()`). The test id (a static `data-testid` on the host, or `testId` when it is bound) moves to the
 * text input, which is what a spec fills and reads, and focusing the host focuses the text input, so a caller that
 * focuses a field by a selector («the first invalid field») needs no special case. Its own problems — text that is not a number, a value outside the bounds or off the step —
 * are `problem()` (and `problemChange`), and a validator error for forms. The unit is read as part of the field's
 * description. Unlike `NumberStepper`, whose value is words («4 сессии»), this one is for a number the owner types.
 *
 * ```html
 * <tc-field [label]="t('limit.label')" [error]="limit.problem()?.message ?? ''">
 *   <tc-number-input #limit [min]="0" [max]="100" suffix="%" steppers [(ngModel)]="percent" />
 * </tc-field>
 * ```
 */
@Component({
  selector: 'tc-number-input',
  imports: [Icon],
  templateUrl: './number-input.html',
  styleUrl: './number-input.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => NumberInput), multi: true },
    { provide: NG_VALIDATORS, useExisting: forwardRef(() => NumberInput), multi: true },
  ],
  host: {
    class: 'tc-number-input',
    // The host hands focus to the text input; -1 keeps it out of the Tab order.
    tabindex: '-1',
    '(focus)': 'focus()',
    '[attr.data-testid]': 'null',
    '[class.tc-number-input--steppers]': 'steppers()',
    '[class.tc-number-input--sm]': 'size() === "sm"',
    '[class.tc-number-input--disabled]': 'isDisabled()',
    '[class.tc-number-input--invalid]': 'isInvalid()',
  },
})
export class NumberInput implements ControlValueAccessor, Validator {
  /** Bounds, both inclusive; `step` is the grid ↑/↓ and the cells move on (1 by default, fractions allowed). */
  readonly min = input<number | null, number | string | null | undefined>(null, {
    transform: nullableNumber,
  });
  readonly max = input<number | null, number | string | null | undefined>(null, {
    transform: nullableNumber,
  });
  readonly step = input(1, { transform: numberAttribute });
  /** −/+ cells either side of the number. */
  readonly steppers = input(false, { transform: booleanAttribute });
  /** The unit after the number («%», «мин»), already translated. */
  readonly suffix = input('');
  readonly size = input<NumberInputSize>('md');
  readonly placeholder = input('');
  /** The accessible name outside `tc-field` (the field's label names it inside one). */
  readonly label = input('');
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly readonly = input(false, { transform: booleanAttribute });
  /** Outside `tc-field`: the input's id, its description and whether the caller found the value wrong. */
  readonly inputId = input<string | null>(null);
  readonly describedBy = input<string | null>(null);
  readonly invalid = input(false, { transform: booleanAttribute });
  /** A test id for the text input that changes with the data (`'limit-' + key`); a static one goes on the host. */
  readonly testId = input<string | null>(null);

  readonly problemChange = output<NumberInputProblem | null>();

  protected readonly field = inject(Field, { optional: true });
  private readonly transloco = inject(TranslocoService);
  private readonly textInput = viewChild.required<ElementRef<HTMLInputElement>>('textInput');

  private readonly hostTestId = inject(new HostAttributeToken('data-testid'), { optional: true });
  protected readonly inputTestId = computed(() => this.testId() ?? this.hostTestId);

  protected readonly suffixId = `tc-number-input-${nextNumberInputId++}-suffix`;

  /** The committed value. */
  readonly value = signal<number | null>(null);
  /** What the input shows: the value on the step's decimals, or what the owner typed. */
  private readonly text = signal('');
  /** The text as it stands, typed or written, for a caller that judges text the value cannot carry. */
  readonly typed = this.text.asReadonly();
  /** The number the text reads as under this field's rules; `null` for an empty field or text that is no number. */
  readonly typedNumber = computed(() => this.readText(this.text()));
  private readonly problemState = signal<NumberInputProblem | null>(null);
  readonly problem = this.problemState.asReadonly();
  private readonly formDisabled = signal(false);

  protected readonly bounds = computed<NumberBounds>(() => ({
    min: this.min(),
    max: this.max(),
    step: this.step() > 0 ? this.step() : 1,
  }));
  protected readonly isDisabled = computed(() => this.disabled() || this.formDisabled());
  protected readonly isInert = computed(() => this.isDisabled() || this.readonly());
  protected readonly atMin = computed(() => {
    const min = this.min();
    const value = this.value();
    return min !== null && value !== null && value <= min;
  });
  protected readonly atMax = computed(() => {
    const max = this.max();
    const value = this.value();
    return max !== null && value !== null && value >= max;
  });
  protected readonly controlId = computed(() => this.inputId() ?? this.field?.controlId ?? null);
  protected readonly ownLabel = computed(() =>
    this.field === null && this.label() !== '' ? this.label() : null,
  );
  protected readonly describedByIds = computed(() => {
    const ids = [
      this.describedBy() ?? this.field?.describedBy() ?? null,
      this.suffix() ? this.suffixId : null,
    ];
    const present = ids.filter((id): id is string => id !== null);
    return present.length === 0 ? null : present.join(' ');
  });
  protected readonly isInvalid = computed(
    () => this.invalid() || this.problemState() !== null || (this.field?.shownError() ?? '') !== '',
  );
  /** The touch keyboard: digits only for whole numbers, with a point for fractional steps. */
  protected readonly inputMode = computed(() => (decimalsOf(this.step()) > 0 ? 'decimal' : 'numeric'));
  protected readonly decreaseLabel = computed(() => this.t('ui.numberInput.decrease'));
  protected readonly increaseLabel = computed(() => this.t('ui.numberInput.increase'));

  private onChange: (value: number | null) => void = () => undefined;
  private isReporting = false;
  private onTouched: () => void = () => undefined;
  private onValidatorChange: () => void = () => undefined;

  constructor() {
    // A field that outlives this control (an `@if` inside it) must not keep its words.
    inject(DestroyRef).onDestroy(() => this.field?.reportControlError(''));
  }

  writeValue(value: unknown): void {
    const next = typeof value === 'number' && Number.isFinite(value) ? value : null;
    // A parent that writes our own report straight back (`null` for «1,» mid-typing) must not wipe the text; any
    // other write — `reset()`, `setValue(null)` — is the form's word and replaces the text and the problem.
    if (this.isReporting && next === this.value()) {
      return;
    }
    this.value.set(next);
    this.text.set(next === null ? '' : this.textOf(next));
    this.setProblem(next === null ? null : this.problemOf(next));
  }

  registerOnChange(fn: (value: number | null) => void): void {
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
    return problem === null ? null : { numberInput: { kind: problem.kind } };
  }

  registerOnValidatorChange(fn: () => void): void {
    this.onValidatorChange = fn;
  }

  /** For callers that focus the field (a story's play, a "Raise budget" link). */
  focus(): void {
    this.textInput().nativeElement.focus();
  }

  protected onInput(event: Event): void {
    const text = (event.target as HTMLInputElement).value;
    this.text.set(text);
    // The number goes out as soon as it reads as one; the bounds wait for the blur.
    const parsed = this.readText(text);
    if (parsed !== null || text.trim() === '') {
      this.setProblem(null);
    }
    if (parsed !== this.value()) {
      this.value.set(parsed);
      this.report(parsed);
    }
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
    if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !this.isInert()) {
      event.preventDefault();
      this.stepBy(event.key === 'ArrowUp' ? 1 : -1);
    }
  }

  protected stepBy(delta: 1 | -1): void {
    if (this.isInert()) {
      return;
    }
    this.commit(stepNumber(this.value(), delta, this.bounds()));
  }

  private commit(next: number): void {
    this.text.set(this.textOf(next));
    this.setProblem(this.problemOf(next));
    if (next !== this.value()) {
      this.value.set(next);
      this.report(next);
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
    const parsed = this.readText(text);
    if (parsed === null) {
      // The text stays as typed so it can be fixed; the value is gone until it reads as a number.
      const example = formatNumber(this.min() ?? 0, this.bounds().step);
      this.setProblem({ kind: 'invalid', message: this.t('ui.numberInput.invalid', { example }) });
      if (this.value() !== null) {
        this.value.set(null);
        this.report(null);
      }
      return;
    }
    this.commit(parsed);
  }

  private readText(text: string): number | null {
    return text.trim() === ''
      ? null
      : parseTypedNumber(text, { wholeNumbers: decimalsOf(this.bounds().step) === 0 });
  }

  /**
   * The value as the field shows it: on the step's decimals, except a value off the grid, which shows as it is —
   * rounded to the grid, «12.5» would read «13» while the value and its step problem are still 12.5.
   */
  private textOf(value: number): string {
    const bounds = this.bounds();
    return numberProblemOf(value, bounds) === 'step' ? String(value) : formatNumber(value, bounds.step);
  }

  /** Out-of-bounds values are still the value: the caller's own check may explain them better. */
  private problemOf(value: number): NumberInputProblem | null {
    const bounds = this.bounds();
    const kind = numberProblemOf(value, bounds);
    switch (kind) {
      case null:
        return null;
      case 'min':
        return {
          kind,
          message: this.t('ui.numberInput.min', { min: formatNumber(bounds.min ?? 0, bounds.step) }),
        };
      case 'max':
        return {
          kind,
          message: this.t('ui.numberInput.max', { max: formatNumber(bounds.max ?? 0, bounds.step) }),
        };
      case 'step':
        return {
          kind,
          message: this.t('ui.numberInput.step', {
            step: formatNumber(bounds.step, bounds.step),
            example: formatNumber(stepNumber(value, 1, bounds), bounds.step),
          }),
        };
      case 'invalid':
        return { kind, message: this.t('ui.numberInput.invalid', { example: formatNumber(0, bounds.step) }) };
    }
  }

  private report(value: number | null): void {
    this.isReporting = true;
    try {
      this.onChange(value);
    } finally {
      this.isReporting = false;
    }
  }

  private setProblem(problem: NumberInputProblem | null): void {
    const current = this.problemState();
    if (current?.kind === problem?.kind && current?.message === problem?.message) {
      return;
    }
    this.problemState.set(problem);
    this.field?.reportControlError(problem?.message ?? '');
    this.problemChange.emit(problem);
    this.onValidatorChange();
  }

  private t(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }
}

/**
 * A draft that keeps a number field as text (a form whose rules judge the text) handing it to `NumberInput`: the
 * number the field would read, `null` for empty or text that is no number. The field reports `null` for both too,
 * so the two stay in step and the field never rewrites what the owner is typing.
 */
export function numberInputValueOf(text: string): number | null {
  return text.trim() === '' ? null : parseTypedNumber(text);
}

/** `[min]="0"`, `min="0"` and an unset bound all read as intended. */
function nullableNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
