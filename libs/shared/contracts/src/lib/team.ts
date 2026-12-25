import type { ConsoleTeamDto } from './console-team';
import type { SnoozeDto } from './snooze';
import type { SprintCalendarDto, SprintProgressDto, TeamSprintDto } from './sprint-commands';

/**
 * Team commands, part 1 (#114): pause / resume development and "Run now" for a slot. The Worker reads the run log
 * and fires the slot's routine; the client never decides a refusal itself, it renders the problem `type`.
 */

/** Planning (`slot-pm`), development (`slot-dev`), QA (`slot-qa`): three routines, each with its own trigger. */
export type TeamSlot = 'pm' | 'dev' | 'qa';

export const TEAM_SLOTS: readonly TeamSlot[] = ['pm', 'dev', 'qa'];

export function isTeamSlot(value: unknown): value is TeamSlot {
  return value === 'pm' || value === 'dev' || value === 'qa';
}

/** Whether both Worker secrets of a slot are set (`SLOT_TOKEN_<SLUG>_<SLOT>`, `SLOT_ROUTINE_<SLUG>_<SLOT>`). */
export type SlotSetup = 'present' | 'missing';

export type ProjectSlotsDto = Readonly<Record<TeamSlot, SlotSetup>>;

/** The longest pause reason the console accepts; it goes into the run log as the owner's words. */
export const PAUSE_REASON_MAX_LENGTH = 300;

/** `POST /api/v1/projects/:slug/team/pause`. */
export interface PauseRequest {
  readonly reason?: string;
}

/** `POST /api/v1/projects/:slug/runs`. */
export interface RunRequest {
  readonly slot: TeamSlot;
}

/**
 * Who paused: the owner (an active `pt-owner-pause` record, from the console or the team chat), or the team itself
 * (`team:paused` without one — three failed runs in a row). On the console's tracker (#738) it is `team_state`: the
 * owner's pause, the failure streak's (`paused-by-team`), or the budget stop's (`paused-by-budget`, #684).
 */
export type TeamState = 'running' | 'paused-by-owner' | 'paused-by-team' | 'paused-by-budget';

export const TEAM_STATES: readonly TeamState[] = [
  'running',
  'paused-by-owner',
  'paused-by-team',
  'paused-by-budget',
];

export function isTeamState(value: unknown): value is TeamState {
  return TEAM_STATES.some((state) => state === value);
}

/**
 * The UTC month's budget on a console-tracker project (#737): what Settings › Team shows next to the budget, so the
 * owner sees why a waived month does not stop the team.
 */
export interface TeamBudgetMonthDto {
  /** UTC `YYYY-MM`. */
  readonly month: string;
  /** Dollars spent in the month. #1419: the account owner's alone (ADR 0013); absent for a member. */
  readonly spentUsd?: number;
  /**
   * `budget.monthly_usd` now; `null` without a budget. #1428: the account owner's alone (ADR 0013); absent for a
   * member — absent means hidden, never "no budget".
   */
  readonly budgetUsd?: number | null;
  /** When "Resume this month" waived the month; `null` while the budget caps it. A save that changes the budget ends it. */
  readonly waivedAt: string | null;
}

/** Why a slot cannot be started now, in the order the Worker checks (architect note on #114 §4). */
export type SlotLock =
  /** The run log shows a run of this slot younger than the 3-hour overlap window. */
  | { readonly kind: 'started'; readonly runId: string; readonly since: string; readonly until: string }
  /** The console fired it; the run log does not show it yet (at most 15 minutes). */
  | { readonly kind: 'requested'; readonly since: string; readonly until: string }
  /** The fire got no answer; locked the same 15 minutes unless the run log shows the run. */
  | { readonly kind: 'unknown'; readonly since: string; readonly until: string };

export interface SlotStatusDto {
  readonly slot: TeamSlot;
  readonly setup: SlotSetup;
  /** The secret names to set when `setup` is `missing`; names only, never values. */
  readonly secrets: { readonly token: string; readonly routine: string };
  /** The latest run of the slot that ended (ISO 8601), and how. */
  readonly lastRun: { readonly at: string; readonly state: 'finished' | 'failed' | 'unknown' } | null;
  readonly lock: SlotLock | null;
}

