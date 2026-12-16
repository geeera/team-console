import type { TeamConfig, TeamConfigChange } from '@shared/contracts';

/**
 * #1419, #1428: money — what a month cost and the budget it is held to — is the account owner's alone (ADR 0013),
 * judged by the caller as `canManageProject`. Any other reader gets none of the keys, so nothing tells a member an
 * amount, not even a zero or a `null` ("no budget" would be a statement about the amount too).
 */
export function ownerMoneyOf<T extends object>(fields: T, isOwner: boolean): Partial<T> {
  return isOwner ? fields : {};
}

/** A document path inside `budget` (`budget`, `budget.monthly_usd`): the paths whose values are owner-only. */
export function isBudgetPath(path: string): boolean {
  return path === 'budget' || path.startsWith('budget.');
}

/** The stored document as `isOwner`'s reader may see it: a member's has no `budget` member at all (#1428). */
export function teamConfigSeenBy(config: TeamConfig, isOwner: boolean): TeamConfig {
  if (isOwner) {
    return config;
  }
  return Object.fromEntries(Object.entries(config).filter(([key]) => key !== 'budget')) as TeamConfig;
}

/**
 * A revision's diff as `isOwner`'s reader may see it (#1428): a member keeps every changed path — the revision list
 * names them already — but a budget change comes without its values, marked `ownerOnly` so it never reads as an
 * added or removed setting.
 */
export function teamConfigDiffSeenBy(
  diff: readonly TeamConfigChange[],
  isOwner: boolean,
): readonly TeamConfigChange[] {
  if (isOwner) {
    return diff;
  }
  return diff.map((change) => (isBudgetPath(change.path) ? { path: change.path, ownerOnly: true } : change));
}
