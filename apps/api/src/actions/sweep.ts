import { ACTIONS_NO_SHOW, ACTIONS_NO_SHOW_MINUTES } from '@shared/contracts';
import type { Logger } from '@worker/core';
import { AccountNoticesRepo, EnrolmentIntentsRepo, JobsRepo, TeamStateRepo } from '@worker/db';
import { pushNoticeDigests } from '@worker/notices';
import type { ApiEnv } from '../env';
import type { ApiGitHub } from '../github';
import { noticeSweepDepsOf, type NoticePushOptions } from '../notices/notice-deps';
import { dispatchAdmittedActionsJobs } from './dispatch';

/**
 * The most runs one sweep starts: each dispatch costs up to four GitHub subrequests (repository read, token mint,
 * `workflow_dispatch`, token revoke), and a Cron invocation has 50 on the free plan. The rest wait for the next sweep.
 */
export const SWEEP_DISPATCH_MAX = 8;

/**
 * The queue's Cron sweep (#670; `triggers.crons` in wrangler.jsonc, every 5 minutes). An Actions-only account has no
 * runner polling the claim route, which is where lapsed leases were swept until now, so the sweep runs them here too:
 * lapsed leases first (an Actions job is lost on its first lapse and its ephemeral identity revoked), then every
 * Actions job no run exchanged a token for within `ACTIONS_NO_SHOW_MINUTES` of its dispatch fails as `actions-no-show`,
 * and last the Actions jobs held back undispatched (#716: a role at `max_parallel`, a pause, the budget) are
 * dispatched once the exchange would admit them, so a freed slot is never left idle for want of a finish.
 */
export async function sweepQueue(env: ApiEnv, now: Date, logger: Logger, github: ApiGitHub): Promise<void> {
  const at = now.toISOString();
  const jobs = new JobsRepo(env.DB);
  const lapsed = await jobs.requeueLapsed(at);
  const teamState = new TeamStateRepo(env.DB);
  for (const lost of lapsed.lost) {
    await teamState.recordOutcome(lost.projectSlug, 'failed', at);
  }
  const noShows = await jobs.failActionsNoShows(at, ACTIONS_NO_SHOW_MINUTES, ACTIONS_NO_SHOW);
  const dispatched = await dispatchAdmittedActionsJobs(
    { env, github, logger, now: () => now },
    { projectSlug: null, limit: SWEEP_DISPATCH_MAX },
  );
  if (lapsed.requeued.length + lapsed.lost.length + noShows.length + dispatched > 0) {
    logger.info('queue swept', {
      requeued: lapsed.requeued.length,
      lost: lapsed.lost.length,
      noShows: noShows.length,
      dispatched,
    });
  }
}

/**
 * The most enrolment intents one sweep deletes (#821). A creation keeps its own account's rows few and three live
 * intents at once is the cap, so this only bounds the statement; whatever is left goes in the next sweep.
 */
export const SWEEP_INTENTS_MAX = 500;

/**
 * The retention sweep of `runner_enrolment_requests` (#821): rows a day past their last use go, with the binder's
 * host, country, key and fingerprint. Runs beside the queue's sweep on the same Cron.
 */
export async function sweepEnrolmentIntents(env: ApiEnv, now: Date, logger: Logger): Promise<void> {
  const deleted = await new EnrolmentIntentsRepo(env.DB).deleteRetired(now.toISOString(), SWEEP_INTENTS_MAX);
  if (deleted > 0) {
    logger.info('enrolment intents swept', { deleted });
  }
}

/**
 * The most notices one sweep deletes (#793). A notice is one row per project event per account, so this only bounds
 * the statement; whatever is left goes in the next sweep.
 */
export const SWEEP_NOTICES_MAX = 500;

/**
 * The retention sweep of `account_notices` (#793, architect note "Retention"): notices older than
 * `ACCOUNT_NOTICE_RETENTION_DAYS` go, with their read marks (the 0050 trigger). The audit row each one pointed at stays.
 * Runs beside the other sweeps on the same Cron.
 */
export async function sweepAccountNotices(env: ApiEnv, now: Date, logger: Logger): Promise<void> {
  const deleted = await new AccountNoticesRepo(env.DB).prune(now.toISOString(), SWEEP_NOTICES_MAX);
  if (deleted > 0) {
    logger.info('account notices swept', { deleted });
  }
}

/**
 * The digest half of the notice push cap (#793, decision 6a): once an account's hour has closed with more notices than
 * the cap let through, its owners get one push naming the count. `pushNoticeDigests` takes each digest once and bounds
 * the sweep; a digest whose push fails is not retried (decision 7a). Runs beside the other sweeps on the same Cron.
 */
export async function sweepNoticeDigests(
  env: ApiEnv,
  now: Date,
  logger: Logger,
  push: NoticePushOptions = {},
): Promise<void> {
  const sent = await pushNoticeDigests(
    noticeSweepDepsOf(env, logger, { pushNow: () => now.getTime(), ...push }),
  );
  if (sent > 0) {
    logger.info('account notice digests sent', { sent });
  }
}

/**
 * One sweep of the Cron, run on its own: a failure is logged under `failure` with the error's name (never its
 * message, which may carry SQL or a value) and rethrown, so the invocation is marked failed and the other sweeps of
 * the same Cron still run.
 */
export async function runLoggedSweep(
  logger: Logger,
  failure: string,
  sweep: () => Promise<void>,
): Promise<void> {
  try {
    await sweep();
  } catch (error: unknown) {
    logger.error(failure, { error: error instanceof Error ? error.name : 'unknown' });
    throw error;
  }
}
