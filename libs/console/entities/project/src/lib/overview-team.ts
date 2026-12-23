import type { ChipTone } from '@console/shared/ui';
import { teamShownStateOf, type TeamShownState } from '@shared/contracts';
import type { OverviewProject } from './overview';

/**
 * How a project's team is worded on the overview card, the hero and «Что делают команды» (#1545): the run state,
 * refined on the console tracker by what the team is doing and its runners, so no screen says «at work» for a team
 * that is idle, offline or without a runner.
 */
export function overviewTeamOf(project: Extract<OverviewProject, { readonly kind: 'read' }>): TeamShownState {
  return teamShownStateOf(project.team, project.consoleTeam);
}

/** One tone per worded state, shared by every chip that says it. */
export const TEAM_SHOWN_TONES: Readonly<Record<TeamShownState, ChipTone>> = {
  running: 'success',
  paused: 'neutral',
  failing: 'danger',
  unknown: 'warning',
  idle: 'neutral',
  'runner-paused': 'warning',
  'runner-limited': 'warning',
  'runner-offline': 'warning',
  'no-runner': 'warning',
};
