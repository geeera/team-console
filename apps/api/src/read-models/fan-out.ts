/**
 * The cross-project fan-out "Needs you" and the overview share (ADR 0001 decision 22, #1433): both read every active
 * project in registry order under a GitHub subrequest budget, not a project count, and a project the budget cannot
 * finish is read by a later request, which finds the others in the read cache.
 *
 * The Workers free plan allows 50 subrequests per request; each budget is what its route leaves after its own D1
 * queries and the Access key set.
 */
export const OVERVIEW_GITHUB_BUDGET = 44;
/** Smaller than the overview's: "Needs you" also reads the budget, concurrency, drift and run waits from D1. */
export const NEEDS_YOU_GITHUB_BUDGET = 36;
/** Projects read at once, so the budget finishes the first ones rather than starting all of them. */
export const FAN_OUT_CONCURRENCY = 2;

export async function mapInOrder<T, R>(
  items: readonly T[],
  concurrency: number,
  map: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next;
      next += 1;
      const item = items[index] as T;
      results[index] = await map(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}
