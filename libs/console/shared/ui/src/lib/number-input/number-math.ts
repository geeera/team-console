/** The bounds a `NumberInput` keeps its value inside; `step` is the grid the steppers and arrow keys move on. */
export interface NumberBounds {
  readonly min: number | null;
  readonly max: number | null;
  readonly step: number;
}

export type NumberProblemKind = 'invalid' | 'min' | 'max' | 'step';

const TYPED_NUMBER = /^-?(?:\d+\.?\d*|\.\d+)$/;

export interface TypedNumberOptions {
  /**
   * A field of whole numbers: a comma is refused rather than read. «1,000» is a thousand to one reader and one to
   * another, and a field with no decimals cannot tell which was meant; spaces still group digits («1 000»).
   */
  readonly wholeNumbers?: boolean;
}

/**
 * Reads what the owner typed as a number: spaces are ignored, a decimal comma (outside `wholeNumbers`) and a
 * typographic minus («−», «–») are read as their ASCII twins. `null` when the text is not one number.
 */
export function parseTypedNumber(text: string, options: TypedNumberOptions = {}): number | null {
  if (options.wholeNumbers === true && text.includes(',')) {
    return null;
  }
  const cleaned = text.replace(/\s+/g, '').replace(/[−–]/g, '-').replace(',', '.');
  if (!TYPED_NUMBER.test(cleaned)) {
    return null;
  }
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

/** The decimals a step implies (0.25 → 2), so values print on the step's grid, never as 0.30000000000000004. */
export function decimalsOf(step: number): number {
  if (!Number.isFinite(step) || Number.isInteger(step)) {
    return 0;
  }
  const text = step.toString();
  const exponent = /e-(\d+)$/.exec(text);
  if (exponent?.[1]) {
    return Number(exponent[1]);
  }
  return text.split('.')[1]?.length ?? 0;
}

/** A value as the field shows it: on the step's decimals, `-0` as `0`. */
export function formatNumber(value: number, step: number): string {
  const fixed = Number(value.toFixed(decimalsOf(step)));
  return (Object.is(fixed, -0) ? 0 : fixed).toString();
}

export function clampNumber(value: number, bounds: NumberBounds): number {
  let next = value;
  if (bounds.min !== null) {
    next = Math.max(next, bounds.min);
  }
  if (bounds.max !== null) {
    next = Math.min(next, bounds.max);
  }
  return next;
}

/** The step grid starts at `min` when there is one (native inputs do the same), else at 0. */
function stepBase(bounds: NumberBounds): number {
  return bounds.min ?? 0;
}

/** The nearest value on the step grid, inside the bounds. */
export function snapToStep(value: number, bounds: NumberBounds): number {
  const step = bounds.step > 0 ? bounds.step : 1;
  const base = stepBase(bounds);
  const snapped = base + Math.round((value - base) / step) * step;
  return clampNumber(Number(snapped.toFixed(decimalsOf(step))), bounds);
}

/**
 * The value one step up or down from `value`: an empty field starts at `min` (or 0) going up and at `max` (or 0)
 * going down, an off-grid value lands on the grid first.
 */
export function stepNumber(value: number | null, delta: 1 | -1, bounds: NumberBounds): number {
  const step = bounds.step > 0 ? bounds.step : 1;
  if (value === null) {
    return snapToStep(delta > 0 ? (bounds.min ?? 0) : (bounds.max ?? 0), bounds);
  }
  const base = stepBase(bounds);
  // Fractional steps leave float noise: a value a hair off the grid still counts as on it.
  const index = Math.round(((value - base) / step) * 1e6) / 1e6;
  const nextIndex = delta > 0 ? Math.floor(index) + 1 : Math.ceil(index) - 1;
  return clampNumber(Number((base + nextIndex * step).toFixed(decimalsOf(step))), bounds);
}

/** Why a number is not acceptable to the field itself, or `null`. */
export function numberProblemOf(value: number, bounds: NumberBounds): NumberProblemKind | null {
  if (bounds.min !== null && value < bounds.min) {
    return 'min';
  }
  if (bounds.max !== null && value > bounds.max) {
    return 'max';
  }
  const step = bounds.step;
  if (step > 0) {
    const offset = (value - stepBase(bounds)) / step;
    if (Math.abs(offset - Math.round(offset)) > 1e-6) {
      return 'step';
    }
  }
  return null;
}
