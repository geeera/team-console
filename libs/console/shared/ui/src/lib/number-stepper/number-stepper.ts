import { booleanAttribute, ChangeDetectionStrategy, Component, computed, input, model } from '@angular/core';
import { Icon } from '../icon/icon';

/**
 * A whole number between `min` and `max`, changed one step at a time (#1326): a spin button between two icon
 * buttons, one control high. The value reads as the caller's words (`valueText`, e.g. «4 сессии» or «ждать сброса»),
 * so the kit knows no unit; `emphasis` draws them in warning text. Arrow keys, Page Up/Down, Home and End move the
 * value from the keyboard, as the ARIA spin button pattern has it.
 *
 * ```html
 * <tc-number-stepper [(value)]="sessions" [min]="0" [max]="10" [label]="…" [valueText]="…" decreaseLabel="…" increaseLabel="…" />
 * ```
 */
@Component({
  selector: 'tc-number-stepper',
  imports: [Icon],
  template: `
    <button
      class="tc-stepper__btn tc-step-btn"
      type="button"
      tabindex="-1"
      data-testid="stepper-decrease"
      [attr.aria-label]="decreaseLabel()"
      [disabled]="value() <= min()"
      (click)="step(-1)"
    >
      <tc-icon name="minus" size="sm" />
    </button>
    <span
      class="tc-stepper__value"
      role="spinbutton"
      tabindex="0"
      data-testid="stepper-value"
      [class.tc-stepper__value--emphasis]="emphasis()"
      [attr.aria-label]="label()"
      [attr.aria-valuenow]="value()"
      [attr.aria-valuemin]="min()"
      [attr.aria-valuemax]="max()"
      [attr.aria-valuetext]="valueText()"
      [attr.aria-invalid]="invalid() ? 'true' : null"
      [attr.aria-describedby]="describedBy()"
      (keydown)="onKey($event)"
      >{{ valueText() }}</span
    >
    <button
      class="tc-stepper__btn tc-step-btn"
      type="button"
      tabindex="-1"
      data-testid="stepper-increase"
      [attr.aria-label]="increaseLabel()"
      [disabled]="value() >= max()"
      (click)="step(1)"
    >
      <tc-icon name="plus" size="sm" />
    </button>
  `,
  styleUrl: './number-stepper.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-stepper',
    role: 'group',
    '[attr.aria-label]': 'label()',
    '[attr.data-invalid]': 'invalid() ? "true" : null',
  },
})
export class NumberStepper {
  readonly value = model.required<number>();
  readonly min = input(0);
  readonly max = input(10);
  /** The control's name, e.g. «Сессий при занятости меньше 50 %». */
  readonly label = input.required<string>();
  /** The value in words, already translated. */
  readonly valueText = input.required<string>();
  readonly decreaseLabel = input.required<string>();
  readonly increaseLabel = input.required<string>();
  readonly emphasis = input(false, { transform: booleanAttribute });
  readonly invalid = input(false, { transform: booleanAttribute });
  /** Id of the message that explains an invalid value. */
  readonly describedBy = input<string | null>(null);

  protected readonly bounds = computed(() => ({ min: this.min(), max: this.max() }));

  protected step(delta: number): void {
    this.value.set(clampStep(this.value() + delta, this.bounds()));
  }

  protected onKey(event: KeyboardEvent): void {
    const { min, max } = this.bounds();
    const next = nextOnKey(event.key, this.value(), min, max);
    if (next === null) {
      return;
    }
    event.preventDefault();
    this.value.set(next);
  }
}

/** A whole number kept inside `min…max`. */
export function clampStep(value: number, bounds: { readonly min: number; readonly max: number }): number {
  return Math.min(Math.max(Math.round(value), bounds.min), bounds.max);
}

const PAGE_STEP = 5;

/** The value a spin-button key leads to, or `null` for a key the stepper leaves alone. */
export function nextOnKey(key: string, value: number, min: number, max: number): number | null {
  const bounds = { min, max };
  switch (key) {
    case 'ArrowUp':
    case 'ArrowRight':
      return clampStep(value + 1, bounds);
    case 'ArrowDown':
    case 'ArrowLeft':
      return clampStep(value - 1, bounds);
    case 'PageUp':
      return clampStep(value + PAGE_STEP, bounds);
    case 'PageDown':
      return clampStep(value - PAGE_STEP, bounds);
    case 'Home':
      return min;
    case 'End':
      return max;
    default:
      return null;
  }
}
