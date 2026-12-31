import {
  KIND_NOT_RUN,
  ORCHESTRATE_MAX_STEPS,
  isStepNext,
  type JobStallOutcome,
  type NeedsYouOrchestrationWaitDto,
  type OrchestrationWaitReason,
  type StepNext,
} from '@shared/contracts';
import { errorFieldsOf, newUlid, type Logger } from '@worker/core';
import {
  ChatNoticesRepo,
  OrchestrationRepo,
  ProjectsRepo,
  RunnerRefusedKindsRepo,
  TeamStateRepo,
  currentResolvedViewOf,
  roleEnqueueLimitsOf,
  type JobRecord,
  type NewAuditEvent,
  type NewJob,
  type OrchestrationRunRecord,
  type ProjectRow,
  type RunWaitingNotice,
} from '@worker/db';

/**
 * The wake of a console run (#1039, #1035, ADR 0010 decision 1 and its amendment): server code with no model input.
 * It reads `jobs` and `team_state` only; the one value a step contributes is `metrics.next`, an enum.
 */

export type WakeDecision = 'enqueue-step' | 'wait-children' | 'wait-owner' | 'end-run' | 'cap' | 'paused';

/** How the run's newest step ended, as the wake reads it; `none` before the first step. */
export type StepOutcome =
  | 'none'
  | 'live'
  | StepNext
  | 'next-missing'
  | 'failed'
  | 'lost'
  | 'cancelled'
  | 'account-stopped'
  | typeof KIND_NOT_RUN;

export function stepOutcomeOf(step: Pick<JobRecord, 'state' | 'result'> | null): StepOutcome {
  if (step === null) {
    return 'none';
  }
  switch (step.state) {
    case 'queued':
    case 'claimed':
    case 'running':
      return 'live';
    case 'finished':
      return stepNextOf(step.result) ?? 'next-missing';
    case 'lost':
      return 'lost';
    case 'cancelled':
      // An owner's cancel of the step is the owner's hand; a cancel for any other reason (a parent's, a Stop that
      // raced) is a step that did not run, and the run goes on as after a failure.
      switch (step.result?.['reason']) {
        case 'owner-cancelled':
          return 'cancelled';
        // #1559: "Stop everything" ended it, not a failure of its own; after the resume its next step is due.
        case 'account-stopped':
          return 'account-stopped';
        default:
          return 'failed';
      }
    case 'failed':
      // #1734: the runner's release runs no steps, and the next one would be refused alike.
      return metricsOf(step.result)['reason'] === KIND_NOT_RUN ? KIND_NOT_RUN : 'failed';
  }
}

const metricsOf = (result: Readonly<Record<string, unknown>> | null): Readonly<Record<string, unknown>> => {
  const metrics = result?.['metrics'];
  return typeof metrics === 'object' && metrics !== null ? (metrics as Record<string, unknown>) : {};
};

/** What a finished step asked for; `null` when its `metrics.next` is missing or not one of `STEP_NEXTS`. */
export function stepNextOf(result: Readonly<Record<string, unknown>> | null): StepNext | null {
  const next = metricsOf(result)['next'];
  return isStepNext(next) ? next : null;
}

/**
 * The runner's stall escalation of a job (#1320 S2): `{nudges}` when its `metrics.stall` is `escalated`, else `null`.
 * A count the runner did not send, or sent malformed, reads as 0: the row says the step stopped, not how often.
 */
export function stallEscalationOf(
  result: Readonly<Record<string, unknown>> | null,
): { readonly nudges: number } | null {
  const metrics = metricsOf(result);
  if (metrics['stall'] !== ('escalated' satisfies JobStallOutcome)) {
    return null;
  }
  const nudges = metrics['nudges'];
  return { nudges: typeof nudges === 'number' && Number.isSafeInteger(nudges) && nudges >= 0 ? nudges : 0 };
}

