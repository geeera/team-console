import {
  RUN_STEP_CHILDREN_MAX,
  type OrchestrationDto,
  type OrchestrationRunChildDto,
  type OrchestrationRunDto,
  type OrchestrationRunStepDto,
} from '@shared/contracts';
import { OrchestrationRepo, TeamStateRepo, type JobRecord } from '@worker/db';
import { stepNextOf, stepOutcomeOf, waitReasonOf } from '../jobs/orchestration-wake';
import { jobDtoOf } from './jobs';

const IDLE: OrchestrationDto = {
  runId: null,
  steps: 0,
  state: 'idle',
  liveStepId: null,
  children: { queued: 0, running: 0, finished: 0, failed: 0 },
  waitReason: null,
};

/** The run as D1 holds it now: idle, waiting for the owner (nothing live and a wait reason), or running. */
export async function orchestrationDtoOf(db: D1Database, slug: string): Promise<OrchestrationDto> {
  const run = await new TeamStateRepo(db).orchestrationOf(slug);
  if (run.runId === null) {
    return IDLE;
  }
  const repo = new OrchestrationRepo(db);
  const [live, steps, children] = await Promise.all([
    repo.liveOfRun(slug, run.runId),
    repo.lastStepsOf(slug, run.runId, 2),
    repo.childCountsOf(slug, run.runId),
  ]);
  // The wake's own reading of the tail (#1035), so GET, Needs you and the wake never disagree.
  const isStopping = run.stoppingAt !== null;
  const waitReason = live.length === 0 && !isStopping ? waitReasonOf(steps.map(stepOutcomeOf)) : null;
  return {
    runId: run.runId,
    steps: run.steps,
    state: isStopping ? 'stopping' : waitReason === null ? 'running' : 'waiting-owner',
    liveStepId: live.find((job) => job.kind === 'orchestrate')?.id ?? null,
    children,
    waitReason,
  };
}

const isPullRequestNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;

/** A review's pull request, a rework task's `pr`, else the one the task linked itself; `null` when none is known. */
export function prNumberOf(job: JobRecord, links: ReadonlyMap<string, number>): number | null {
  const pr = job.payload['pr'];
  if (isPullRequestNumber(pr)) {
    return pr;
  }
  return job.kind === 'task' ? (links.get(job.id) ?? null) : null;
}

/**
 * The run's steps (newest first) with their children (oldest first, at most `RUN_STEP_CHILDREN_MAX` each; the read
 * hands one more to tell a step that has more). A step without a valid `payload.step` is left out: it is no step of
 * the run as the view counts them.
 */
export function runStepsOf(
  steps: readonly JobRecord[],
  children: readonly JobRecord[],
  links: ReadonlyMap<string, number>,
): OrchestrationRunStepDto[] {
  const byParent = new Map<string, JobRecord[]>();
  for (const child of children) {
    if (child.parentJobId === null || (child.kind !== 'task' && child.kind !== 'review')) {
      continue;
    }
    const siblings = byParent.get(child.parentJobId) ?? [];
    siblings.push(child);
    byParent.set(child.parentJobId, siblings);
  }
  const answered: OrchestrationRunStepDto[] = [];
  for (const step of steps) {
    const n = step.payload['step'];
    if (!isPullRequestNumber(n)) {
      continue;
    }
    const own = byParent.get(step.id) ?? [];
    answered.push({
      n,
      job: jobDtoOf(step),
      next: step.state === 'finished' ? stepNextOf(step.result) : null,
      children: own
        .slice(0, RUN_STEP_CHILDREN_MAX)
        .map((child): OrchestrationRunChildDto => ({
          job: jobDtoOf(child),
          prNumber: prNumberOf(child, links),
        })),
      moreChildren: own.length > RUN_STEP_CHILDREN_MAX,
    });
  }
  return answered;
}

/**
 * `GET …/orchestration/run` (#1036): the run on now, or while idle the last one, as one story. Seven reads at most
 * (the run, the last-run record, steps, children, the newest move, pr links, the last run's tally), never one per step.
 */
export async function orchestrationRunDtoOf(db: D1Database, slug: string): Promise<OrchestrationRunDto> {
  const repo = new OrchestrationRepo(db);
  const [orchestration, lastRecord] = await Promise.all([
    orchestrationDtoOf(db, slug),
    new TeamStateRepo(db).lastRunOf(slug),
  ]);
  const shownRunId = orchestration.runId ?? lastRecord?.runId ?? null;
  const [steps, updatedAt, tally] = await Promise.all([
    shownRunId === null ? Promise.resolve([]) : repo.stepsOfRun(slug, shownRunId),
    shownRunId === null ? Promise.resolve(null) : repo.lastMovedAtOf(slug, shownRunId),
    lastRecord === null ? Promise.resolve(null) : repo.childTallyOf(slug, lastRecord.runId),
  ]);
  const children = await repo.childrenOfSteps(
    slug,
    steps.map((step) => step.id),
    RUN_STEP_CHILDREN_MAX,
  );
  const links = await repo.linkedPullRequestsOf(
    slug,
    children.filter((child) => child.kind === 'task').map((child) => child.id),
  );
  return {
    orchestration,
    startedAt: steps.at(-1)?.createdAt ?? null,
    updatedAt,
    steps: runStepsOf(steps, children, links),
    lastRun:
      lastRecord === null || tally === null
        ? null
        : {
            runId: lastRecord.runId,
            reason: lastRecord.reason,
            endedAt: lastRecord.endedAt,
            steps: lastRecord.steps,
            children: tally,
          },
  };
}
