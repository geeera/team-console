/** One choice of a `Select`. A disabled option stays listed (the owner sees it exists) but cannot be picked. */
export interface SelectOption {
  readonly value: string;
  readonly label: string;
  /** A second line under the label: "2 runners · offline". */
  readonly hint?: string;
  readonly disabled?: boolean;
  /** The language the label is written in, when it is not the page's («English» in a Russian list), for speech. */
  readonly lang?: string;
  /** What a chip select (`appearance="chip"`) shows for it, when the label is long for a chip («Все» for «Все проекты»). */
  readonly short?: string;
}

/** A run of options under a small-caps heading; groups are split by a rule. */
export interface SelectGroup {
  readonly label?: string;
  readonly options: readonly SelectOption[];
}

/** The groups a flat list or a grouped one renders as: one unnamed group for a flat list. */
export function groupsOf(
  options: readonly SelectOption[],
  groups: readonly SelectGroup[] | null,
): readonly SelectGroup[] {
  return groups !== null && groups.length > 0 ? groups : [{ options }];
}

/** The value of a clearable select's first option (#1439): picking it takes the chosen value back. */
export const CLEAR_VALUE = '';

/** The groups with the placeholder listed first as the option that clears the value, as a native select's empty one. */
export function withClearOption(groups: readonly SelectGroup[], placeholder: string): readonly SelectGroup[] {
  const clear: SelectOption = { value: CLEAR_VALUE, label: placeholder };
  const [first, ...rest] = groups;
  return first === undefined || first.label !== undefined
    ? [{ options: [clear] }, ...groups]
    : [{ ...first, options: [clear, ...first.options] }, ...rest];
}

export function flattenOptions(groups: readonly SelectGroup[]): readonly SelectOption[] {
  return groups.flatMap((group) => group.options);
}

/** The time the type-ahead buffer keeps collecting keys before it starts over. */
export const TYPE_AHEAD_RESET_MS = 500;

export type SelectStep = -1 | 1 | 'first' | 'last';

/**
 * Where a step from `current` lands when the disabled options are skipped: ±1 is one option, `first` / `last` the
 * ends. Like the browser's own select the list does not wrap: a step past an end stays put. `-1` with nothing to land on.
 */
export function stepIndex(options: readonly SelectOption[], current: number, move: SelectStep): number {
  const enabled = options.flatMap((option, index) => (option.disabled === true ? [] : [index]));
  const first = enabled[0] ?? -1;
  const last = enabled[enabled.length - 1] ?? -1;
  switch (move) {
    case 'first':
      return first;
    case 'last':
      return last;
    case 1:
      return enabled.find((index) => index > current) ?? (current < 0 ? first : current);
    case -1: {
      const before = enabled.filter((index) => index < current);
      return before.length > 0 ? (before[before.length - 1] ?? -1) : current < 0 ? last : current;
    }
  }
}

/**
 * The option a typed buffer lands on (APG listbox type-ahead): the first enabled option from `current` on whose label
 * starts with the buffer, wrapping round; one letter pressed again walks through the options starting with it.
 * `-1` when nothing matches.
 */
export function typeAheadIndexOf(options: readonly SelectOption[], current: number, buffer: string): number {
  const typed = buffer.toLocaleLowerCase();
  if (typed === '') {
    return -1;
  }
  const isRepeat = typed.length > 1 && [...typed].every((char) => char === typed[0]);
  const needle = isRepeat ? (typed[0] ?? '') : typed;
  // A repeated letter looks past the current option, so the same key moves on; a growing word stays on it.
  const from = isRepeat || current < 0 ? current + 1 : current;
  for (let step = 0; step < options.length; step += 1) {
    const index = (from + step) % options.length;
    const option = options[index];
    if (
      option !== undefined &&
      option.disabled !== true &&
      option.label.toLocaleLowerCase().startsWith(needle)
    ) {
      return index;
    }
  }
  return -1;
}
