import { isUlid } from './account';
import { isCount, isDisplayName, isNullable, isString, isTimestamp } from './guards';
import { JOB_MODEL_USAGE_METRIC } from './job-usage';
import { isJobWatchDto, type JobWatchDto } from './job-watch';
import { isRepoFullName } from './repo-name';
import type { RunnerScopeDto } from './runner';
import type { ResolvedTeamConfigDto } from './team-config';
import { InputError, checked, isRecord, oneOf, record, text, type InputCheck } from './tracker/inputs';

/**
 * Jobs, job tokens and placement (#467, ADR 0008 row 2-A; ADR 0006 "Runner and job queue", ADR 0008 decision 12).
 * A job names one project, one role and the items it holds; the opaque `tcj_` token the claim mints is accepted
 * only together with the identity of the runner that claimed it (R4).
 */

export const JOB_KINDS = [
  'slot-pm',
  'slot-dev',
  'slot-qa',
  'burn',
  'audit',
  'review',
  'chat',
  'kickoff',
  'import',
  'digest',
  // A console run's step and one developer item of it (#633, ADR 0010); `job_kinds` (migration 0045) holds the same.
  'orchestrate',
  'task',
  // #1172 (#780 S7): the `ui-designer` applies one design revision of the owner's; queued by the revision itself.
  'design-revision',
] as const;
export type JobKind = (typeof JOB_KINDS)[number];
export const isJobKind = (value: unknown): value is JobKind =>
  (JOB_KINDS as readonly unknown[]).includes(value);

/**
 * The kinds a project still on GitHub Issues may enqueue (#775, SECURITY Q8): the ones that act on GitHub through the
 * plugin and the job's role keys. An allow-list on purpose: a kind added to `JOB_KINDS` later is refused on such a
 * project until someone adds it here. `import` and `kickoff` write the console tracker, so they wait for the cut-over.
 */
export const JOB_KINDS_BEFORE_CUTOVER: readonly JobKind[] = [
  'digest',
  'slot-pm',
  'slot-dev',
  'slot-qa',
  'burn',
  'audit',
  'review',
  'chat',
  // team-console runs its console runs on the GitHub tracker until #437.
  'orchestrate',
  'task',
  // Commits to the design PR through the plugin and answers on the revision routes, which need no cut-over.
  'design-revision',
];
export const isJobKindBeforeCutover = (kind: JobKind): boolean => JOB_KINDS_BEFORE_CUTOVER.includes(kind);

export const JOB_STATES = [
  'queued',
  'claimed',
  'running',
  'finished',
  'failed',
  'lost',
  'cancelled',
] as const;
export type JobState = (typeof JOB_STATES)[number];
export const isJobState = (value: unknown): value is JobState =>
  (JOB_STATES as readonly unknown[]).includes(value);

export const JOB_DISPATCHES = ['pull', 'actions', 'hosted'] as const;
export type JobDispatch = (typeof JOB_DISPATCHES)[number];

export const JOB_EVENT_KINDS = [
  'started',
  'log',
  'notice',
  'acted',
  'metric',
  'paused',
  'finished',
  'failed',
] as const;
export type JobEventKind = (typeof JOB_EVENT_KINDS)[number];
export const isJobEventKind = (value: unknown): value is JobEventKind =>
  (JOB_EVENT_KINDS as readonly unknown[]).includes(value);

export const JOB_EVENT_LEVELS = ['info', 'warn', 'error'] as const;
export type JobEventLevel = (typeof JOB_EVENT_LEVELS)[number];
export const isJobEventLevel = (value: unknown): value is JobEventLevel =>
  (JOB_EVENT_LEVELS as readonly unknown[]).includes(value);

/**
 * The role a job kind runs as: a slot run and a console run's step are the orchestrator; a review and a task name
 * theirs in the payload. A child task always does (its route takes the role from `TASK_ROLES`); `dev` is only Run
 * now's default, as `reviewer` is for a review.
 */
export function roleOfJobKind(kind: JobKind, payloadRole: string | null): string {
  switch (kind) {
    case 'slot-pm':
    case 'slot-dev':
    case 'slot-qa':
    case 'burn':
    case 'kickoff':
    case 'orchestrate':
      return 'orchestrator';
    case 'review':
      return payloadRole ?? 'reviewer';
    case 'task':
      return payloadRole ?? 'dev';
    case 'chat':
    case 'digest':
    case 'import':
      return 'pm';
    case 'audit':
      return 'security';
    case 'design-revision':
      return 'ui-designer';
  }
}

