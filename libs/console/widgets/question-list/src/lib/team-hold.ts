import type { TeamState } from '@shared/contracts';

/**
 * Why a project's team is not at work (#1423 C3), as one project's empty question list says it instead of «the teams
 * are at work»: paused by the owner, stopped by a failure streak, or held by the month's budget. `null` while it runs
 * or its state is not known yet, so the list never claims a hold it has not read.
 */
export type TeamHold = 'paused' | 'failing' | 'budget';

const HOLDS: Readonly<Record<TeamState, TeamHold | null>> = {
  running: null,
  'paused-by-owner': 'paused',
  'paused-by-team': 'failing',
  'paused-by-budget': 'budget',
};

export function teamHoldOf(state: TeamState | null | undefined): TeamHold | null {
  return state === null || state === undefined ? null : HOLDS[state];
}
