/** Median; `null` for no values. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const high = sorted[mid] ?? 0;
  return sorted.length % 2 === 0 ? ((sorted[mid - 1] ?? high) + high) / 2 : high;
}

/** Nearest-rank quantile (p85 = `0.85`): a value that occurred, never an interpolation; `null` for no values. */
export function quantile(values: readonly number[], q: number): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil(q * sorted.length));
  return sorted[rank - 1] ?? null;
}

export const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

/** Money and durations rounded for the wire: cents of a dollar, tenths of an hour or minute. */
export const round = (value: number, digits: number): number => {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
};

export const roundOrNull = (value: number | null, digits: number): number | null =>
  value === null ? null : round(value, digits);
