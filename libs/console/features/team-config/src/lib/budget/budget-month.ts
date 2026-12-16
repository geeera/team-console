import type { TeamBudgetMonthDto } from '@shared/contracts';

/**
 * A month that has a budget: its dollars for the account owner, no key for a member, who is not sent the amount
 * (#1428, ADR 0013) — absent means hidden there, never "no budget".
 */
export type MonthWithBudget = Omit<TeamBudgetMonthDto, 'budgetUsd'> & { readonly budgetUsd?: number };

/** `null` for the owner's month without a budget (`budgetUsd: null`); a member's month keeps its hidden budget. */
export function monthWithBudgetOf(month: TeamBudgetMonthDto): MonthWithBudget | null {
  const { budgetUsd, ...rest } = month;
  if (budgetUsd === null) {
    return null;
  }
  return budgetUsd === undefined ? rest : { ...rest, budgetUsd };
}
