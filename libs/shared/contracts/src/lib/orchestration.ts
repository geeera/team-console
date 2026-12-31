import { isUlid } from './account';
import { isChatTeamPauser, type ChatTeamPauser } from './chat';
import { isNullable, isTimestamp } from './guards';
import { JOB_ITEMS_MAX, isJobDto, type JobDto } from './job';
import { InputError, checked, isRecord, oneOf, record, type InputCheck } from './tracker/inputs';
import type { ItemStatus } from './tracker/vocabulary';

/**
 * Console-driven orchestration (#633 slice 1a, ADR 0010): a run is a chain of short `orchestrate` step jobs; a step
 * enqueues `task` children through `POST …/jobs/:id/children` and finishes, and the console wakes the next step when
 * nothing of the run is live. The run is `team_state.orchestrate_run_id`; every step and child carries `payload.run`.
 */

/**
 * The roles a step may mint a `task` child for (ADR 0010 decision 4, slice 1). Never a verdict role (`qa`,
 * `reviewer`, `security`, R2): reviews stay top-level `review` jobs requested through `…/prs/:number/reviews`.
 */
export const TASK_ROLES = ['dev', 'dev-light', 'dev-heavy'] as const;
export type TaskRole = (typeof TASK_ROLES)[number];
export const isTaskRole = (value: unknown): value is TaskRole =>
  (TASK_ROLES as readonly unknown[]).includes(value);

/**
 * The most steps one run takes before it ends (threat model C8: a step loop). Owner decision 2026-11-26: 20, not the
 * 40 of the architect note, since every step is an orchestrator-model turn on the owner's subscription.
 */
export const ORCHESTRATE_MAX_STEPS = 20;

/**
 * The most `task` children one run mints across all its steps, in every state (#1127, gap 2 of ADR 0010; owner decision
 * 2026-12-03). The per-item dedupe bounds one step only; past this the children route answers 409 `run-children-cap`.
 */
export const ORCHESTRATE_RUN_CHILDREN_MAX = 100;

export const CHILD_BASES = ['dev', 'stage', 'main'] as const;
export type ChildBase = (typeof CHILD_BASES)[number];
const isChildBase = (value: unknown): value is ChildBase =>
  (CHILD_BASES as readonly unknown[]).includes(value);

export const CHILD_BRANCH_PREFIXES = ['feature', 'fix', 'hotfix', 'chore'] as const;
export type ChildBranchPrefix = (typeof CHILD_BRANCH_PREFIXES)[number];
const isChildBranchPrefix = (value: unknown): value is ChildBranchPrefix =>
  (CHILD_BRANCH_PREFIXES as readonly unknown[]).includes(value);

/**
 * `POST /api/v1/projects/:slug/jobs/:id/children`: enums and numbers only, so nothing a model wrote reaches a child's
 * prompt as text (threat model C8, ADR 0010 decision 6). One child per item; `pr` names a pull request to rework.
 */
export interface CreateChildJobInput {
  readonly role: TaskRole;
  readonly items: readonly number[];
  readonly base: ChildBase;
  readonly branchPrefix: ChildBranchPrefix;
  readonly pr: number | null;
}

const isItemNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;

export function checkCreateChildJobInput(body: unknown): InputCheck<CreateChildJobInput> {
  return checked(() => {
    const fields = record(body, ['role', 'items', 'base', 'branchPrefix', 'pr']);
    const role = fields['role'];
    if (!isTaskRole(role)) {
      throw new InputError('role', `role must be one of ${TASK_ROLES.join(', ')}`);
    }
    const items = fields['items'];
    if (
      !Array.isArray(items) ||
      items.length === 0 ||
      items.length > JOB_ITEMS_MAX ||
      !items.every(isItemNumber)
    ) {
      throw new InputError('items', `items must be 1 to ${String(JOB_ITEMS_MAX)} item numbers`);
    }
    const pr = fields['pr'] ?? null;
    if (pr !== null && !isItemNumber(pr)) {
      throw new InputError('pr', 'pr must be a pull request number');
    }
    return {
      role,
      items: [...new Set<number>(items as number[])],
      base: oneOf('base', fields['base'] ?? 'dev', isChildBase),
      branchPrefix: oneOf('branchPrefix', fields['branchPrefix'] ?? 'feature', isChildBranchPrefix),
      pr,
    };
  });
}

