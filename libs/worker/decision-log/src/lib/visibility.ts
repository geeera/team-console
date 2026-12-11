import type { OwnerCategory } from '@shared/contracts';

/** What an invited member sees of the owner's decisions (#1327 Q2 a): scope and design; every other kind is the owner's. */
export const MEMBER_VISIBLE_KINDS: readonly OwnerCategory[] = Object.freeze(['scope', 'design']);

/** Whether a member sees an entry of `kind`; an entry with no kind is the owner's only (fail closed). */
export function isMemberVisibleKind(kind: OwnerCategory | null): boolean {
  return kind !== null && MEMBER_VISIBLE_KINDS.includes(kind);
}

/**
 * Whose decisions a caller reads, per account (#1327 S1 security follow-up: visibility is never account-free). An
 * account in neither list is out of reach entirely; an account in both counts as owned.
 */
export interface DecisionViewerScope {
  /** Accounts the caller owns (the dev/stage service identity: the owner's account): every row. */
  readonly ownedAccountIds: readonly string[];
  /** Accounts the caller is a member of without owning: member-visible kinds only, never a row with no kind. */
  readonly memberAccountIds: readonly string[];
}

/** Whether the caller sees `entry`: its account must be in the scope, and a member's row must be scope or design. */
export function canSeeDecision(
  scope: DecisionViewerScope,
  entry: { readonly accountId: string; readonly kind: OwnerCategory | null },
): boolean {
  if (scope.ownedAccountIds.includes(entry.accountId)) {
    return true;
  }
  return scope.memberAccountIds.includes(entry.accountId) && isMemberVisibleKind(entry.kind);
}

/** A SQL term and the values it binds, numbered from the `firstParam` it was built with. */
export interface SqlTerm {
  readonly sql: string;
  readonly binds: readonly string[];
}

/**
 * The visibility term of a read, for the WHERE before LIMIT (never a filter after it, which would leak hidden rows
 * through paging or counts): a row of an owned account, or a member-visible kind of a member account. Any other row,
 * another account's above all, matches nothing. Each account list is one JSON parameter, so the term binds exactly
 * two values whatever the caller's memberships. `alias` is the `decision_log` table's alias in the query.
 */
export function visibilitySqlOf(scope: DecisionViewerScope, firstParam: number, alias = 'd'): SqlTerm {
  const owned = [...new Set(scope.ownedAccountIds)];
  const member = [...new Set(scope.memberAccountIds)].filter((id) => !owned.includes(id));
  const kinds = MEMBER_VISIBLE_KINDS.map((kind) => `'${kind}'`).join(', ');
  const ownedParam = `?${String(firstParam)}`;
  const memberParam = `?${String(firstParam + 1)}`;
  return {
    sql:
      `(${alias}.account_id IN (SELECT value FROM json_each(${ownedParam}))` +
      ` OR (${alias}.account_id IN (SELECT value FROM json_each(${memberParam})) AND ${alias}.kind IN (${kinds})))`,
    binds: [JSON.stringify(owned), JSON.stringify(member)],
  };
}