/** The lease a claim grants and a heartbeat extends (ADR 0006 "Run"). */
export const JOB_LEASE_SECONDS = 300;
/** A job lost (its lease lapsed) more than this often is failed, not requeued (ADR 0006: `attempt ≤ 2`). */
export const JOB_MAX_ATTEMPTS = 2;
/** The run log of one job is capped; past it the API writes one notice and drops the rest (threat model C2). */
export const JOB_EVENTS_MAX_PER_JOB = 5000;
export const JOB_EVENTS_MAX_PER_BATCH = 50;
export const JOB_EVENT_PAYLOAD_MAX_BYTES = 16384;
/** Three failures in a row pause the project (ADR 0006 `team_state`). */
export const TEAM_FAILURE_STREAK_PAUSE = 3;
export const JOB_MAX_MINUTES_DEFAULT = 90;
export const JOB_MAX_MINUTES_MAX = 720;
export const JOB_ITEMS_MAX = 100;
export const JOB_SUMMARY_MAX_LENGTH = 4096;

/** Placement (ADR 0008 decision 12), stored as this JSON in `projects.runner_policy` / `accounts.default_runner_policy`. */
export type RunnerPolicy =
  | { readonly mode: 'any' }
  | { readonly mode: 'pinned'; readonly runner: string }
  | {
      readonly mode: 'failover';
      readonly preferred: string;
      readonly fallback: readonly string[];
      readonly offline_after_seconds: number;
    };

export const RUNNER_POLICY_OFFLINE_DEFAULT_SECONDS = 300;
export const RUNNER_POLICY_OFFLINE_MIN_SECONDS = 30;
export const RUNNER_POLICY_OFFLINE_MAX_SECONDS = 86_400;
export const RUNNER_POLICY_FALLBACK_MAX = 20;

/** The runner ids a policy names, for the account check at write time. */
export function runnerIdsOfPolicy(policy: RunnerPolicy): readonly string[] {
  switch (policy.mode) {
    case 'any':
      return [];
    case 'pinned':
      return [policy.runner];
    case 'failover':
      return [policy.preferred, ...policy.fallback];
  }
}

export function checkRunnerPolicy(body: unknown): InputCheck<RunnerPolicy> {
  return checked(() => {
    if (!isRecord(body)) {
      throw new InputError('body', 'The policy must be a JSON object');
    }
    const mode = body['mode'];
    switch (mode) {
      case 'any':
        record(body, ['mode']);
        return { mode: 'any' };
      case 'pinned': {
        const fields = record(body, ['mode', 'runner']);
        if (!isUlid(fields['runner'])) {
          throw new InputError('runner', 'runner must be a runner id');
        }
        return { mode: 'pinned', runner: fields['runner'] };
      }
      case 'failover': {
        const fields = record(body, ['mode', 'preferred', 'fallback', 'offline_after_seconds']);
        const preferred = fields['preferred'];
        const fallback = fields['fallback'];
        const offline = fields['offline_after_seconds'] ?? RUNNER_POLICY_OFFLINE_DEFAULT_SECONDS;
        if (!isUlid(preferred)) {
          throw new InputError('preferred', 'preferred must be a runner id');
        }
        if (
          !Array.isArray(fallback) ||
          fallback.length === 0 ||
          fallback.length > RUNNER_POLICY_FALLBACK_MAX ||
          !fallback.every((id) => isUlid(id) && id !== preferred)
        ) {
          throw new InputError('fallback', 'fallback must be a list of runner ids other than preferred');
        }
        if (
          typeof offline !== 'number' ||
          !Number.isInteger(offline) ||
          offline < RUNNER_POLICY_OFFLINE_MIN_SECONDS ||
          offline > RUNNER_POLICY_OFFLINE_MAX_SECONDS
        ) {
          throw new InputError('offline_after_seconds', 'offline_after_seconds must be 30 to 86400');
        }
        return {
          mode: 'failover',
          preferred,
          fallback: [...new Set<string>(fallback as string[])],
          offline_after_seconds: offline,
        };
      }
      default:
        throw new InputError('mode', 'mode must be any, pinned or failover');
    }
  });
}

export interface RunnerPolicyDto {
  /** The project's own policy (`null` when it falls back to the account default). */
  readonly policy: RunnerPolicy | null;
  /** What the claim applies now: the project's, else the account's, else `any`. */
  readonly effective: RunnerPolicy;
}

/** A policy as the Worker answers it: exactly what `checkRunnerPolicy` would accept, with every member present. */
export function isRunnerPolicy(value: unknown): value is RunnerPolicy {
  const checkedPolicy = checkRunnerPolicy(value);
  return (
    checkedPolicy.ok &&
    (checkedPolicy.value.mode !== 'failover' || (isRecord(value) && 'offline_after_seconds' in value))
  );
}

