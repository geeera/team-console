import {
  teamShownStateOf,
  type ConsoleTeamDto,
  type TeamShownState,
  type TeamState,
} from '@shared/contracts';

/**
 * Why a project's team is not at work (#1423 C3), as one project's empty question list says it instead of «the teams
 * are at work»: paused by the owner, stopped by a failure streak, or held by the month's budget; on the console
 * tracker (#1545) also no run on (`idle`), its runners paused (`runnerPaused`), held by the limits policy
 * (`runnerLimited`), offline (`runnerOffline`) or none to serve it (`noRunner`).
 * `null` while it works or its state is not known yet, so the list never claims a hold it has not read.
 */
export type TeamHold =
  'paused' | 'failing' | 'budget' | 'idle' | 'runnerPaused' | 'runnerLimited' | 'runnerOffline' | 'noRunner';

const HOLDS: Readonly<Record<Exclude<TeamState, 'running'>, TeamHold>> = {
  'paused-by-owner': 'paused',
  'paused-by-team': 'failing',
  'paused-by-budget': 'budget',
};

/** Every shown state of an unpaused team: a new one fails the build until it is decided here. */
const SHOWN_HOLDS: Readonly<Record<TeamShownState, TeamHold | null>> = {
  running: null,
  unknown: null,
  paused: 'paused',
  failing: 'failing',
  idle: 'idle',
  'runner-paused': 'runnerPaused',
  'runner-limited': 'runnerLimited',
  'runner-offline': 'runnerOffline',
  'no-runner': 'noRunner',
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
  return SHOWN_HOLDS[teamShownStateOf('running', consoleTeam)];
}
