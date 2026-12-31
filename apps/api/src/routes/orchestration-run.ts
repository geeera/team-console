import {
  RUN_HISTORY_MAX,
  RUN_STEP_CHILDREN_MAX,
  type OrchestrationDto,
  type OrchestrationPastRunDto,
  type OrchestrationRunHistoryDto,
  type OrchestrationRunChildDto,
  type OrchestrationRunDto,
  type JobHeldDto,
  type OrchestrationRunStepDto,
} from '@shared/contracts';
import { OrchestrationRepo, TeamStateRepo, type JobRecord } from '@worker/db';
import { stepNextOf, stepTailOf, waitReasonOf } from '@worker/orchestration';
import { chatTeamPauserOf } from '../chat/chat-wake';
import { heldOfJobs } from '../jobs/job-held';
import { jobDtoOf } from './jobs';

/**
 * Who reads the run (#1326, #1407): `isOwner` decides what of a hold they see (`heldOfJobs`), `costVisible` whether the
 * jobs carry what they cost (`jobDtoOf`).
 */
export interface RunReader {
  readonly isOwner: boolean;
  readonly costVisible: boolean;
}

const IDLE: OrchestrationDto = {
  runId: null,
  steps: 0,
  state: 'idle',
  liveStepId: null,
  children: { queued: 0, running: 0, finished: 0, failed: 0 },
  waitReason: null,
};

/**
 * The run as D1 holds it now: idle, waiting for the owner (nothing live and a wait reason), or running; with the
 * team's pause from the same row (#1553 slice 3), so a chat card binds exactly the instant a resume compares.
 */
export async function orchestrationDtoOf(db: D1Database, slug: string): Promise<OrchestrationDto> {
  const run = await new TeamStateRepo(db).orchestrationOf(slug);
  const pause = { pausedAt: run.pausedAt, pausedBy: chatTeamPauserOf(run.pausedBy) };
  if (run.runId === null) {
    return { ...IDLE, ...pause };
  }
  const repo = new OrchestrationRepo(db);
  const [live, steps, children] = await Promise.all([
    repo.liveOfRun(slug, run.runId),
    repo.lastStepsOf(slug, run.runId, 2),
    repo.childCountsOf(slug, run.runId),
  ]);
  // The wake's own reading of the tail (#1035), so GET, Needs you and the wake never disagree.
  const isStopping = run.stoppingAt !== null;
  const waitReason =
    live.length === 0 && !isStopping ? waitReasonOf(await stepTailOf(db, slug, steps, new Date())) : null;
  return {
    runId: run.runId,
    steps: run.steps,
    state: isStopping ? 'stopping' : waitReason === null ? 'running' : 'waiting-owner',
    liveStepId: live.find((job) => job.kind === 'orchestrate')?.id ?? null,
    children,
    waitReason,
    ...pause,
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
 * the run as the view counts them. `held` carries the hold of the queued ones as the reader may see it (#1326).
 */
export function runStepsOf(
  steps: readonly JobRecord[],
  children: readonly JobRecord[],
  links: ReadonlyMap<string, number>,
  costVisible: boolean,
  held: ReadonlyMap<string, JobHeldDto | null> = new Map(),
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
      job: jobDtoOf(step, { costVisible, held: held.get(step.id) }),
      next: step.state === 'finished' ? stepNextOf(step.result) : null,
      children: own.slice(0, RUN_STEP_CHILDREN_MAX).map((child): OrchestrationRunChildDto => ({
        job: jobDtoOf(child, { costVisible, held: held.get(child.id) }),
        prNumber: prNumberOf(child, links),
      })),
      moreChildren: own.length > RUN_STEP_CHILDREN_MAX,
    });
  }
  return answered;
}

/** The run the run view shows without `?run=`: the one on now, else the last one; `null` before any. */
async function latestRunIdOf(db: D1Database, slug: string): Promise<string | null> {
  const teamState = new TeamStateRepo(db);
  const [run, last] = await Promise.all([teamState.orchestrationOf(slug), teamState.lastRunOf(slug)]);
  return run.runId ?? last?.runId ?? null;
}