/**
 * Why a run with nothing live waits for the owner, from its newest steps (newest first); `null` when a step is due.
 * A failed step goes on (the failure streak and the cap bound it); a lost step is retried once, so only two lost in a
 * row wait (`step-lost`). A step refused as `kind-not-run` waits; `stepTailOf` says when a runner may take the next.
 */
export function waitReasonOf(tail: readonly StepOutcome[]): OrchestrationWaitReason | null {
  const [newest, previous] = tail;
  switch (newest) {
    case 'owner':
      return 'owner';
    case 'blocked':
      return 'item-not-workable';
    case 'next-missing':
      return 'next-missing';
    case 'cancelled':
      return 'step-cancelled';
    case 'lost':
      return previous === 'lost' ? 'step-lost' : null;
    case KIND_NOT_RUN:
      return KIND_NOT_RUN;
    default:
      return null;
  }
}

/**
 * The outcomes of a run's newest steps (newest first), as the wake, GET and Needs you all judge them. A step refused as
 * `kind-not-run` (#1734) is no more than a failed one once a connected runner may take the next: another one, or the
 * same after an update. An Actions project has no runner to ask, so there it stays until the owner continues.
 */
export async function stepTailOf(
  db: D1Database,
  slug: string,
  steps: readonly Pick<JobRecord, 'state' | 'result' | 'dispatch'>[],
  now: Date,
): Promise<StepOutcome[]> {
  const tail = steps.map(stepOutcomeOf);
  if (tail[0] !== KIND_NOT_RUN || steps[0]?.dispatch === 'actions') {
    return tail;
  }
  const isBlocked = await new RunnerRefusedKindsRepo(db).isBlocked(slug, 'orchestrate', now.toISOString());
  return isBlocked ? tail : ['failed', ...tail.slice(1)];
}

/**
 * What woke the run: a job's finish, the owner's answer, the resume of the team or of the whole account (#1559),
 * Continue, a cancel, the recovery sweep, or a graceful stop (which ends a run with nothing live at once).
 */
export type WakeCause =
  'finish' | 'answer' | 'resume' | 'account-resume' | 'continue' | 'cancel' | 'sweep' | 'stop';

/** The waits an owner's answer about an item can end. */
const isItemWait = (reason: OrchestrationWaitReason): boolean =>
  reason === 'owner' || reason === 'item-not-workable';

/**
 * Whether a wake of this cause ends a wait of this reason: an answer is about an item, so it ends `owner` and
 * `item-not-workable` only, never a broken step. A resume lifts a hold and answers nothing, so it ends no wait
 * (#1559): the run goes on by itself when no wait is left, or when the owner answered meanwhile (`answeredSinceStep`).
 */
export function releases(cause: WakeCause, reason: OrchestrationWaitReason): boolean {
  switch (cause) {
    case 'continue':
      return true;
    case 'answer':
      return isItemWait(reason);
    case 'finish':
    case 'resume':
    case 'account-resume':
    case 'cancel':
    case 'sweep':
    case 'stop':
      return false;
  }
}

export interface WakeInput {
  /** `null` while the project is idle: there is no run to wake, which reads as `end-run` and writes nothing. */
  readonly runId: string | null;
  readonly steps: number;
  readonly liveStep: boolean;
  /** Live jobs of the run besides its step: `task` children and the reviews a step requested. */
  readonly liveChildren: number;
  readonly paused: boolean;
  /** A graceful stop is on (#1035): no step is taken, and the run ends once nothing is live. */
  readonly stopping: boolean;
  /** The outcomes of the run's newest steps, newest first (two are enough). */
  readonly tail: readonly StepOutcome[];
  readonly cause: WakeCause;
  /**
   * The owner answered after the newest step was queued (#1211): its `next: owner` (or `blocked`) was asked of an
   * answer already given.
   */
  readonly answeredSinceStep: boolean;
}

export interface WakeVerdict {
  readonly decision: WakeDecision;
  /** Set exactly when `decision` is `wait-owner`. */
  readonly reason: OrchestrationWaitReason | null;
}

