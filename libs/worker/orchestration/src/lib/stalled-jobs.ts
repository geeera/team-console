import { JOB_KINDS, roleOfJobKind, type JobKind, type NeedsYouStalledJobDto } from '@shared/contracts';
import { OrchestrationRepo, type JobRecord } from '@worker/db';
import { orchestratorDedupeKeyOf, stallEscalationOf } from './orchestration-wake';

/**
 * The Needs-you row of a Run-now orchestrator job the runner's stall watcher escalated (#1320 S2, owner decision D4).
 * A console run's step already waits `next-missing` and has its own row; a `slot-*`, `burn` or `kickoff` job has no run
 * to wait, so without this row it would end silently. Server code over `jobs.result` only: nothing a model wrote.
 */

/** How long an escalated job stays on Needs you when nothing replaces it. */
export const STALLED_JOB_WINDOW_MS = 24 * 60 * 60_000;

/** The kinds Run now starts as the orchestrator; `orchestrate` is a console run's step and is not one. */
export const RUN_NOW_ORCHESTRATOR_KINDS: readonly JobKind[] = JOB_KINDS.filter(
  (kind) => kind !== 'orchestrate' && roleOfJobKind(kind, null) === 'orchestrator',
);

/** The row of one job, or `null` when it is not a Run-now orchestrator job that escalated within the window. */
export function stalledJobOf(
  job: Pick<JobRecord, 'id' | 'kind' | 'finishedAt' | 'result'>,
  now: Date,
): NeedsYouStalledJobDto | null {
  if (!RUN_NOW_ORCHESTRATOR_KINDS.includes(job.kind) || job.finishedAt === null) {
    return null;
  }
  const finishedAt = Date.parse(job.finishedAt);
  if (!Number.isFinite(finishedAt) || now.getTime() - finishedAt > STALLED_JOB_WINDOW_MS) {
    return null;
  }
  const stall = stallEscalationOf(job.result);
  return stall === null
    ? null
    : { jobId: job.id, kind: job.kind, nudges: stall.nudges, since: job.finishedAt };
}

/**
 * The rows of `slugs`, keyed by slug, from one D1 read: each project's newest job on `<slug>:orchestrator`. Only that
 * job can be the row, so a newer Run now or a console run's Start (which share the key) makes it disappear.
 */
export async function stalledJobsOf(
  db: D1Database,
  slugs: readonly string[],
  now: Date,
): Promise<Map<string, NeedsYouStalledJobDto>> {
  const rows = new Map<string, NeedsYouStalledJobDto>();
  const newest = await new OrchestrationRepo(db).newestOnDedupeKeysOf(
    slugs.map((slug) => ({ projectSlug: slug, dedupeKey: orchestratorDedupeKeyOf(slug) })),
  );
  for (const job of newest) {
    const row = stalledJobOf(job, now);
    if (row !== null) {
      rows.set(job.projectSlug, row);
    }
  }
  return rows;
}