export function isRunnerPolicyDto(value: unknown): value is RunnerPolicyDto {
  return (
    isRecord(value) &&
    (value['policy'] === null || isRunnerPolicy(value['policy'])) &&
    isRunnerPolicy(value['effective'])
  );
}

/** `POST /api/v1/projects/:slug/jobs` (Run now). */
export interface CreateJobInput {
  readonly kind: JobKind;
  readonly items: readonly number[];
  readonly needsLocal: boolean;
  /**
   * The wall-clock limit asked for; `null` when the request names none. The Worker lowers it to the role's
   * `max_minutes` (#684), and a request without one takes the role's.
   */
  readonly maxMinutes: number | null;
  /** A `review` job's role (`qa` | `reviewer` | `security`); ignored for other kinds. */
  readonly role: string | null;
}

/**
 * Kinds the console queues from a record of its own (#1172: a design revision names the revision it applies); Run now
 * would start one with nothing to act on, so `POST …/jobs` refuses them.
 */
export const QUEUED_BY_CONSOLE_KINDS: readonly JobKind[] = ['design-revision'];

function itemNumbers(value: unknown): number[] {
  if (value === undefined) {
    return [];
  }
  if (
    !Array.isArray(value) ||
    value.length > JOB_ITEMS_MAX ||
    !value.every((n) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 1)
  ) {
    throw new InputError('items', `items must be a list of at most ${String(JOB_ITEMS_MAX)} item numbers`);
  }
  return [...new Set<number>(value as number[])];
}

export function checkCreateJobInput(body: unknown): InputCheck<CreateJobInput> {
  return checked(() => {
    const fields = record(body, ['kind', 'items', 'needsLocal', 'maxMinutes', 'role']);
    const maxMinutes = fields['maxMinutes'] ?? null;
    if (
      maxMinutes !== null &&
      (typeof maxMinutes !== 'number' ||
        !Number.isInteger(maxMinutes) ||
        maxMinutes < 1 ||
        maxMinutes > JOB_MAX_MINUTES_MAX)
    ) {
      throw new InputError('maxMinutes', `maxMinutes must be 1 to ${String(JOB_MAX_MINUTES_MAX)}`);
    }
    const needsLocal = fields['needsLocal'] ?? false;
    if (typeof needsLocal !== 'boolean') {
      throw new InputError('needsLocal', 'needsLocal must be a boolean');
    }
    const role = fields['role'] ?? null;
    if (role !== null && (typeof role !== 'string' || !/^[a-z-]{2,32}$/.test(role))) {
      throw new InputError('role', 'role must be a role name');
    }
    const kind = oneOf('kind', fields['kind'], isJobKind);
    if (QUEUED_BY_CONSOLE_KINDS.includes(kind)) {
      throw new InputError('kind', `a ${kind} job is queued by the console, not by Run now`);
    }
    return {
      kind,
      items: itemNumbers(fields['items']),
      needsLocal,
      maxMinutes,
      role,
    };
  });
}

/** The roles a `review` job runs as (ADR 0006 "Role keys and the gate"): one job per role and head. */
export const REVIEW_JOB_ROLES = ['qa', 'reviewer', 'security'] as const;
export type ReviewJobRole = (typeof REVIEW_JOB_ROLES)[number];
export const isReviewJobRole = (value: unknown): value is ReviewJobRole =>
  (REVIEW_JOB_ROLES as readonly unknown[]).includes(value);

/**
 * `POST /api/v1/projects/:slug/prs/:number/reviews` (#612): the orchestrator asks for review jobs on a pull
 * request. The head and the base are the console's, never the request's, and the request carries no text (#1567): what a
 * reviewer reads comes from the pull request and its item alone.
 */
export interface RequestReviewsInput {
  readonly roles: readonly ReviewJobRole[];
}

export function checkRequestReviewsInput(body: unknown): InputCheck<RequestReviewsInput> {
  return checked(() => {
    const fields = record(body, ['roles']);
    const roles = fields['roles'];
    if (
      !Array.isArray(roles) ||
      roles.length === 0 ||
      roles.length > REVIEW_JOB_ROLES.length ||
      !roles.every(isReviewJobRole) ||
      new Set(roles).size !== roles.length
    ) {
      throw new InputError('roles', `roles must be distinct roles of ${REVIEW_JOB_ROLES.join(', ')}`);
    }
    return { roles: roles as ReviewJobRole[] };
  });
}

/**
 * What a `review` job reviews (#1102): the pull request, the head the console bound it to and the role, from the job's
 * payload as `POST …/prs/:number/reviews` wrote it. The job reads it from `GET …/jobs/:id` instead of deriving its
 * target; the runner holds a verdict to it. Snake case like the payload and the signed verdict.
 */