const verdict = (decision: WakeDecision): WakeVerdict => ({ decision, reason: null });

/**
 * In order: no run ends; anything live waits (its own finish wakes the run again); a graceful stop ends it; a pause
 * holds the run (resume wakes it); `done` ends it; the step cap ends it (threat model C8); a wait reason waits unless this wake releases it;
 * otherwise a step is due.
 */
export function wakeDecisionOf(input: WakeInput): WakeVerdict {
  if (input.runId === null) {
    return verdict('end-run');
  }
  if (input.liveStep || input.liveChildren > 0) {
    return verdict('wait-children');
  }
  if (input.stopping) {
    return verdict('end-run');
  }
  if (input.paused) {
    return verdict('paused');
  }
  if (input.tail[0] === 'done') {
    return verdict('end-run');
  }
  if (input.steps >= ORCHESTRATE_MAX_STEPS) {
    return verdict('cap');
  }
  const reason = waitReasonOf(input.tail);
  if (reason === null || releases(input.cause, reason) || (isItemWait(reason) && input.answeredSinceStep)) {
    return verdict('enqueue-step');
  }
  return { decision: 'wait-owner', reason };
}

export interface WakeResult {
  readonly decision: WakeDecision;
  readonly reason: OrchestrationWaitReason | null;
  /** The step this wake enqueued; `null` when it enqueued none (another wake won the dedupe key, or no step was due). */
  readonly stepId: string | null;
  /**
   * The wait this wake found, by its run and newest step (#1553 slice 5a): set exactly when `decision` is
   * `wait-owner`, for the chat's `run.waiting` notice. Nothing is written for it here.
   */
  readonly waiting?: { readonly runId: string; readonly step: number };
}

/**
 * The Needs-you rows of runs that wait for the owner (#1035), from D1 only: for each unpaused run of `slugs` with
 * nothing live, the wake's own `waitReasonOf` over its two newest steps. Two reads per run with a lock; none without.
 */
export async function orchestrationWaitsOf(
  db: D1Database,
  slugs: readonly string[],
  now: Date,
): Promise<Map<string, NeedsYouOrchestrationWaitDto>> {
  const repo = new OrchestrationRepo(db);
  const waits = new Map<string, NeedsYouOrchestrationWaitDto>();
  for (const run of await repo.unpausedRunsOf(slugs)) {
    const [live, steps] = await Promise.all([
      repo.liveOfRun(run.projectSlug, run.runId),
      repo.lastStepsOf(run.projectSlug, run.runId, 2),
    ]);
    const reason = live.length === 0 ? waitReasonOf(await stepTailOf(db, run.projectSlug, steps, now)) : null;
    const since = steps[0]?.finishedAt ?? null;
    if (reason !== null && since !== null) {
      // #1320 S2: a `next-missing` the runner's stall watcher escalated says how often the step was nudged.
      const stall = reason === 'next-missing' ? stallEscalationOf(steps[0]?.result ?? null) : null;
      waits.set(run.projectSlug, {
        runId: run.runId,
        steps: run.steps,
        reason,
        since,
        ...(stall === null ? {} : { stall }),
      });
    }
  }
  return waits;
}

/** The step's dedupe key: one live orchestrator job per project (ADR 0010 decision 3), Run now's slots included. */
export const orchestratorDedupeKeyOf = (slug: string): string => `${slug}:orchestrator`;

/** Who enqueues a step, as `jobs.requested_by` and the audit actor record it. */
export const ORCHESTRATION_REQUESTER = 'system:orchestration';

function systemAudit(
  accountId: string,
  at: string,
  kind: NewAuditEvent['kind'],
  target: string,
  details: Readonly<Record<string, unknown>>,
): NewAuditEvent {
  return {
    accountId,
    at,
    actorKind: 'system',
    actor: 'orchestration',
    kind,
    target,
    details,
    ipCountry: null,
  };
}

