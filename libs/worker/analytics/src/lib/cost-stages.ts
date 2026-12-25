import { isReviewJobRole, type CostStage } from '@shared/contracts';

const STAGE_OF_REVIEW = { qa: 'qa', reviewer: 'review', security: 'security' } as const;

/** What a stage is judged from: analytics' jobs and a task's rows both carry it. */
export interface StagedJob {
  readonly id: string;
  readonly kind: string;
  readonly role: string;
  readonly createdAt: string;
  readonly pr: number | null;
  readonly headSha: string | null;
}

/**
 * Each job's stage (#1562 UX §2). A gate role's checks of the first head it judged are that gate's own cost, a retry of a
 * lost one included; a check of any later head exists because the pull request came back, so it is rework.
 */
export function costStagesOf(jobs: readonly StagedJob[]): ReadonlyMap<string, CostStage> {
  const firstHeads = new Map<string, string | null>();
  const stages = new Map<string, CostStage>();
  const oldestFirst = [...jobs].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
  for (const job of oldestFirst) {
    if (job.kind === 'review' && isReviewJobRole(job.role)) {
      const gate = `${job.role}#${String(job.pr)}`;
      const first = firstHeads.get(gate);
      if (first === undefined) {
        firstHeads.set(gate, job.headSha);
      }
      stages.set(job.id, first === undefined || first === job.headSha ? STAGE_OF_REVIEW[job.role] : 'rework');
    } else if (job.kind === 'task') {
      stages.set(job.id, job.pr === null ? 'dev' : 'rework');
    } else {
      stages.set(job.id, 'other');
    }
  }
  return stages;
}