export interface ReviewTargetDto {
  readonly pr: number;
  readonly head_sha: string;
  readonly role: ReviewJobRole;
}

const GIT_SHA = /^[0-9a-f]{40}$/;

/** What a `design-revision` job applies (#1172): ids only; the job reads the revision itself from its route. */
export interface DesignRevisionTargetDto {
  readonly revision: string;
  readonly round: string;
}

const DESIGN_ROUND = /^v[1-9][0-9]{0,2}$/;

export function isDesignRevisionTargetDto(value: unknown): value is DesignRevisionTargetDto {
  return (
    isRecord(value) &&
    Object.keys(value).length === 2 &&
    isUlid(value['revision']) &&
    typeof value['round'] === 'string' &&
    DESIGN_ROUND.test(value['round'])
  );
}

export function isReviewTargetDto(value: unknown): value is ReviewTargetDto {
  return (
    isRecord(value) &&
    Object.keys(value).length === 3 &&
    typeof value['pr'] === 'number' &&
    Number.isSafeInteger(value['pr']) &&
    value['pr'] >= 1 &&
    typeof value['head_sha'] === 'string' &&
    GIT_SHA.test(value['head_sha']) &&
    isReviewJobRole(value['role'])
  );
}

/** The reviews one role gets on one head and base at a run's request while none gives a verdict (#1636): one and two more. */
export const REVIEW_TRIES_MAX = 3;
/** #1567: the same across every commit of the pull request, so a new commit does not start the tries over for good. */
export const REVIEW_TRIES_PER_PULL_REQUEST_MAX = 2 * REVIEW_TRIES_MAX;
/**
 * On how many commits of a pull request a role asks for changes before only the owner may ask it again (#1567). As high
 * as the `gates.max_rework_rounds` setting goes, so no setting meets this limit first.
 */
export const REVIEW_REFUSED_COMMITS_MAX = 3;

/** The answer of `POST …/prs/:number/reviews`: the pull request's head the jobs are bound to, and the jobs. */
export interface ReviewRequestDto {
  readonly number: number;
  readonly headSha: string;
  readonly jobs: readonly JobDto[];
}

export interface JobDto {
  readonly id: string;
  readonly projectSlug: string;
  readonly kind: JobKind;
  readonly role: string;
  readonly state: JobState;
  readonly items: readonly number[];
  readonly priority: number;
  readonly requestedBy: string;
  readonly needsLocal: boolean;
  readonly dispatch: JobDispatch;
  readonly runnerId: string | null;
  readonly attempt: number;
  readonly maxMinutes: number;
  readonly createdAt: string;
  readonly claimedAt: string | null;
  readonly leaseUntil: string | null;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly result: Readonly<Record<string, unknown>> | null;
  /** Present on a `review` job only (#1102), absent on every other kind; older clients ignore it. */
  readonly review?: ReviewTargetDto;
  /** Present on a `design-revision` job only (#1172): the revision it applies; absent on every other kind. */
  readonly designRevision?: DesignRevisionTargetDto;
  /**
   * The runner's last watch report (#1320, `jobs.watch`): absent until a runner sent one. Optional and nullable so a
   * console reading an older or newer API still parses the job.
   */
  readonly watch?: JobWatchDto | null;
  /**
   * Why a queued pull job waits (#1326 §4.3), derived on read from the claim's own terms, never stored: absent on a job
   * that is not queued or was not judged, `null` when nothing holds it (it waits for a poll).
   */
  readonly held?: JobHeldDto | null;
}

/**
 * The claim term that holds a queued job, judged in the claim's order (#1326 §4.3): `account-stopped` the owner stopped
 * all work of the account (#1559), `plan-cap` the account's entitled
 * concurrency, `team-cap` the role's `max_parallel`, then per eligible runner `limit-reset` (the limits policy says wait,
 * or a window is exhausted), `policy-cap` (the policy's nonzero cap is full) and `runner-cap` (the runner's own).
 */
export const JOB_HELD_REASONS = [
  'account-stopped',
  'limit-reset',
  'policy-cap',
  'runner-cap',
  'team-cap',
  'plan-cap',
] as const;
export type JobHeldReason = (typeof JOB_HELD_REASONS)[number];
export const isJobHeldReason = (value: unknown): value is JobHeldReason =>
  (JOB_HELD_REASONS as readonly unknown[]).includes(value);

export interface JobHeldDto {
  readonly reason: JobHeldReason;
  /** The earliest reset that may free it (`limit-reset`, `policy-cap`); `null` when not known or not time-bound. */
  readonly until: string | null;
  /**
   * The binding cap. ADR 0013: a policy number is the account owner's, so `policy-cap` and `runner-cap` carry `null`
   * for anyone else; the team's and the plan's caps are shown to every reader.
   */
  readonly cap: number | null;
  /** The binding runner of `policy-cap` and `runner-cap`, for the account owner only; `null` otherwise. */
  readonly runnerId: string | null;
}

