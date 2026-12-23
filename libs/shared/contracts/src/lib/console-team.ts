import { isRunnerAvailability, type RunnerAvailability } from './job';

/**
 * What a console-tracker team is doing (#1545), as its board shows it: `working` while a console run holds the run lock
 * (`team_state.orchestrate_run_id`, ADR 0010), `idle` while none does. A pause, the failure streak and the budget stop
 * stay in the team's state (`TeamState`, `TeamRunState`); this says what an unpaused team is actually doing.
 */
export const CONSOLE_TEAM_ACTIVITIES = ['working', 'idle'] as const;
export type ConsoleTeamActivity = (typeof CONSOLE_TEAM_ACTIVITIES)[number];

export const isConsoleTeamActivity = (value: unknown): value is ConsoleTeamActivity =>
  (CONSOLE_TEAM_ACTIVITIES as readonly unknown[]).includes(value);

/**
 * A console-tracker team's activity and whether a runner could take its work now (`runnerAvailability`, the same enum
 * the jobs list carries), read from D1 alone. Carried as `consoleTeam` by the overview row and the team status of a
 * console-tracker project, absent on a GitHub-tracker one and from a Worker before #1545, so every screen of such a
 * project says one state: never «at work» while idle, offline or without a runner.
 */
export interface ConsoleTeamDto {
  readonly activity: ConsoleTeamActivity;
  readonly runnerAvailability: RunnerAvailability;
}

export function isConsoleTeamDto(value: unknown): value is ConsoleTeamDto {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    isConsoleTeamActivity((value as Record<string, unknown>)['activity']) &&
    isRunnerAvailability((value as Record<string, unknown>)['runnerAvailability'])
  );
}

/** An absent `consoleTeam` (a GitHub-tracker project, or a Worker before #1545) is valid; a malformed one is not. */
export function isOptionalConsoleTeamDto(value: unknown): value is ConsoleTeamDto | undefined {
  return value === undefined || isConsoleTeamDto(value);
}

/**
 * How the console words a team (#1545): the team's run state, refined for a console-tracker team that is not paused by
 * every value of `runnerAvailability`, as the board's availability line words it — `runner-paused` while every online
 * runner is paused, `runner-limited` while the account's limits hold them all at zero, `runner-offline` when its runners
 * exist but none is online, `no-runner` when none may serve it, `paused` when the runners see the team paused (a pause
 * the state has not caught up with yet), and with a runner ready, `running` or `idle` by whether a console run is on.
 * A GitHub-tracker team, or a paused, failing or unknown one, keeps its own state.
 */
export type TeamShownState =
  | 'running'
  | 'paused'
  | 'failing'
  | 'unknown'
  | 'idle'
  | 'runner-paused'
  | 'runner-limited'
  | 'runner-offline'
  | 'no-runner';

export function teamShownStateOf(
  state: 'running' | 'paused' | 'failing' | 'unknown',
  consoleTeam: ConsoleTeamDto | null | undefined,
): TeamShownState {
  if (state !== 'running' || consoleTeam === null || consoleTeam === undefined) {
    return state;
  }
  const availability = consoleTeam.runnerAvailability;
  switch (availability) {
    case 'ready':
      return consoleTeam.activity === 'working' ? 'running' : 'idle';
    case 'team-paused':
      return 'paused';
    case 'paused':
      return 'runner-paused';
    case 'limited':
      return 'runner-limited';
    case 'offline':
      return 'runner-offline';
    case 'none':
      return 'no-runner';
    default: {
      // A new availability must be worded here before it builds.
      const unhandled: never = availability;
      return unhandled;
    }
  }
}
