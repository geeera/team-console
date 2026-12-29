import { errorFieldsOf, type Logger } from '@worker/core';
import { ReviewJobsRepo } from '@worker/db';
import { wakeAfter } from './orchestration-wake';

/**
 * Cancels the project's reviews whose pull request moved to another head or base (#1567), then wakes the run, which
 * asks for new ones. Called after every write of `pull_requests` and before a review request. The write has committed,
 * so a failure is logged, never thrown: a review left running cannot record its verdict (the INSERT judges the same
 * head and base), and the next call finds the same rows. Returns how many were cancelled.
 */
export async function cancelMovedReviews(
  db: D1Database,
  logger: Logger,
  slug: string,
  now: Date,
): Promise<number> {
  const reviews = new ReviewJobsRepo(db);
  const at = now.toISOString();
  let cancelled = 0;
  try {
    for (const job of await reviews.moved(slug)) {
      const isCancelled = await reviews.cancelMoved(slug, job.id, at, {
        accountId: job.accountId,
        at,
        actorKind: 'system',
        actor: 'reviews',
        kind: 'job.cancelled',
        target: job.id,
        // Ids and enums only, as every audit row.
        details: { slug, kind: job.kind, role: job.role, state: job.state, reason: 'review-target-moved' },
        ipCountry: null,
      });
      if (isCancelled) {
        cancelled += 1;
        logger.info('review cancelled', { slug, jobId: job.id, reason: 'review-target-moved' });
      }
    }
  } catch (error: unknown) {
    logger.error('moved reviews not cancelled', { slug, error: errorFieldsOf(error) });
  }
  if (cancelled > 0) {
    await wakeAfter(db, logger, slug, 'cancel', now);
  }
  return cancelled;
}