/**
 * The prefixes each base takes: `main` the hotfix path only, `stage` the freeze's `fix/*` PRs only (the plugin's
 * `reference/workflow.md` and picker), `dev` any. A body outside this table is refused with 422 `child-base-prefix`.
 */
const CHILD_BASE_PREFIXES: Readonly<Record<ChildBase, readonly ChildBranchPrefix[]>> = {
  dev: CHILD_BRANCH_PREFIXES,
  stage: ['fix'],
  main: ['hotfix'],
};

export const childBaseFits = (base: ChildBase, branchPrefix: ChildBranchPrefix): boolean =>
  CHILD_BASE_PREFIXES[base].includes(branchPrefix);

/**
 * A child is accepted only for an item approved for work (#1567), on a project whose items are console rows: new work
 * for an open `approved` item, rework for an open `in-progress` one with `pr` linked to it (`pr-linked`). A step
 * dispatches nothing else (the plugin's `orchestrate` skill and picker): `qa` waits for its gate, and the step moves
 * an item back to `in-progress` before it dispatches the rework.
 */
export const CHILD_NEW_WORK_STATUS = 'approved' satisfies ItemStatus;
export const CHILD_REWORK_STATUS = 'in-progress' satisfies ItemStatus;
/** An item with this label waits for the owner, whatever its status; the picker skips it too. */
export const CHILD_OWNER_WAIT_LABEL = 'needs:owner';

/**
 * Why an item takes no child: `unknown` the project has no such item (422 `child-item-unknown`); `closed`; `status`
 * a status a step does not dispatch, or no recorded approval; `needs-owner` it waits for the owner; `rework-without-pr`
 * an item in progress named without its pull request (these four 409 `child-item-not-approved`); `pr-not-linked` the
 * request's `pr` is not linked to the item (409 `child-pr-not-linked`); `pr-not-open` the console's row of that pull
 * request is missing, merged or closed, or its head is not in the project's own repository (409 `child-pr-not-open`);
 * `pr-not-item` its head branch does not name the item (409 `child-pr-not-item`, `branchNamesItem`).
 */
export const CHILD_ITEM_REFUSALS = [
  'unknown',
  'closed',
  'status',
  'needs-owner',
  'rework-without-pr',
  'pr-not-linked',
  'pr-not-open',
  'pr-not-item',
] as const;
export type ChildItemRefusal = (typeof CHILD_ITEM_REFUSALS)[number];
export const isChildItemRefusal = (value: unknown): value is ChildItemRefusal =>
  (CHILD_ITEM_REFUSALS as readonly unknown[]).includes(value);

/**
 * `POST …/orchestration/start|stop` take no members: no body, or `{}`. Anything else is refused, so a client that
 * thinks it can name a role, an item or a step count learns that it cannot (`undefined` stands for no body).
 */
export function checkOrchestrationCommandInput(body: unknown): InputCheck<Record<string, never>> {
  return checked(() => {
    if (body !== undefined) {
      record(body, []);
    }
    return {};
  });
}

/**
 * `POST …/orchestration/stop` (#1035): no body or `{}` is the hard cancel of slice 1; `{mode: 'graceful'}` lets the
 * running jobs finish and starts nothing new (owner decision 2026-11-30). Any other member is refused.
 */
export const STOP_MODES = ['now', 'graceful'] as const;
export type StopMode = (typeof STOP_MODES)[number];
const isStopMode = (value: unknown): value is StopMode => (STOP_MODES as readonly unknown[]).includes(value);

