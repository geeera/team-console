/**
 * Which item a pull request's head branch names, as the plugin's flow names it (`ptlib/review.py` `_BRANCH_REF`): a
 * type segment of letters, then the item's key or bare number, then a separator or the end — `feature/tc-412-export`,
 * `fix/412-login`, `Fix/#412`, `chore/TC-412`. The plugin's `task` skill creates `<branch_prefix>/<key-lowercase>-<slug>`;
 * the bare number is the GitHub-Issues era's form, which rework continues on. A key names the item only with this
 * project's prefix, so `ST-412` never stands for item 412 of another project.
 */
const BRANCH_ITEM_REF = /^[a-z]+\/(?:([a-z]{2,5})-|#)?([1-9][0-9]{0,8})(?:[-_/.]|$)/i;

/** The plugin's self-update branches (`slot-pm`, `pr merge --ci-only`): automation's, never an item's work. */
const AUTOMATION_BRANCH_PREFIX = 'chore/product-team-';

export const isAutomationBranch = (headRef: string): boolean =>
  headRef.toLowerCase().startsWith(AUTOMATION_BRANCH_PREFIX);

/** Whether `headRef` names item `number` of the project keyed `keyPrefix` (`TC`), and is not automation's. */
export function branchNamesItem(headRef: string, keyPrefix: string, number: number): boolean {
  if (isAutomationBranch(headRef)) {
    return false;
  }
  const match = BRANCH_ITEM_REF.exec(headRef);
  if (match === null) {
    return false;
  }
  const [, prefix, digits] = match;
  return (prefix === undefined || prefix.toUpperCase() === keyPrefix) && digits === String(number);
}

/**
 * Why a job's new pull request link is refused (422 `pr-link-invalid`, `reason`): `branch-item` its head branch does
 * not name the item, `automation-branch` it is a self-update branch, `fork` its head is not in the project's own
 * repository, `not-open` it is merged or closed.
 */
export const PR_LINK_INVALID_REASONS = ['branch-item', 'automation-branch', 'fork', 'not-open'] as const;
export type PrLinkInvalidReason = (typeof PR_LINK_INVALID_REASONS)[number];
