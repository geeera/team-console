import { teamShownStateOf, type ConsoleTeamDto, type TeamState } from '@shared/contracts';

/**
 * Why a project's team is not at work (#1423 C3), as one project's empty question list says it instead of «the teams
 * are at work»: paused by the owner, stopped by a failure streak, or held by the month's budget; on the console
 * tracker (#1545) also no run on (`idle`), its runners offline (`runnerOffline`) or none to serve it (`noRunner`).
 * `null` while it works or its state is not known yet, so the list never claims a hold it has not read.
 */
export type TeamHold = 'paused' | 'failing' | 'budget' | 'idle' | 'runnerOffline' | 'noRunner';

const HOLDS: Readonly<Record<Exclude<TeamState, 'running'>, TeamHold>> = {
  'paused-by-owner': 'paused',
  'paused-by-team': 'failing',
  'paused-by-budget': 'budget',
};

export function teamHoldOf(
  state: TeamState | null | undefined,
  consoleTeam?: ConsoleTeamDto | null,
): TeamHold | null {
  if (state === null || state === undefined) {
    return null;
  }
  if (state !== 'running') {
    return HOLDS[state];
  }
  switch (teamShownStateOf('running', consoleTeam)) {
    case 'idle':
      return 'idle';
    case 'runner-offline':
      return 'runnerOffline';
    case 'no-runner':
      return 'noRunner';
    default:
      return null;
  }
}
