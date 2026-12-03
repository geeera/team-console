import { isCount, isNullable, isTimestamp } from './guards';
import { REVIEW_JOB_ROLES, isRunnerAvailability, type ReviewJobRole, type RunnerAvailability } from './job';
import { TEAM_ROLES, type TeamRole } from './team-config';
import { isRecord } from './tracker/inputs';

/**
 * The team graph's read model (#781 S1, #1153): `GET …/team/graph`, one D1-only read that tells the console what
 * every stage of the team is doing now. Counts, enums, item numbers and instants only: never a runner, a verdict's
 * text, an item's title or any other free text, since members read it too.
 */

/** `run` while a run is on (counted since it started), otherwise `today` (since local midnight of `?tz`). */
export const TEAM_GRAPH_WINDOWS = ['run', 'today'] as const;
export type TeamGraphWindow = (typeof TEAM_GRAPH_WINDOWS)[number];

/** Live item numbers a role carries; the graph shows three chips and «+N» from the counts. */
export const TEAM_GRAPH_LIVE_ITEMS_MAX = 3;

/** The zone `today` is counted in when the client sends none. */
export const TEAM_GRAPH_DEFAULT_TIMEZONE = 'UTC';

/** The gate's verdict words (`GateVerdictDto`), never the reviewer's text. */
export const TEAM_GRAPH_VERDICTS = ['APPROVED', 'CHANGES REQUESTED'] as const;
export type TeamGraphVerdict = (typeof TEAM_GRAPH_VERDICTS)[number];

export interface TeamGraphRoleDto {
  /** Live now, whenever enqueued. */
  readonly queued: number;
  /** Claimed or running now. */
  readonly running: number;
  /** Ended in the window. */
  readonly failed: number;
  readonly lost: number;
  /** Up to `TEAM_GRAPH_LIVE_ITEMS_MAX` item numbers of live jobs, running first, oldest first. */
  readonly items: readonly number[];
}

export interface TeamGraphGateDto {
  readonly queued: number;
  readonly running: number;
  /** The role's newest verdict on a pull request open now or changed in the window; `null` when none. */
  readonly lastVerdict: TeamGraphVerdict | null;
  readonly lastAt: string | null;
}

/**
 * The console mirror's open pull requests and the gate as D1 alone can judge it (no changed files, so a "code only"
 * rule or a required SECURITY is not known here; `GET …/prs/:n/gate` stays the authority):
 * - `blockedCi`: CI failed on the head;
 * - `passed`: CI passed and QA and Review approved the current head, with no current "changes requested";
 * - `waitingVerdicts`: CI not failed, and a QA or Review approval of the current head is missing or a verdict asks
 *   for changes.
 * The rest of `open` waits for CI alone. `merged`: merged in the window.
 */
export interface TeamGraphMergeDto {
  readonly open: number;
  readonly passed: number;
  readonly waitingVerdicts: number;
  readonly blockedCi: number;
  readonly merged: number;
}

export interface TeamGraphDto {
  readonly generatedAt: string;
  readonly window: TeamGraphWindow;
  /** Where the window starts: the run's start, or local midnight. */
  readonly windowStart: string;
  readonly roles: Readonly<Record<TeamRole, TeamGraphRoleDto>>;
  /** Approved items not yet taken; `null` for a project still on GitHub Issues, whose items D1 does not hold. */
  readonly queue: { readonly approved: number | null };
  readonly gates: Readonly<Record<ReviewJobRole, TeamGraphGateDto>>;
  readonly merge: TeamGraphMergeDto;
  /** Owner-facing questions open now; `null` on GitHub Issues as above (the Questions tab reads those). */
  readonly owner: { readonly openQuestions: number | null };
  readonly runnerAvailability: RunnerAvailability;
}

const isTeamGraphWindow = (value: unknown): value is TeamGraphWindow =>
  (TEAM_GRAPH_WINDOWS as readonly unknown[]).includes(value);

const isTeamGraphVerdict = (value: unknown): value is TeamGraphVerdict =>
  (TEAM_GRAPH_VERDICTS as readonly unknown[]).includes(value);

const isItemNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;

function isTeamGraphRoleDto(value: unknown): value is TeamGraphRoleDto {
  return (
    isRecord(value) &&
    isCount(value['queued']) &&
    isCount(value['running']) &&
    isCount(value['failed']) &&
    isCount(value['lost']) &&
    Array.isArray(value['items']) &&
    value['items'].length <= TEAM_GRAPH_LIVE_ITEMS_MAX &&
    value['items'].every(isItemNumber)
  );
}

function isTeamGraphGateDto(value: unknown): value is TeamGraphGateDto {
  return (
    isRecord(value) &&
    isCount(value['queued']) &&
    isCount(value['running']) &&
    isNullable(value['lastVerdict'], isTeamGraphVerdict) &&
    isNullable(value['lastAt'], isTimestamp) &&
    (value['lastVerdict'] === null) === (value['lastAt'] === null)
  );
}

function isTeamGraphMergeDto(value: unknown): value is TeamGraphMergeDto {
  return (
    isRecord(value) &&
    isCount(value['open']) &&
    isCount(value['passed']) &&
    isCount(value['waitingVerdicts']) &&
    isCount(value['blockedCi']) &&
    isCount(value['merged']) &&
    value['passed'] + value['waitingVerdicts'] + value['blockedCi'] <= value['open']
  );
}

export function isTeamGraphDto(value: unknown): value is TeamGraphDto {
  if (!isRecord(value)) {
    return false;
  }
  const { roles, gates, queue, owner } = value;
  return (
    isTimestamp(value['generatedAt']) &&
    isTeamGraphWindow(value['window']) &&
    isTimestamp(value['windowStart']) &&
    isRecord(roles) &&
    TEAM_ROLES.every((role) => isTeamGraphRoleDto(roles[role])) &&
    isRecord(queue) &&
    isNullable(queue['approved'], isCount) &&
    isRecord(gates) &&
    REVIEW_JOB_ROLES.every((role) => isTeamGraphGateDto(gates[role])) &&
    isTeamGraphMergeDto(value['merge']) &&
    isRecord(owner) &&
    isNullable(owner['openQuestions'], isCount) &&
    isRunnerAvailability(value['runnerAvailability'])
  );
}