const JOB_HELD_KEYS = ['reason', 'until', 'cap', 'runnerId'] as const;

export function isJobHeldDto(value: unknown): value is JobHeldDto {
  return (
    isRecord(value) &&
    Object.keys(value).length === JOB_HELD_KEYS.length &&
    JOB_HELD_KEYS.every((key) => Object.hasOwn(value, key)) &&
    isJobHeldReason(value['reason']) &&
    isNullable(value['until'], isTimestamp) &&
    isNullable(value['cap'], isCount) &&
    isNullable(value['runnerId'], isUlid)
  );
}

/**
 * Whether a runner of the account could take a Run now of the project now (#775), judged with the claim's own terms:
 * `ready` an eligible runner is online and not paused; `team-paused` one is, but the project's team is paused
 * (`team_state`, #810), so nothing is taken until it resumes; `limited` every online, unpaused eligible runner is held
 * at zero by its account's limits policy (#1326 §4.4: zero only, never "fewer", so no percentage can be inferred; Run
 * now still enqueues and the job waits); `paused` every online eligible one is paused; `offline` eligible ones exist but
 * none is online; `none` no runner may serve the project. An enum only: never which runner, its name, host or country
 * (R-RUN), since members and the project's jobs read it too.
 */
export const RUNNER_AVAILABILITIES = [
  'ready',
  'team-paused',
  'limited',
  'paused',
  'offline',
  'none',
] as const;
export type RunnerAvailability = (typeof RUNNER_AVAILABILITIES)[number];
export const isRunnerAvailability = (value: unknown): value is RunnerAvailability =>
  (RUNNER_AVAILABILITIES as readonly unknown[]).includes(value);

/**
 * Why `runnerAvailability` is `none`, for the account's owner only (SECURITY review of #804): `access-mismatch` a runner
 * would serve the project but declares no access source that fits it; `other-owner-subscription` owner decision D3
 * holds back a subscription runner under `all` from another owner's project; `no-runner` neither. A member or a job
 * never gets the key, so it never learns that a runner signs in with a subscription or whose it is.
 */
export const RUNNER_UNAVAILABLE_REASONS = [
  'no-runner',
  'access-mismatch',
  'other-owner-subscription',
] as const;
export type RunnerUnavailableReason = (typeof RUNNER_UNAVAILABLE_REASONS)[number];
export const isRunnerUnavailableReason = (value: unknown): value is RunnerUnavailableReason =>
  (RUNNER_UNAVAILABLE_REASONS as readonly unknown[]).includes(value);

export interface JobListDto {
  readonly jobs: readonly JobDto[];
  readonly nextCursor: string | null;
  readonly runnerAvailability: RunnerAvailability;
  /**
   * With `runnerAvailability: 'limited'` only (#1326 Q3): the earliest reset that frees a runner, `null` when unknown.
   * The only number about the limits that reaches a member.
   */
  readonly runnerLimitedUntil?: string | null;
  /**
   * Whether the caller may Run now on this project (#775): `true` for an owner of the project's account only, judged
   * per project, so an owner of one account reading another account's project as a member gets `false`.
   */
  readonly canRunNow: boolean;
  /**
   * The kinds a runner of the project refused as `kind-not-run` and no connected one may run (#1734): nothing starts
   * them until a runner is updated or another connects. Present only when there is one.
   */
  readonly refusedKinds?: readonly JobKind[];
  /** Present only for the owner, and only with `runnerAvailability: 'none'`. */
  readonly runnerUnavailableReason?: RunnerUnavailableReason;
  /**
   * The display names of the account's owners, in the order they joined (#775, migration 0038), for a member's line
   * «Запускать задачи может владелец аккаунта — {owners}». Present for a member of the project's account only; never
   * a login, e-mail or user id (SECURITY review of #804, condition 2). Owners without a name are left out, so the list
   * may be empty, and the console words its line without names then.
   */
  readonly accountOwnerNames?: readonly string[];
  /**
   * The display name of the owner who created the project, for the owner's D3 copy (#775): present only with
   * `runnerUnavailableReason: 'other-owner-subscription'`, and only when that owner has a name.
   */
  readonly projectCreatorName?: string;
}

