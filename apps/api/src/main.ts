import { createLogger } from '@worker/core';
import { sweepAttachments } from './attachments/sweep';
import {
  runLoggedSweep,
  sweepAccountNotices,
  sweepEnrolmentIntents,
  sweepLimitReadings,
  sweepNoticeDigests,
  sweepQueue,
} from './actions/sweep';
import { createApiApp } from './app';
import type { ApiEnv } from './env';
import { ApiGitHub } from './github';
import { sweepDecisionLog } from './decision-log/sweep';
import { sweepSchedules } from './jobs/schedule-sweep';

// One per isolate, shared by the app and the Cron sweep's dispatches (#716), so both reuse its caches.
const github = new ApiGitHub();
const app = createApiApp({ github });

export default {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
  // The Cron Trigger (#670): the queue's sweep, the enrolment intents' retention (#821), the account notices'
  // retention and their push digests (#793), the scheduled starts of console runs (#1037), each on its own so one failing does not hold the others. A failure is
  // logged, never left as an unhandled rejection.
  scheduled: (controller, env, ctx) => {
    const logger = createLogger({ service: 'api', component: 'cron' });
    const now = new Date(controller.scheduledTime);
    ctx.waitUntil(runLoggedSweep(logger, 'queue sweep failed', () => sweepQueue(env, now, logger, github)));
    ctx.waitUntil(
      runLoggedSweep(logger, 'enrolment intent sweep failed', () => sweepEnrolmentIntents(env, now, logger)),
    );
    ctx.waitUntil(
      runLoggedSweep(logger, 'account notice sweep failed', () => sweepAccountNotices(env, now, logger)),
    );
    // #1037: the scheduled starts of console runs.
    ctx.waitUntil(
      runLoggedSweep(logger, 'schedule sweep failed', async () => {
        await sweepSchedules({ env, github, logger }, now);
      }),
    );
    ctx.waitUntil(
      runLoggedSweep(logger, 'account notice digest sweep failed', () =>
        sweepNoticeDigests(env, now, logger),
      ),
    );
    // #1326: the usage-window readings' retention, once an hour.
    ctx.waitUntil(
      runLoggedSweep(logger, 'limit reading sweep failed', () => sweepLimitReadings(env, now, logger)),
    );
    // #1555: the files' purge outbox every tick; abandoned and expired files once an hour.
    ctx.waitUntil(
      runLoggedSweep(logger, 'attachment sweep failed', () => sweepAttachments(env, now, logger)),
    );
    // #1327: the decision log's backfills and the one-time GitHub import's ticks (never a deletion).
    ctx.waitUntil(
      runLoggedSweep(logger, 'decision log sweep failed', () => sweepDecisionLog(env, now, logger, github)),
    );
  },
} satisfies ExportedHandler<ApiEnv>;
