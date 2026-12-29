import { isReviewTargetDto, type ReviewTargetDto } from '@shared/contracts';
import { JobsRepo } from '@worker/db';
import type { Identity } from '../auth/auth.types';

/** A running `review` job as the caller's own token names it, with what the console bound it to. */
export interface RunningReview {
  readonly jobId: string;
  readonly runnerId: string;
  readonly tokenHash: string;
  readonly target: ReviewTargetDto;
  /** The console's own word in the payload, never the job's or the runner's (`JobDto.review` omits it). */
  readonly baseRef: string;
}

/**
 * The review the identity's token belongs to, when it is running on the runner that claimed it and is about pull
 * request `number` in the token's role; `null` for anything else, without saying what differs.
 */
export async function runningReviewOf(
  db: D1Database,
  slug: string,
  identity: Identity,
  number: number,
): Promise<RunningReview | null> {
  if (
    identity.kind !== 'job' ||
    identity.source !== 'token' ||
    identity.runnerId === undefined ||
    identity.tokenHash === undefined
  ) {
    return null;
  }
  const job = await new JobsRepo(db).findInProject(slug, identity.jobId);
  const review = job?.payload ?? null;
  const baseRef = review?.['base_ref'];
  const target =
    review === null ? null : { pr: review['pr'], head_sha: review['head_sha'], role: review['role'] };
  if (
    job === null ||
    job.kind !== 'review' ||
    job.state !== 'running' ||
    job.runnerId !== identity.runnerId ||
    !isReviewTargetDto(target) ||
    typeof baseRef !== 'string' ||
    target.pr !== number ||
    target.role !== identity.role
  ) {
    return null;
  }
  return { jobId: job.id, runnerId: identity.runnerId, tokenHash: identity.tokenHash, target, baseRef };
}
