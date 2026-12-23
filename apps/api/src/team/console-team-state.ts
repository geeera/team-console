import {
  BUDGET_PAUSER,
  budgetOf,
  type ConsoleTeamDto,
  type TeamBudgetMonthDto,
  type TeamRunState,
  type TeamState,
} from '@shared/contracts';
import {
  FAILURE_STREAK_PAUSER,
  ProjectSpendRepo,
  RunnersRepo,
  TeamConfigRepo,
  TeamStateRepo,
  utcMonthOf,
  type TeamStateRecord,
} from '@worker/db';
import { ownerMoneyOf } from '../projects/owner-money';

/**
 * The team's state on the console's tracker (#738, #731): `team_state` is the pause the claim honours, so the status,
 * the panel and Run now read it rather than the GitHub run log.
 */
export interface ConsoleTeamState {
  readonly state: TeamState;
  readonly pausedAt: string | null;
}

/**
 * Who paused, by `paused_by`. Only the two system pausers are named; any other actor is a person pausing from the
 * console, which reads as the owner's pause.
 */
export function teamStateOf(record: Pick<TeamStateRecord, 'pausedAt' | 'pausedBy'>): ConsoleTeamState {
  if (record.pausedAt === null) {
    return { state: 'running', pausedAt: null };
  }
  const state: TeamState =
    record.pausedBy === BUDGET_PAUSER
      ? 'paused-by-budget'
      : record.pausedBy === FAILURE_STREAK_PAUSER
        ? 'paused-by-team'
        : 'paused-by-owner';
  return { state, pausedAt: record.pausedAt };
}

export async function consoleTeamStateOf(db: D1Database, projectSlug: string): Promise<ConsoleTeamState> {
  return teamStateOf(await new TeamStateRepo(db).get(projectSlug));
}

/** A console-tracker team as the overview and the status read it (#1545): its pause, its run lock and its runners. */
export interface ConsoleTeamRead {
  readonly state: ConsoleTeamState;
  readonly consoleTeam: ConsoleTeamDto;
}

/**
 * Three D1 reads, no GitHub: `team_state`'s pause, the run lock (`working` while a console run holds it, as the board's
 * Start/Stop and run view read it) and `availabilityOf`, the jobs list's runner availability.
 */
export async function consoleTeamReadOf(
  db: D1Database,
  projectSlug: string,
  now: Date,
): Promise<ConsoleTeamRead> {
  const teamState = new TeamStateRepo(db);
  const [record, run, runnerAvailability] = await Promise.all([
    teamState.get(projectSlug),
    teamState.orchestrationOf(projectSlug),
    new RunnersRepo(db).availabilityOf(projectSlug, now.toISOString()),
  ]);
  return {
    state: teamStateOf(record),
    consoleTeam: { activity: run.runId === null ? 'idle' : 'working', runnerAvailability },
  };
}

/** `team_state` as the overview's run state: the failure streak is `failing`, the owner's and the budget's pause `paused`. */
export function teamRunStateOf(state: TeamState): TeamRunState {
  if (state === 'running') {
    return 'running';
  }
  return state === 'paused-by-team' ? 'failing' : 'paused';
}

/**
 * The UTC month of `now` against the budget saved now, with the month's waiver (#737); the spend (#1419) and the
 * budget (#1428) only for the account owner (`isOwner`, `ownerMoneyOf`).
 */
export async function budgetMonthOf(
  db: D1Database,
  projectSlug: string,
  now: string,
  isOwner: boolean,
): Promise<TeamBudgetMonthDto> {
  const [spend, config] = await Promise.all([
    new ProjectSpendRepo(db).findMonth(projectSlug, utcMonthOf(now)),
    new TeamConfigRepo(db).findCurrent(projectSlug),
  ]);
  return {
    month: spend.month,
    ...ownerMoneyOf(
      { spentUsd: spend.spentUsd, budgetUsd: budgetOf(config?.config ?? null).monthly_usd },
      isOwner,
    ),
    waivedAt: spend.waivedAt,
  };
}
