import type { JobHeldDto } from '@shared/contracts';
import { JobsRepo, RunnerLimitsRepo, RunnersRepo, type JobRecord } from '@worker/db';
import { heldForViewerOf, heldReasonsOf } from '@worker/read-models';

/**
 * The hold of each queued pull job of `jobs` (#1326 §4.3) as `reader` may see it: derived now from the claim's own terms
 * (`heldReasonsOf`), never stored. Jobs that are not queued pull jobs of `slug` get no entry. Nothing is read when no
 * job is queued; otherwise three reads (job terms, eligible runners, their readings) plus the account's policy when a
 * reading exists.
 */
export async function heldOfJobs(
  db: D1Database,
  slug: string,
  jobs: readonly JobRecord[],
  isOwner: boolean,
  now: Date,
): Promise<ReadonlyMap<string, JobHeldDto | null>> {
  const queued = jobs.filter(
    (job) => job.state === 'queued' && job.dispatch === 'pull' && job.projectSlug === slug,
  );
  const first = queued[0];
  if (first === undefined) {
    return new Map();
  }
  const nowIso = now.toISOString();
  const [facts, runners] = await Promise.all([
    new JobsRepo(db).heldJobFactsOf(
      slug,
      queued.map((job) => job.id),
      nowIso,
    ),
    new RunnersRepo(db).eligibleRunnersOf(slug, nowIso),
  ]);
  // The project's runners are its account's (the claim's account equality), so the policy read is that account's.
  const caps = await new RunnerLimitsRepo(db).capsOf(
    first.accountId,
    runners.map((runner) => runner.id),
    now,
  );
  const held = heldReasonsOf(
    facts,
    runners.map((runner) => ({ ...runner, cap: caps.get(runner.id) })),
  );
  return new Map([...held].map(([id, hold]) => [id, heldForViewerOf(hold, isOwner)]));
}