/** `wakeDecisionOf` over the run as D1 holds it now, with what it read; nothing is written. */
async function judgeRun(
  db: D1Database,
  slug: string,
  run: OrchestrationRunRecord,
  cause: WakeCause,
  now: Date,
): Promise<{
  readonly live: Awaited<ReturnType<OrchestrationRepo['liveOfRun']>>;
  readonly lastStep: JobRecord | null;
  readonly project: ProjectRow | null;
  readonly verdict: WakeVerdict;
}> {
  const repo = new OrchestrationRepo(db);
  const runId = run.runId;
  if (runId === null) {
    return { live: [], lastStep: null, project: null, verdict: verdict('end-run') };
  }
  const [live, steps, state] = await Promise.all([
    repo.liveOfRun(slug, runId),
    repo.lastStepsOf(slug, runId, 2),
    new TeamStateRepo(db).get(slug),
  ]);
  const lastStep = steps[0] ?? null;
  const tail = await stepTailOf(db, slug, steps, now);
  const project = await new ProjectsRepo(db).findActiveBySlug(slug);
  // An answer's own wake does nothing while the step is live, the team paused or the account stopped (#1559), so every
  // later wake asks for it. Since the step was queued, not claimed (#1211): that wake finds a queued step live too.
  const answeredSinceStep =
    (tail[0] === 'owner' || tail[0] === 'blocked') &&
    project !== null &&
    lastStep !== null &&
    (await repo.ownerAnsweredSince(slug, project.repo, lastStep.createdAt));
  return {
    live,
    lastStep,
    project,
    verdict: wakeDecisionOf({
      runId,
      steps: run.steps,
      liveStep: live.some((job) => job.kind === 'orchestrate'),
      liveChildren: live.filter((job) => job.kind !== 'orchestrate').length,
      paused: state.pausedAt !== null,
      stopping: run.stoppingAt !== null,
      tail,
      cause,
      answeredSinceStep,
    }),
  };
}

/**
 * Whether the project's run goes on once the account's work is resumed (#1559): a step is due, or a job the stop held
 * is still queued. The preview of a resume, by the judgement the resume's own wake makes.
 */
export async function runContinuesOnResume(db: D1Database, slug: string, now: Date): Promise<boolean> {
  const run = await new TeamStateRepo(db).orchestrationOf(slug);
  if (run.stoppingAt !== null) {
    return false;
  }
  const { verdict: judged, project } = await judgeRun(db, slug, run, 'account-resume', now);
  return project !== null && (judged.decision === 'enqueue-step' || judged.decision === 'wait-children');
}

export interface WakeOptions {
  /**
   * The audit row of the act that caused the wake (Continue, #1131), written in the batch of what the wake did — the
   * step it took, or the end of the run — and not at all when it did neither.
   */
  readonly causeAudit?: NewAuditEvent;
}

/**
 * Applies `wakeDecisionOf` to the project's run as D1 holds it now. Two wakes racing (two children finishing at once)
 * meet at the dedupe index: one enqueues the step, the other's batch fails whole and is answered here as no step.
 */