export interface JobEventDto {
  readonly seq: number;
  readonly at: string;
  readonly level: JobEventLevel;
  readonly kind: JobEventKind;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface JobEventListDto {
  readonly events: readonly JobEventDto[];
  readonly nextCursor: number | null;
}

const isJobDispatch = (value: unknown): value is JobDispatch =>
  (JOB_DISPATCHES as readonly unknown[]).includes(value);

/** Narrows a job as the Worker answers it (#464); the console renders none it did not check. */
export function isJobDto(value: unknown): value is JobDto {
  return (
    isRecord(value) &&
    isUlid(value['id']) &&
    isString(value['projectSlug']) &&
    isJobKind(value['kind']) &&
    isString(value['role']) &&
    isJobState(value['state']) &&
    Array.isArray(value['items']) &&
    value['items'].every(isCount) &&
    typeof value['priority'] === 'number' &&
    isString(value['requestedBy']) &&
    typeof value['needsLocal'] === 'boolean' &&
    isJobDispatch(value['dispatch']) &&
    isNullable(value['runnerId'], isUlid) &&
    isCount(value['attempt']) &&
    isCount(value['maxMinutes']) &&
    isTimestamp(value['createdAt']) &&
    isNullable(value['claimedAt'], isTimestamp) &&
    isNullable(value['leaseUntil'], isTimestamp) &&
    isNullable(value['startedAt'], isTimestamp) &&
    isNullable(value['finishedAt'], isTimestamp) &&
    isNullable(value['result'], isRecord) &&
    (value['review'] === undefined || (value['kind'] === 'review' && isReviewTargetDto(value['review']))) &&
    (value['designRevision'] === undefined ||
      (value['kind'] === 'design-revision' && isDesignRevisionTargetDto(value['designRevision']))) &&
    (value['watch'] === undefined || isNullable(value['watch'], isJobWatchDto)) &&
    (value['held'] === undefined || isNullable(value['held'], isJobHeldDto))
  );
}

export function isJobListDto(value: unknown): value is JobListDto {
  return (
    isRecord(value) &&
    Array.isArray(value['jobs']) &&
    value['jobs'].every(isJobDto) &&
    isNullable(value['nextCursor'], isUlid) &&
    isRunnerAvailability(value['runnerAvailability']) &&
    (value['runnerLimitedUntil'] === undefined ||
      (value['runnerAvailability'] === 'limited' && isNullable(value['runnerLimitedUntil'], isTimestamp))) &&
    typeof value['canRunNow'] === 'boolean' &&
    (value['refusedKinds'] === undefined ||
      (Array.isArray(value['refusedKinds']) && value['refusedKinds'].every(isJobKind))) &&
    (value['runnerUnavailableReason'] === undefined ||
      (value['runnerAvailability'] === 'none' &&
        isRunnerUnavailableReason(value['runnerUnavailableReason']))) &&
    (value['accountOwnerNames'] === undefined ||
      (Array.isArray(value['accountOwnerNames']) && value['accountOwnerNames'].every(isDisplayName))) &&
    (value['projectCreatorName'] === undefined ||
      (value['runnerUnavailableReason'] === 'other-owner-subscription' &&
        isDisplayName(value['projectCreatorName'])))
  );
}

/**
 * The jobs list as a console reads it (#812): `runnerAvailability` is `null` when the API sent none (an older API) or
 * one this bundle does not know (a newer API), so a console and an API of different versions never lose the whole list.
 */
export type ParsedJobList = Omit<JobListDto, 'runnerAvailability'> & {
  readonly runnerAvailability: RunnerAvailability | null;
};

/**
 * Checks a jobs list like `isJobListDto`, except that an unknown availability or reason degrades instead of failing:
 * an availability this bundle cannot read becomes `null` and drops the reason and the creator's name (they only mean
 * something beside `none`); a reason it cannot read is dropped with the name. Everything else stays strict, and a
 * known reason beside a known availability other than `none` still fails. `null` for an answer of the wrong shape.
 */
export function parseJobListDto(value: unknown): ParsedJobList | null {
  if (!isRecord(value)) {
    return null;
  }
  const jobs: unknown = value['jobs'];
  const nextCursor: unknown = value['nextCursor'];
  const canRunNow: unknown = value['canRunNow'];
  const accountOwnerNames: unknown = value['accountOwnerNames'];
  if (
    !Array.isArray(jobs) ||
    !jobs.every(isJobDto) ||
    !isNullable(nextCursor, isUlid) ||
    typeof canRunNow !== 'boolean' ||
    !(
      accountOwnerNames === undefined ||
      (Array.isArray(accountOwnerNames) && accountOwnerNames.every(isDisplayName))
    )
  ) {
    return null;
  }
  // A kind this bundle does not know is one it never starts.
  const refused: unknown = value['refusedKinds'];
  const refusedKinds = Array.isArray(refused) ? refused.filter(isJobKind) : [];
  const base = {
    jobs,
    nextCursor,
    canRunNow,
    ...(refusedKinds.length === 0 ? {} : { refusedKinds }),
    ...(accountOwnerNames === undefined ? {} : { accountOwnerNames }),
  };
  const availability: unknown = value['runnerAvailability'];
  if (!isRunnerAvailability(availability)) {
    return { ...base, runnerAvailability: null };
  }
  const reason: unknown = value['runnerUnavailableReason'];
  const creator: unknown = value['projectCreatorName'];
  if (availability === 'limited') {
    // #1326: the reset time is a hint; an unreadable one degrades to "unknown" rather than losing the list.
    const until: unknown = value['runnerLimitedUntil'];
    if (reason !== undefined || creator !== undefined) {
      return null;
    }
    return until === undefined
      ? { ...base, runnerAvailability: availability }
      : { ...base, runnerAvailability: availability, runnerLimitedUntil: isTimestamp(until) ? until : null };
  }
  if (reason === undefined) {
    return creator === undefined ? { ...base, runnerAvailability: availability } : null;
  }
  if (!isRunnerUnavailableReason(reason)) {
    return { ...base, runnerAvailability: availability };
  }
  if (availability !== 'none') {
    return null;
  }
  if (creator === undefined) {
    return { ...base, runnerAvailability: availability, runnerUnavailableReason: reason };
  }
  return reason === 'other-owner-subscription' && isDisplayName(creator)
    ? {
        ...base,
        runnerAvailability: availability,
        runnerUnavailableReason: reason,
        projectCreatorName: creator,
      }
    : null;
}

export function isJobEventDto(value: unknown): value is JobEventDto {
  return (
    isRecord(value) &&
    isCount(value['seq']) &&
    isTimestamp(value['at']) &&
    isJobEventLevel(value['level']) &&
    isJobEventKind(value['kind']) &&
    isRecord(value['payload'])
  );
}

export function isJobEventListDto(value: unknown): value is JobEventListDto {
  return (
    isRecord(value) &&
    Array.isArray(value['events']) &&
    value['events'].every(isJobEventDto) &&
    isNullable(value['nextCursor'], isCount)
  );
}

/** A GitHub repository as a claim names it: never an address, which the runner builds itself. */
export interface ClaimRepositoryDto {
  readonly id: number;
  /** `owner/name`. */
  readonly fullName: string;
}

/** `owner/name` as GitHub spells it: it never names a repository `x.git`; the runner adds the suffix. */
export const isClaimRepositoryName = (value: unknown): value is string =>
  isRepoFullName(value) && !value.toLowerCase().endsWith('.git');

export function isClaimRepository(value: unknown): value is ClaimRepositoryDto {
  return (
    isRecord(value) &&
    Object.keys(value).length === 2 &&
    Number.isSafeInteger(value['id']) &&
    (value['id'] as number) > 0 &&
    isClaimRepositoryName(value['fullName'])
  );
}

/** `POST /api/v1/runner/jobs/claim` → 200 with this, or 204 with `Retry-After`. */
export interface ClaimResponse {
  readonly job: JobDto;
  /** Shown once; the console keeps its hash. Presented as `Authorization: Bearer` with the runner JWT in `X-Runner-Jwt`. */
  readonly jobToken: string;
  readonly leaseSeconds: number;
  /**
   * The runner's scope as the claim applied it (#775): the runner holds itself to this answer, never to the copy
   * `enrol` wrote, so a change on Settings › Runners takes effect without a restart.
   */
  readonly scope: RunnerScopeDto;
  /**
   * The resolved team configuration the job runs with (ADR 0009 d.7, #687): the revision the claim stamped on the job,
   * so a later change applies to the next claim, never to this one.
   */
  readonly teamConfig: ResolvedTeamConfigDto;
  /** `jobs.team_config_revision`: `null` while the project has no stored configuration (`recommended`). */
  readonly teamConfigRevision: number | null;
  /**
   * The GitHub repository linked to the job's project (#1612); absent while the console does not know its id. The
   * runner decides whether to accept it, and a repository set in its `config.json` wins.
   */
  readonly repository?: ClaimRepositoryDto;
}

export interface HeartbeatResponse {
  readonly leaseUntil: string;
}

export interface JobEventInput {
  readonly level: JobEventLevel;
  readonly kind: JobEventKind;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface JobEventsInput {
  readonly events: readonly JobEventInput[];
}

export interface JobEventsResponse {
  /** The `seq` of the last event written; events past the cap are dropped and `capped` says so. */
  readonly lastSeq: number;
  readonly capped: boolean;
}

export interface FinishJobInput {
  readonly result: 'finished' | 'failed';
  readonly summary: string;
  readonly metrics: Readonly<Record<string, unknown>>;
  readonly acted: boolean;
}

function jsonObject(field: string, value: unknown, maxBytes: number): Record<string, unknown> {
  if (value === undefined) {
    return {};
  }
  if (!isRecord(value)) {
    throw new InputError(field, `${field} must be a JSON object`);
  }
  if (new TextEncoder().encode(JSON.stringify(value)).length > maxBytes) {
    throw new InputError(field, `${field} must be at most ${String(maxBytes)} bytes`);
  }
  return value;
}

export function checkJobEventsInput(body: unknown): InputCheck<JobEventsInput> {
  return checked(() => {
    const fields = record(body, ['events']);
    const events = fields['events'];
    if (!Array.isArray(events) || events.length === 0 || events.length > JOB_EVENTS_MAX_PER_BATCH) {
      throw new InputError('events', `events must be 1 to ${String(JOB_EVENTS_MAX_PER_BATCH)} events`);
    }
    return {
      events: events.map((event: unknown, index) => {
        const item = record(event, ['level', 'kind', 'payload']);
        const field = `events[${String(index)}]`;
        return {
          level: oneOf(`${field}.level`, item['level'], isJobEventLevel),
          kind: oneOf(`${field}.kind`, item['kind'], isJobEventKind),
          payload: jsonObject(`${field}.payload`, item['payload'], JOB_EVENT_PAYLOAD_MAX_BYTES),
        };
      }),
    };
  });
}

/**
 * The most one job may report spending (threat model C12 row 5, T6): a larger figure is a broken or hostile runner, and
 * taking it would pause the project on a lie (a DoS), so `finish` refuses it rather than clamping it.
 */
export const JOB_COST_USD_MAX = 10_000;

/** Who paused the team when its month's spend reached `budget.monthly_usd` (#684), as `team_state.paused_by` records it. */
export const BUDGET_PAUSER = 'system:budget';

/** A cost figure as `finish` accepts it: a finite number of dollars in `[0, JOB_COST_USD_MAX]`. */
function isJobCost(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= JOB_COST_USD_MAX;
}

/**
 * The `finish` metrics that say what a job cost (ADR 0009 d.6): `total_cost_usd`, and `costUsd` from runners before
 * #684, and the split by model (#1562). The account owner's alone (ADR 0013, #1407): a job DTO for anyone else carries
 * none of them.
 */
export const JOB_COST_METRIC_KEYS: readonly string[] = ['total_cost_usd', 'costUsd', JOB_MODEL_USAGE_METRIC];

/**
 * The job's model spend from its `finish` metrics (ADR 0009 d.6): the CLI's own `total_cost_usd`, else `costUsd`, the
 * name runners before #684 reported it under (`null` there meant the CLI gave none). `null` when neither is present:
 * the job spent nothing the console knows of. Only call it on metrics `checkFinishJobInput` accepted.
 */
export function finishCostOf(metrics: Readonly<Record<string, unknown>>): number | null {
  const reported = Object.hasOwn(metrics, 'total_cost_usd') ? metrics['total_cost_usd'] : metrics['costUsd'];
  return isJobCost(reported) ? reported : null;
}

function checkFinishCost(metrics: Readonly<Record<string, unknown>>): void {
  const detail = `must be a number of dollars from 0 to ${String(JOB_COST_USD_MAX)}`;
  if (Object.hasOwn(metrics, 'total_cost_usd')) {
    if (!isJobCost(metrics['total_cost_usd'])) {
      throw new InputError('metrics.total_cost_usd', `metrics.total_cost_usd ${detail}`);
    }
    return;
  }
  const legacy = metrics['costUsd'];
  if (legacy !== undefined && legacy !== null && !isJobCost(legacy)) {
    throw new InputError('metrics.costUsd', `metrics.costUsd ${detail}`);
  }
}

export function checkFinishJobInput(body: unknown): InputCheck<FinishJobInput> {
  return checked(() => {
    const fields = record(body, ['result', 'summary', 'metrics', 'acted']);
    const result = fields['result'];
    if (result !== 'finished' && result !== 'failed') {
      throw new InputError('result', 'result must be finished or failed');
    }
    const acted = fields['acted'] ?? false;
    if (typeof acted !== 'boolean') {
      throw new InputError('acted', 'acted must be a boolean');
    }
    const metrics = jsonObject('metrics', fields['metrics'], JOB_EVENT_PAYLOAD_MAX_BYTES);
    checkFinishCost(metrics);
    return {
      result,
      summary: text('summary', fields['summary'] ?? '', JOB_SUMMARY_MAX_LENGTH),
      metrics,
      acted,
    };
  });
}

export interface TeamStateDto {
  readonly paused: boolean;
  readonly pausedAt: string | null;
  readonly pausedBy: string | null;
  readonly failedStreak: number;
}