/**
 * A run's steps newest first, each with its children and their pull requests: three reads for the whole run, and the
 * hold reads of `heldOfJobs` when a job of it is queued (#1326).
 */
async function storyOf(
  db: D1Database,
  slug: string,
  runId: string,
  reader: RunReader,
): Promise<{ readonly records: JobRecord[]; readonly steps: OrchestrationRunStepDto[] }> {
  const repo = new OrchestrationRepo(db);
  const records = await repo.stepsOfRun(slug, runId);
  const children = await repo.childrenOfSteps(
    slug,
    records.map((step) => step.id),
    RUN_STEP_CHILDREN_MAX,
  );
  const [links, held] = await Promise.all([
    repo.linkedPullRequestsOf(
      slug,
      children.filter((child) => child.kind === 'task').map((child) => child.id),
    ),
    heldOfJobs(db, slug, [...records, ...children], reader.isOwner, new Date()),
  ]);
  return { records, steps: runStepsOf(records, children, links, reader.costVisible, held) };
}

/** `GET …/orchestration/runs` (#1242): the project's latest runs, newest first. Three reads. */
export async function runHistoryDtoOf(db: D1Database, slug: string): Promise<OrchestrationRunHistoryDto> {
  const [latest, runs] = await Promise.all([
    latestRunIdOf(db, slug),
    new OrchestrationRepo(db).runHistoryOf(slug, RUN_HISTORY_MAX),
  ]);
  return { runs: runs.map((run) => ({ ...run, isLatest: run.runId === latest })) };
}

/**
 * `GET …/orchestration/runs/:run` (#1242): one run of the project, read-only; `null` when the project has no step of
 * that run (another project's run is as unknown as a made-up id). At most eight reads, and the hold reads (#1326).
 */
export async function pastRunDtoOf(
  db: D1Database,
  slug: string,
  runId: string,
  reader: RunReader,
): Promise<OrchestrationPastRunDto | null> {
  const repo = new OrchestrationRepo(db);
  const story = await storyOf(db, slug, runId, reader);
  if (story.records.length === 0) {
    return null;
  }
  const teamState = new TeamStateRepo(db);
  const [run, last, updatedAt, children] = await Promise.all([
    teamState.orchestrationOf(slug),
    teamState.lastRunOf(slug),
    repo.lastMovedAtOf(slug, runId),
    repo.childTallyOf(slug, runId),
  ]);
  const isLive = run.runId === runId;
  return {
    runId,
    isLatest: (run.runId ?? last?.runId ?? null) === runId,
    startedAt: story.records.at(-1)?.createdAt ?? null,
    updatedAt,
    steps: story.steps,
    children,
    ending: !isLive && last?.runId === runId ? { reason: last.reason, endedAt: last.endedAt } : null,
  };
}

/**
 * `GET …/orchestration/run` (#1036): the run on now, or while idle the last one, as one story. Seven reads at most
 * (the run, the last-run record, steps, children, the newest move, pr links, the last run's tally), never one per step,
 * plus the hold reads while a job of it is queued (#1326); `reader` decides what of a hold and of cost it sees.
 */
export async function orchestrationRunDtoOf(
  db: D1Database,
  slug: string,
  reader: RunReader,
): Promise<OrchestrationRunDto> {
  const repo = new OrchestrationRepo(db);
  const [orchestration, lastRecord] = await Promise.all([
    orchestrationDtoOf(db, slug),
    new TeamStateRepo(db).lastRunOf(slug),
  ]);
  const shownRunId = orchestration.runId ?? lastRecord?.runId ?? null;
  const [story, updatedAt, tally] = await Promise.all([
    shownRunId === null ? Promise.resolve({ records: [], steps: [] }) : storyOf(db, slug, shownRunId, reader),
    shownRunId === null ? Promise.resolve(null) : repo.lastMovedAtOf(slug, shownRunId),
    lastRecord === null ? Promise.resolve(null) : repo.childTallyOf(slug, lastRecord.runId),
  ]);
  return {
    orchestration,
    startedAt: story.records.at(-1)?.createdAt ?? null,
    updatedAt,
    steps: story.steps,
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
