import { KIND_NOT_RUN } from '@shared/contracts';
import { newUlid } from '@worker/core';
import {
  JobsRepo,
  NO_WRAP,
  OrchestrationRepo,
  RunnerRefusedKindsRepo,
  type BatchWrap,
  currentResolvedViewOf,
  roleEnqueueLimitsOf,
  type NewAuditEvent,
  type NewJob,
  type StartOutcome,
} from '@worker/db';
import { dispatchActionsJob, type DispatchDeps } from '../actions/dispatch';
import { orchestratorDedupeKeyOf } from '@worker/orchestration';

export interface StartRunInput {
  readonly deps: DispatchDeps;
  readonly project: { readonly slug: string; readonly accountId: string };
  /** `system:orchestration` for the owner's Start, `schedule:<slug>` for a scheduled fire (#1037). */
  readonly requestedBy: string;
  readonly now: Date;
  /** The audit row of the run's start and of its first step, by whoever asked for it. */
  readonly auditOf: (
    at: string,
    kind: NewAuditEvent['kind'],
    target: string,
    details: Readonly<Record<string, unknown>>,
  ) => NewAuditEvent;
  /** Recorded on `orchestration.started`, so the audit trail tells a scheduled start from the owner's. */
  readonly via: 'owner' | 'schedule';
  /**
   * Statements to land in the start's own batch (#1553 slice 3: the owner's chat message and its receipt), given the
   * run and its first step; a failing one rolls the start back too.
   */
  readonly wrapOf?: (ids: { readonly runId: string; readonly stepId: string }) => BatchWrap;
}

export interface StartRunResult {
  /** `kind-not-run` (#1734): no connected runner runs a team's steps, so nothing was written. */
  readonly outcome: StartOutcome | typeof KIND_NOT_RUN;
  readonly runId: string;
  readonly stepId: string;
}

/**
 * The start of a console run (ADR 0010), shared by the owner's Start and a scheduled fire (#1037), so both take the
 * same lock, first step and admission: the run lock and the step in one batch (`OrchestrationRepo.start`), then an
 * Actions project's step dispatched at once, as Run now's is (#670). The pause, the cut-over and the request body are
 * the callers' to judge first.
 */
export async function startOrchestrationRun(input: StartRunInput): Promise<StartRunResult> {
  const { deps, project, now } = input;
  const at = now.toISOString();
  const runId = newUlid(now.getTime());
  const stepId = newUlid(now.getTime());
  if (await new RunnerRefusedKindsRepo(deps.env.DB).isBlocked(project.slug, 'orchestrate', at)) {
    return { outcome: KIND_NOT_RUN, runId, stepId };
  }
  const step: NewJob = {
    id: stepId,
    accountId: project.accountId,
    projectSlug: project.slug,
    kind: 'orchestrate',
    role: 'orchestrator',
    payload: { items: [], run: runId, step: 1 },
    priority: 1,
    requestedBy: input.requestedBy,
    dedupeKey: orchestratorDedupeKeyOf(project.slug),
    needsLocal: false,
    // The orchestrator is never off (NEVER_OFF_ROLES); its `max_minutes` bounds every step.
    maxMinutes: roleEnqueueLimitsOf(
      await currentResolvedViewOf(deps.env.DB, project.slug),
      'orchestrator',
      null,
    ).maxMinutes,
    at,
  };
  const outcome = await new OrchestrationRepo(deps.env.DB).start(
    project.slug,
    runId,
    step,
    input.auditOf(at, 'orchestration.started', project.slug, {
      run: runId,
      step: stepId,
      ...(input.via === 'schedule' ? { via: 'schedule' } : {}),
    }),
    input.auditOf(at, 'job.dispatched', stepId, {
      kind: 'orchestrate',
      role: 'orchestrator',
      run: runId,
      step: 1,
      slug: project.slug,
    }),
    input.wrapOf?.({ runId, stepId }) ?? NO_WRAP,
  );
  if (outcome === 'started') {
    deps.logger.info('orchestration started', { slug: project.slug, runId, jobId: stepId, via: input.via });
    const queued = await new JobsRepo(deps.env.DB).findInProject(project.slug, stepId);
    // #670: an Actions project's step is dispatched now; a failed call leaves it `failed`.
    if (queued?.dispatch === 'actions') {
      await dispatchActionsJob(deps, queued.id);
    }
  }
  return { outcome, runId, stepId };
}