export function checkOrchestrationStopInput(body: unknown): InputCheck<{ readonly mode: StopMode }> {
  return checked(() => {
    if (body === undefined) {
      return { mode: 'now' as const };
    }
    const fields = record(body, ['mode']);
    // An absent mode is the hard cancel; `null` is refused like any other value that is not a mode (#1131).
    return {
      mode: fields['mode'] === undefined ? ('now' as const) : oneOf('mode', fields['mode'], isStopMode),
    };
  });
}

/** `POST|GET …/jobs/:id/children`: the children, oldest first; `nextCursor` is the last id shown when there are more. */
export interface ChildJobListDto {
  readonly jobs: readonly JobDto[];
  readonly nextCursor: string | null;
}

export function isChildJobListDto(value: unknown): value is ChildJobListDto {
  return (
    isRecord(value) &&
    Array.isArray(value['jobs']) &&
    value['jobs'].every(isJobDto) &&
    isNullable(value['nextCursor'], isUlid)
  );
}

/**
 * Where a run stands: `idle` no run; `running` a step or a child is live, or the next step is due; `waiting-owner`
 * nothing is live and the run waits for the owner (`waitReason` says why); `stopping` a graceful stop lets the
 * running jobs finish and starts nothing new (#1035).
 */
export const ORCHESTRATION_STATES = ['idle', 'running', 'waiting-owner', 'stopping'] as const;
export type OrchestrationState = (typeof ORCHESTRATION_STATES)[number];
const isOrchestrationState = (value: unknown): value is OrchestrationState =>
  (ORCHESTRATION_STATES as readonly unknown[]).includes(value);

/** The run's `task` children by state: `running` counts claimed ones too, `failed` lost and cancelled ones. */
export interface OrchestrationChildCounts {
  readonly queued: number;
  readonly running: number;
  readonly finished: number;
  readonly failed: number;
}

/**
 * Why a run waits for the owner (#1035): `owner` its newest step asked (`next: owner`); `next-missing` its newest step
 * finished without a valid `next`; `step-lost` its two newest steps were both lost (a lost step is retried once);
 * `step-cancelled` the owner cancelled its newest step; `item-not-workable` its newest step found an item it cannot work
 * on (`next: blocked`, #1126); `kind-not-run` a runner refused its newest step because its release runs no team steps,
 * and no connected runner may run one (#1734): it ends by itself once one may. An answer releases `owner` and `item-not-workable`, Continue releases all, and a
 * resume none (#1559).
 */
export const ORCHESTRATION_WAIT_REASONS = [
  'owner',
  'next-missing',
  'step-lost',
  'step-cancelled',
  'item-not-workable',
  'kind-not-run',
] as const;
export type OrchestrationWaitReason = (typeof ORCHESTRATION_WAIT_REASONS)[number];
export const isOrchestrationWaitReason = (value: unknown): value is OrchestrationWaitReason =>
  (ORCHESTRATION_WAIT_REASONS as readonly unknown[]).includes(value);