export async function wakeOrchestration(
  db: D1Database,
  slug: string,
  cause: WakeCause,
  now: Date,
  options: WakeOptions = {},
): Promise<WakeResult> {
  const teamState = new TeamStateRepo(db);
  const run = await teamState.orchestrationOf(slug);
  if (run.runId === null) {
    return { decision: 'end-run', reason: null, stepId: null };
  }
  const runId = run.runId;
  const repo = new OrchestrationRepo(db);
  const at = now.toISOString();
  if (run.stoppingAt !== null) {
    // A job asked for after the graceful stop (a running step's child or review) never starts.
    await repo.cancelQueuedOfStopping(slug, runId, at);
  }
  const { live, lastStep, project, verdict: judged } = await judgeRun(db, slug, run, cause, now);
  const { decision, reason } = judged;
  if (decision !== 'enqueue-step' && decision !== 'end-run' && decision !== 'cap') {
    return {
      decision,
      reason,
      stepId: null,
      ...(decision === 'wait-owner' ? { waiting: { runId, step: run.steps } } : {}),
    };
  }
  if (project === null) {
    // An archived project's run takes no step; Stop still clears it.
    return { decision, reason, stepId: null };
  }
  if (decision !== 'enqueue-step') {
    await repo.end(
      slug,
      runId,
      at,
      decision === 'cap' ? 'cap' : run.stoppingAt !== null ? 'stopped' : 'done',
      systemAudit(project.account_id, at, 'orchestration.stopped', slug, {
        run: runId,
        reason: decision === 'cap' ? 'cap' : run.stoppingAt !== null ? 'graceful' : 'done',
        steps: run.steps,
      }),
      options.causeAudit,
    );
    return { decision, reason, stepId: null };
  }
  const stepNumber = run.steps + 1;
  const step: NewJob = {
    id: newUlid(now.getTime()),
    accountId: project.account_id,
    projectSlug: slug,
    kind: 'orchestrate',
    role: 'orchestrator',
    payload: { items: [], run: runId, step: stepNumber },
    priority: 1,
    requestedBy: ORCHESTRATION_REQUESTER,
    dedupeKey: orchestratorDedupeKeyOf(slug),
    needsLocal: lastStep?.needsLocal ?? false,
    maxMinutes: roleEnqueueLimitsOf(await currentResolvedViewOf(db, slug), 'orchestrator', null).maxMinutes,
    at,
  };
  const outcome = await repo.wake(
    slug,
    runId,
    step,
    systemAudit(project.account_id, at, 'job.dispatched', step.id, {
      kind: 'orchestrate',
      role: 'orchestrator',
      run: runId,
      step: stepNumber,
      cause,
      slug,
    }),
    options.causeAudit,
  );
  return { decision, reason, stepId: outcome === 'enqueued' ? step.id : null };
}

/**
 * The wake after a write that already decided its response: a runner's finish, the owner's answer, resume, Continue
 * or cancel, or the sweep. That write has committed, so a failure here must not turn it into an error: it is logged
 * with the project, the cause and `errorFieldsOf` (#859), and the next sweep tick judges the same rows again.
 */
export async function wakeAfter(
  db: D1Database,
  logger: Logger,
  slug: string,
  cause: WakeCause,
  now: Date,
  options: WakeOptions = {},
): Promise<WakeResult | null> {
  let result: WakeResult;
  try {
    result = await wakeOrchestration(db, slug, cause, now, options);
    if (result.stepId !== null) {
      logger.info('orchestration step enqueued', { slug, jobId: result.stepId, cause });
    }
  } catch (error: unknown) {
    logger.error('orchestration wake failed', {
      slug,
      cause,
      error: errorFieldsOf(error),
    });
    return null;
  }
  if (result.waiting !== undefined && result.reason !== null) {
    await noteRunWaiting(db, logger, {
      slug,
      runId: result.waiting.runId,
      step: result.waiting.step,
      reason: result.reason,
      at: now.toISOString(),
    });
  }
  return result;
}

/**
 * The chat's `run.waiting` notice (#1553 slice 5a), a statement of its own after the wake (S3): the wake has decided
 * and nothing it wrote may depend on this line, so a failure is logged by the error's name and goes no further. A
 * repeated wake of the same wait writes nothing: the notice is keyed by the run's step.
 */
async function noteRunWaiting(db: D1Database, logger: Logger, notice: RunWaitingNotice): Promise<void> {
  try {
    await new ChatNoticesRepo(db).recordRunWaiting(notice);
  } catch (error: unknown) {
    logger.error('chat notice not written', {
      slug: notice.slug,
      kind: 'run.waiting',
      errorName: error instanceof Error ? error.name : 'non-error',
    });
  }
}