/**
 * One pause in force (#1614). `run-log`: `team:paused` on the GitHub run log, which scheduled runs check; lifting it
 * writes to GitHub as the owner. `console`: `team_state`, which holds the project's jobs whatever its tracker.
 */
export interface TeamPauseDto {
  readonly source: 'run-log' | 'console';
  readonly state: Exclude<TeamState, 'running'>;
  /** ISO 8601; `null` when the run log does not say. */
  readonly pausedAt: string | null;
}

/** Why a run log that exists is not used: not opened by the team or the owner, or several of them and none pinned. */
export const RUN_LOG_PROBLEMS = ['untrusted', 'ambiguous'] as const;
export type RunLogProblem = (typeof RUN_LOG_PROBLEMS)[number];

export function isRunLogProblem(value: unknown): value is RunLogProblem {
  return RUN_LOG_PROBLEMS.some((problem) => problem === value);
}

/** `GET /api/v1/projects/:slug/team/status`: read fresh from the run log on every call. */
export interface TeamStatusDto {
  readonly state: TeamState;
  /**
   * When the owner paused (the record's comment time); `null` unless `paused-by-owner`. For a `team_state` pause the
   * time it began, whoever paused.
   */
  readonly pausedAt: string | null;
  /**
   * Every pause in force (#1614), `state` being the first; one resume lifts them all. On GitHub's tracker both the
   * run log and `team_state` can hold one. Absent from a Worker before #1614.
   */
  readonly pauses?: readonly TeamPauseDto[];
  /** The run-log issue on GitHub; `null` while the project has none. */
  readonly runLogUrl: string | null;
  /**
   * The run log cannot be used (#1627) while `team_state` holds a pause: resume lifts that pause, everything that needs
   * the log is off, and `state` says nothing about a pause in the log. Without such a pause the answer is 409
   * `run-log-missing` with the same `reason`.
   */
  readonly runLogProblem?: RunLogProblem;
  /** Pause and resume write as the owner; Run now does not need this. */
  readonly ownerConnected: boolean;
  /** The Worker's environment, for the setup card's `--env`. */
  readonly environment: string;
  readonly slots: readonly SlotStatusDto[];
  /** The project's snoozed notifications (#221), read from D1 with the run log. */
  readonly snooze: SnoozeDto;
  /** ISO 8601: when the Worker read the run log. */
  readonly checkedAt: string;
  /** The current sprint (#218); `null` when there is none or the milestones could not be read (`calendar` null). */
  readonly sprint: TeamSprintDto | null;
  /** Done of all work issues in the current sprint; `null` without one. */
  readonly progress: SprintProgressDto | null;
  /** `null` when GitHub did not answer the milestones read: the sprint commands are off until it does. */
  readonly calendar: SprintCalendarDto | null;
  /** Issues whose newest owner request still waits for the PM (#219), from D1. */
  readonly pendingRequests: number;
  /**
   * Whether a pause from the console would hold at the team's next run (#141). `false` while the team's bot opened
   * the run log: the plugin does not count the owner's own pause there, so Pause is off, the panel says why, and
   * `POST …/team/pause` answers 409 `pause-unreliable`. Resume always works.
   */
  readonly pauseHolds: boolean;
  /**
   * The run log holds a pause, but an owner `/resume` is newer than the last pause the team counts: the next scheduled
   * run takes `team:paused` off and works (#141). The panel says so instead of "paused by you".
   */
  readonly pauseLiftsAtNextRun: boolean;
  /** The month's spend against the budget (#737) on a console-tracker project; `null` on GitHub's tracker. */
  readonly budget: TeamBudgetMonthDto | null;
  /**
   * A console-tracker team's activity and runner availability (#1545), as its board shows them; absent on GitHub's
   * tracker and from a Worker before #1545. On such a project `sprint`, `progress` and `calendar` are the tracker's.
   */
  readonly consoleTeam?: ConsoleTeamDto;
}

/** A pause or resume written to the run log. */
export interface TeamCommandResponse {
  readonly state: TeamState;
  readonly runLogUrl: string;
  /** The run-log comment the owner's token wrote. */
  readonly commentUrl: string;
  /** Answered from the 60 s replay window, nothing written again. */
  readonly replayed: boolean;
}

/** A fired routine. */
export interface RunResponse {
  readonly slot: TeamSlot;
  readonly requestedAt: string;
  /** No second start before this, unless the run log shows the run sooner. */
  readonly lockedUntil: string;
  readonly runLogUrl: string | null;
}