/** `GET /api/v1/projects/:slug/orchestration`. */
export interface OrchestrationDto {
  readonly runId: string | null;
  readonly steps: number;
  readonly state: OrchestrationState;
  readonly liveStepId: string | null;
  readonly children: OrchestrationChildCounts;
  /** Set exactly while `state` is `waiting-owner`. */
  readonly waitReason: OrchestrationWaitReason | null;
  /**
   * When the team's pause began (`team_state.paused_at`), `null` while not paused; a chat `team.resume` card binds it.
   * Absent from a Worker older than #1553 slice 3, as is `pausedBy`.
   */
  readonly pausedAt?: string | null;
  /** Who paused, from a closed list (never a login): set exactly while `pausedAt` is. */
  readonly pausedBy?: ChatTeamPauser | null;
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function isChildCounts(value: unknown): value is OrchestrationChildCounts {
  return (
    isRecord(value) &&
    isCount(value['queued']) &&
    isCount(value['running']) &&
    isCount(value['finished']) &&
    isCount(value['failed'])
  );
}

export function isOrchestrationDto(value: unknown): value is OrchestrationDto {
  if (!isRecord(value)) {
    return false;
  }
  const steps = value['steps'];
  return (
    isNullable(value['runId'], isUlid) &&
    isCount(steps) &&
    steps <= ORCHESTRATE_MAX_STEPS &&
    isOrchestrationState(value['state']) &&
    (value['state'] === 'idle') === (value['runId'] === null) &&
    isNullable(value['liveStepId'], isUlid) &&
    isChildCounts(value['children']) &&
    isNullable(value['waitReason'], isOrchestrationWaitReason) &&
    (value['state'] === 'waiting-owner') === (value['waitReason'] !== null) &&
    isPauseOf(value)
  );
}

/** Both pause members absent (an older Worker), both `null`, or both set. */
function isPauseOf(value: Record<string, unknown>): boolean {
  const pausedAt = value['pausedAt'];
  const pausedBy = value['pausedBy'];
  if (pausedAt === undefined && pausedBy === undefined) {
    return true;
  }
  return (pausedAt === null && pausedBy === null) || (isTimestamp(pausedAt) && isChatTeamPauser(pausedBy));
}

/**
 * What a step tells the console it wants next, as `finish`'s `metrics.next` (ADR 0010 decision 2). A finished step
 * with an unknown or missing value waits for the owner (`next-missing`, #1035) rather than re-step to the cap;
 * `blocked` is an item the step cannot work on (blocked, out of scope), and the run waits (`item-not-workable`, #1126).
 */
export const STEP_NEXTS = ['children', 'review', 'owner', 'done', 'blocked'] as const;
export type StepNext = (typeof STEP_NEXTS)[number];
export const isStepNext = (value: unknown): value is StepNext =>
  (STEP_NEXTS as readonly unknown[]).includes(value);

/**
 * The problem `type` slugs of the orchestration routes: `orchestration-active` (a run is on), `orchestration-idle`
 * (no run to stop), `child-role` (only the orchestrator job mints children), `child-parent-not-live` (the parent is
 * not a claimed or running orchestrator job), `child-parent-kind` (the parent is an orchestrator job of another kind
 * than `orchestrate`, #1035), `child-not-own-job` (a step mints children of itself only), `orchestration-stopping` (a graceful stop is on: no
 * new child), `run-children-cap` (the request would take the run past `ORCHESTRATE_RUN_CHILDREN_MAX`, #1127),
 * `child-base-prefix` (a base the branch prefix does not take), `child-item-unknown`, `child-item-not-approved` and
 * `child-pr-not-linked`, `child-pr-not-open` and `child-pr-not-item` (an item that takes no child,
 * `CHILD_ITEM_REFUSALS`, #1567), `job-not-cancellable` (the job already ended).
 */
export const ORCHESTRATION_PROBLEMS = [
  'orchestration-active',
  'orchestration-idle',
  'child-role',
  'child-parent-not-live',
  'child-parent-kind',
  'child-not-own-job',
  'orchestration-stopping',
  'run-children-cap',
  'child-base-prefix',
  'child-item-unknown',
  'child-item-not-approved',
  'child-pr-not-linked',
  'child-pr-not-open',
  'child-pr-not-item',
  'job-not-cancellable',
] as const;
export type OrchestrationProblemType = (typeof ORCHESTRATION_PROBLEMS)[number];

/**
 * How a run ended (#1036, migration 0056): `done` its step found no approved work, `cap` it reached
 * `ORCHESTRATE_MAX_STEPS`, `stopped` the owner stopped it (at once or gracefully). A pause holds a run, never ends it.
 */
export const ORCHESTRATION_END_REASONS = ['done', 'cap', 'stopped'] as const;
export type OrchestrationEndReason = (typeof ORCHESTRATION_END_REASONS)[number];
export const isOrchestrationEndReason = (value: unknown): value is OrchestrationEndReason =>
  (ORCHESTRATION_END_REASONS as readonly unknown[]).includes(value);

/** The children one step lists in the run view; past it the step says it has more (`moreChildren`). */
export const RUN_STEP_CHILDREN_MAX = 100;

/** A step's child in the run view: a `task` or a `review` job, and the pull request it works on when one is known. */
export interface OrchestrationRunChildDto {
  readonly job: JobDto;
  /**
   * A review's pull request, a rework task's `pr`, or the one the task linked with its own token
   * (`POST …/items/:key/pr-links`); `null` when none is known yet.
   */
  readonly prNumber: number | null;
}

export interface OrchestrationRunStepDto {
  /** The step's number in its run, 1 for the first (`payload.step`). */
  readonly n: number;
  readonly job: JobDto;
  /** What a finished step asked for (`metrics.next`); `null` while it runs or when it ended without a valid one. */
  readonly next: StepNext | null;
  /** Oldest first, at most `RUN_STEP_CHILDREN_MAX`. */
  readonly children: readonly OrchestrationRunChildDto[];
  readonly moreChildren: boolean;
}

/** A run's `task` children by outcome. */
export interface OrchestrationChildTallyDto {
  readonly finished: number;
  readonly failed: number;
  readonly cancelled: number;
}

export interface OrchestrationLastRunDto {
  readonly runId: string;
  readonly reason: OrchestrationEndReason;
  readonly endedAt: string;
  readonly steps: number;
  readonly children: OrchestrationChildTallyDto;
}

/**
 * `GET /api/v1/projects/:slug/orchestration/run` (#1036, the live run view): the run as `GET …/orchestration` answers
 * it, plus its story. `steps`, `startedAt` and `updatedAt` are of the run on now, or, while idle, of the last run
 * (`lastRun`), so a stopped run's cancelled jobs stay listed until the next Start; all three are empty without either.
 */
export interface OrchestrationRunDto {
  readonly orchestration: OrchestrationDto;
  /** When the shown run's first step was enqueued. */
  readonly startedAt: string | null;
  /** The newest moment anything of the shown run was enqueued, claimed, started or ended. */
  readonly updatedAt: string | null;
  /** Newest first. */
  readonly steps: readonly OrchestrationRunStepDto[];
  /** How the project's last run ended; kept while a new run is on, so the view decides when to show it. */
  readonly lastRun: OrchestrationLastRunDto | null;
}

const isPositive = (value: unknown): value is number => isCount(value) && value >= 1;

function isRunChildDto(value: unknown): value is OrchestrationRunChildDto {
  return (
    isRecord(value) &&
    isJobDto(value['job']) &&
    (value['job'].kind === 'task' || value['job'].kind === 'review') &&
    isNullable(value['prNumber'], isPositive)
  );
}

function isRunStepDto(value: unknown): value is OrchestrationRunStepDto {
  return (
    isRecord(value) &&
    isPositive(value['n']) &&
    value['n'] <= ORCHESTRATE_MAX_STEPS &&
    isJobDto(value['job']) &&
    value['job'].kind === 'orchestrate' &&
    isNullable(value['next'], isStepNext) &&
    Array.isArray(value['children']) &&
    value['children'].length <= RUN_STEP_CHILDREN_MAX &&
    value['children'].every(isRunChildDto) &&
    typeof value['moreChildren'] === 'boolean'
  );
}

function isLastRunDto(value: unknown): value is OrchestrationLastRunDto {
  return (
    isRecord(value) &&
    isUlid(value['runId']) &&
    isOrchestrationEndReason(value['reason']) &&
    isTimestamp(value['endedAt']) &&
    isCount(value['steps']) &&
    value['steps'] <= ORCHESTRATE_MAX_STEPS &&
    isTallyDto(value['children'])
  );
}

export function isOrchestrationRunDto(value: unknown): value is OrchestrationRunDto {
  return (
    isRecord(value) &&
    isOrchestrationDto(value['orchestration']) &&
    isNullable(value['startedAt'], isTimestamp) &&
    isNullable(value['updatedAt'], isTimestamp) &&
    Array.isArray(value['steps']) &&
    value['steps'].length <= ORCHESTRATE_MAX_STEPS &&
    value['steps'].every(isRunStepDto) &&
    isNullable(value['lastRun'], isLastRunDto)
  );
}

/** Runs the run view's history lists (#1242), newest first. */
export const RUN_HISTORY_MAX = 10;

/** How a run ended, as 0056 records it for the project's last run only. */
export interface OrchestrationRunEndingDto {
  readonly reason: OrchestrationEndReason;
  readonly endedAt: string;
}

/** One run of the history (#1242): when its first step was enqueued and how many steps it took. */
export interface OrchestrationRunSummaryDto {
  readonly runId: string;
  readonly startedAt: string;
  readonly steps: number;
  /** The run the run view shows without `?run=`: the one on now, else the last. */
  readonly isLatest: boolean;
}

/** `GET /api/v1/projects/:slug/orchestration/runs` (#1242): at most `RUN_HISTORY_MAX` runs, newest first. */
export interface OrchestrationRunHistoryDto {
  readonly runs: readonly OrchestrationRunSummaryDto[];
}

/**
 * `GET /api/v1/projects/:slug/orchestration/runs/:run` (#1242): one run's story, read-only, so an analytics row of an
 * older run opens the run that built it (`?run=`). The same steps and children as the live view's.
 */
export interface OrchestrationPastRunDto {
  readonly runId: string;
  readonly isLatest: boolean;
  /** When its first step was enqueued. */
  readonly startedAt: string | null;
  /** The newest moment anything of it was enqueued, claimed, started or ended. */
  readonly updatedAt: string | null;
  /** Newest first. */
  readonly steps: readonly OrchestrationRunStepDto[];
  /** Its `task` children by outcome. */
  readonly children: OrchestrationChildTallyDto;
  /** Known for the project's last ended run only; `null` for an older run or the one on now. */
  readonly ending: OrchestrationRunEndingDto | null;
}

function isTallyDto(value: unknown): value is OrchestrationChildTallyDto {
  return (
    isRecord(value) && isCount(value['finished']) && isCount(value['failed']) && isCount(value['cancelled'])
  );
}

function isRunEndingDto(value: unknown): value is OrchestrationRunEndingDto {
  return isRecord(value) && isOrchestrationEndReason(value['reason']) && isTimestamp(value['endedAt']);
}

function isRunSummaryDto(value: unknown): value is OrchestrationRunSummaryDto {
  return (
    isRecord(value) &&
    isUlid(value['runId']) &&
    isTimestamp(value['startedAt']) &&
    isCount(value['steps']) &&
    typeof value['isLatest'] === 'boolean'
  );
}

export function isOrchestrationRunHistoryDto(value: unknown): value is OrchestrationRunHistoryDto {
  return (
    isRecord(value) &&
    Array.isArray(value['runs']) &&
    value['runs'].length <= RUN_HISTORY_MAX &&
    value['runs'].every(isRunSummaryDto)
  );
}

export function isOrchestrationPastRunDto(value: unknown): value is OrchestrationPastRunDto {
  return (
    isRecord(value) &&
    isUlid(value['runId']) &&
    typeof value['isLatest'] === 'boolean' &&
    isNullable(value['startedAt'], isTimestamp) &&
    isNullable(value['updatedAt'], isTimestamp) &&
    Array.isArray(value['steps']) &&
    value['steps'].length <= ORCHESTRATE_MAX_STEPS &&
    value['steps'].every(isRunStepDto) &&
    isTallyDto(value['children']) &&
    isNullable(value['ending'], isRunEndingDto)
  );
}
