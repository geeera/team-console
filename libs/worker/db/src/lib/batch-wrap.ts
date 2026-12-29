/**
 * Statements a caller puts around a repository's own batch, so another write lands in the same transaction as it
 * (#1553 slice 3: the owner's chat message before a team command, its receipt after). The repository still decides
 * its own statements and reads its own results; a statement of `after` that fails rolls the whole batch back.
 */
export interface BatchWrap {
  readonly before: readonly D1PreparedStatement[];
  readonly after: readonly D1PreparedStatement[];
}

export const NO_WRAP: BatchWrap = { before: [], after: [] };

/** Runs `own` inside `wrap` and answers the results of `own` alone, in its order. */
export async function batchWrapped(
  db: D1Database,
  own: readonly D1PreparedStatement[],
  wrap: BatchWrap = NO_WRAP,
): Promise<D1Result[]> {
  const results = await db.batch([...wrap.before, ...own, ...wrap.after]);
  return results.slice(wrap.before.length, wrap.before.length + own.length);
}