/**
 * The problem `type` slugs of team commands, each with what the panel shows:
 * `run-paused` (resume first), `run-in-progress` (`runId`, `since`, `until`), `run-requested` (`since`, `until`),
 * `routine-rate-limited` (`Retry-After`), `routine-paused` (switch it on at claude.ai/code/routines),
 * `routine-not-configured` (`step: token | routine`, or `missing: [slots]`), `routine-unavailable`,
 * `routine-unknown` (`until`), `team-already-paused` / `team-not-paused` (nothing changed), `run-log-missing`,
 * `pause-unreliable` (the run log was opened by the team's bot: pause from the team chat, #141), `run-log-incomplete`
 * (503: the newest run-log entries could not be read, nothing done, #143).
 */
export type TeamProblemType =
  | 'run-paused'
  | 'run-in-progress'
  | 'run-requested'
  | 'routine-rate-limited'
  | 'routine-paused'
  | 'routine-not-configured'
  | 'routine-unavailable'
  | 'routine-unknown'
  | 'team-already-paused'
  | 'team-not-paused'
  | 'team-command-in-progress'
  | 'pause-unreliable'
  | 'run-log-missing'
  | 'run-log-incomplete';

/**
 * The team as the plugin's `runstate` sees it (#27, #132): `paused` — the owner paused it; `failing` — the team stopped
 * itself (three failed runs in a row), or the streak is there and the next start will stop it; `unknown` — the run
 * log cannot be trusted (opened by someone outside the team, or several of them) or was not read in this request.
 */
export type TeamRunState = 'running' | 'paused' | 'failing' | 'unknown';

export const TEAM_RUN_STATES: readonly TeamRunState[] = ['running', 'paused', 'failing', 'unknown'];

export function isTeamRunState(value: unknown): value is TeamRunState {
  return typeof value === 'string' && (TEAM_RUN_STATES as readonly string[]).includes(value);
}

/**
 * One run as the board shows it (#132): `running` while its start is younger than the 3-hour overlap window,
 * `failed` when it failed or died (a start older than the window), `unknown` whenever a team entry of the run was
 * edited after the fact (REST cannot prove an edit harmless) or the plugin wrote a state the console does not know.
 * An edited entry is never shown as `failed`.
 */
export type RunEntryState = 'running' | 'finished' | 'failed' | 'unknown';

export const RUN_ENTRY_STATES: readonly RunEntryState[] = ['running', 'finished', 'failed', 'unknown'];

export function isRunEntryState(value: unknown): value is RunEntryState {
  return typeof value === 'string' && (RUN_ENTRY_STATES as readonly string[]).includes(value);
}

/** How many of the latest runs the board lists. */
export const RECENT_RUNS_LIMIT = 5;

export interface RecentRunDto {
  /** The console's slot for the run-log slot name; `null` for a slot the console has no name for. */
  readonly slot: TeamSlot | null;
  /** The slot as the run log writes it (`slot-dev`): team text, shown only as plain text. */
  readonly slotName: string;
  readonly state: RunEntryState;
  /** ISO 8601: when the run ended, or when it started while it runs; `null` when GitHub sent no time. */
  readonly at: string | null;
}

/**
 * Why the "Run log" tile reads as it does, when the state alone misleads (#202): `timedOut` is a `failing` team
 * whose failure streak holds runs that never reported an end (the plugin's dead-run rule); `noRunLog` is a
 * `running` team with no run to show.
 */
export type TeamRunHint = 'timedOut' | 'noRunLog';

export const TEAM_RUN_HINTS: readonly TeamRunHint[] = ['timedOut', 'noRunLog'];

export function isTeamRunHint(value: unknown): value is TeamRunHint {
  return typeof value === 'string' && (TEAM_RUN_HINTS as readonly string[]).includes(value);
}

/** The team's run state and its latest runs, newest first (at most `RECENT_RUNS_LIMIT`). */
export interface TeamRunDto {
  readonly state: TeamRunState;
  /** `null` when the state explains itself. */
  readonly hint: TeamRunHint | null;
  /** The run-log issue on GitHub; `null` while the project has none or it could not be read. */
  readonly runLogUrl: string | null;
  readonly recentRuns: readonly RecentRunDto[];
}
