import type { OwnerCategory } from '@shared/contracts';

/** What an invited member sees of the owner's decisions (#1327 Q2 a): scope and design; every other kind is the owner's. */
export const MEMBER_VISIBLE_KINDS: readonly OwnerCategory[] = Object.freeze(['scope', 'design']);

export type DecisionViewer = 'owner' | 'member';

/** Whether `viewer` sees an entry of `kind`; an entry with no kind is the owner's only (fail closed). */
export function canSeeDecision(viewer: DecisionViewer, kind: OwnerCategory | null): boolean {
  return viewer === 'owner' || (kind !== null && MEMBER_VISIBLE_KINDS.includes(kind));
}

/** A SQL term and the values it binds, numbered from `firstParam`. */
export interface SqlTerm {
  readonly sql: string;
  readonly binds: readonly string[];
}

/**
 * The visibility term of the list query, for the WHERE before LIMIT (never a filter after it, which would leak hidden
 * rows through paging): every row of an account the caller owns, else only the member-visible kinds. `alias` is the
 * `decision_log` table's alias in the query.
 */
export function visibilitySqlOf(
  ownedAccountIds: readonly string[],
  firstParam: number,
  alias = 'd',
): SqlTerm {
  const kinds = MEMBER_VISIBLE_KINDS.map((kind) => `'${kind}'`).join(', ');
  const memberTerm = `${alias}.kind IN (${kinds})`;
  if (ownedAccountIds.length === 0) {
    return { sql: `(${memberTerm})`, binds: [] };
  }
  const params = ownedAccountIds.map((_, index) => `?${firstParam + index}`).join(', ');
  return { sql: `(${alias}.account_id IN (${params}) OR ${memberTerm})`, binds: ownedAccountIds };
}
