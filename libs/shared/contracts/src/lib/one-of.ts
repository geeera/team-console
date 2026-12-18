// Apart from `guards.ts` (#1524): the console's first screen checks a stored item kind with it, and a bundler chunk
// holds whole modules, so the DTO guards only lazy screens use would ride along into the initial bundle.

/** A member of a closed list of words. */
export function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}
