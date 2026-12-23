import type { ConsoleTeamDto } from './console-team';
import type { NeedsYouProjectProblem } from './read-models';
import type { SnoozeDto } from './snooze';
import type { TeamRunState } from './team';

/**
 * The all-projects overview (#27, ADR 0001 decision 24): one row per active project, read-only. Built in the api
 * Worker from the same reads as "Needs you", the sprint board and the team status; no GitHub type crosses the wire.
 * The sprint title is untrusted milestone text: the client renders it as plain text only.
 */

/** The team as the plugin's `runstate` sees it; the sprint board shows the same state (#132). */
export type OverviewTeamState = TeamRunState;

export interface OverviewSprintDto {
  readonly number: number;
  readonly title: string;
  /** Demo day, `YYYY-MM-DD` (the milestone's due date). */
  readonly dueOn: string;
  /** Work items (`kind:feature|bug|chore|finding`) of the sprint and those of them closed, as the board counts them. */
  readonly planned: number;
  readonly shipped: number;
}

/**
 * The card's «До цели» line (#1324, Q1 a): the open items in the way (waiting for the owner, for someone outside the
 * team, or for another task), counted from the open issues the overview already reads. `complete: false` when the
 * list or a dependency summary was not read in full, so the count is a lower bound. `null` where it is not counted
 * (the console tracker); the card then shows the plain link.
 */
export type OverviewGoalDto = { readonly inTheWay: number; readonly complete: boolean } | null;

/** A project whose reads all answered. */
export interface OverviewProjectReadDto {
  readonly kind: 'read';
  readonly slug: string;
  readonly name: string;
  readonly team: OverviewTeamState;
  /** `null`: no open milestone is due today or later. */
  readonly sprint: OverviewSprintDto | null;
  /** Issue numbers waiting for the owner (the inbox); the client leaves out the ones it just answered. */
  readonly needsYou: readonly number[];
  /** "Security setup": `team.reviewer_logins` in project.yml is empty. */
  readonly setup: boolean;
  readonly setupUrl: string | null;
  /** The project's snoozed notifications (#221) from the registry row, as the card's bell line shows them (#222). */
  readonly snooze: SnoozeDto;
  readonly goal: OverviewGoalDto;
  /**
   * #1545: on a console-tracker project, what the team is doing and whether a runner could take its work, from D1 as
   * the board reads them; `team` there is `team_state` (`running` unpaused, `paused`, `failing` for the failure
   * streak) and `sprint` the tracker's current sprint. Absent on GitHub's tracker and from a Worker before #1545.
   */
  readonly consoleTeam?: ConsoleTeamDto;
}

/**
 * A project that could not be read in this request; the other rows are unaffected. `github-request-budget`: the
 * request's subrequest budget ran out before this project was read — the next request continues from the cache.
 */
export interface OverviewProjectFailedDto {
  readonly kind: 'failed';
  readonly slug: string;
  readonly name: string;
  readonly problem: NeedsYouProjectProblem;
}

export type OverviewProjectDto = OverviewProjectReadDto | OverviewProjectFailedDto;

/**
 * The «Пульт» hero's merged figures (#1257, #1299): PRs merged today and over the last 30 days in the request's zone
 * (`?tz=`), every project of the scope. The same counts `/analytics` gives as the last `7d` bucket and the `30d` total.
 */
export interface OverviewMergedDto {
  readonly today: number;
  readonly month: number;
}

/** `GET /api/v1/overview[?tz=]`: every active project in registry order. */
export interface OverviewDto {
  readonly projects: readonly OverviewProjectDto[];
  /** `null` for a scope with no job yet, where `/analytics` shows its empty state instead of numbers. */
  readonly merged: OverviewMergedDto | null;
  /** ISO 8601: when the Worker answered. */
  readonly checkedAt: string;
}
