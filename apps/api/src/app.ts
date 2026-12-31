import { Hono } from 'hono';
import { createWorkerApp, markAssetResponse, problem, type LogSink, type WorkerHonoEnv } from '@worker/core';
import { accountReadLimitMiddleware } from './auth/account-read-limit.middleware';
import { authMiddleware } from './auth/auth.middleware';
import { csrfMiddleware } from './auth/csrf.middleware';
import { jobProjectDoor } from './auth/job-project-door';
import { readerIdMiddleware } from './auth/reader-id.middleware';
import { routeScopeMiddleware } from './auth/route-scope';
import { jobScopeMiddleware } from './auth/tracker-access.middleware';
import { createAccountRoutes } from './routes/accounts';
import { createAccountRunnerRoutes } from './routes/account-runners';
import { createAccountLimitsRoutes } from './routes/account-limits';
import { createAccountStopRoutes } from './routes/account-stop';
import {
  createAccountEnrolmentIntentRoutes,
  createRunnerEnrolmentIntentRoutes,
} from './routes/enrolment-intents';
import { createRunnerRoutes } from './routes/runner';
import { createAccountRunnerCheckRoutes, createRunnerCheckRoutes } from './routes/runner-checks';
import { createRunnerJobRoutes } from './routes/runner-jobs';
import { createRunnerPushTokenRoutes } from './routes/runner-push-tokens';
import { createRunnerReadTokenRoutes } from './routes/runner-read-tokens';
import { createRunnerPauseRoutes } from './routes/runner-pause';
import { createRunnerSelfRoutes } from './routes/runner-self';
import { createAccountRoleKeyRoutes, createRunnerKeyRoutes } from './routes/runner-keys';
import { createVerdictRoutes } from './routes/pr-verdicts';
import { createGateEvidenceRoutes } from './routes/gate-evidence';
import { createGateRoutes } from './routes/pr-gate';
import { createReviewInputRoutes } from './routes/pr-review-input';
import { createPullRequestSummaryRoutes } from './routes/pr-summary';
import { createRunnerOidcRoutes } from './routes/runner-oidc';
import { createAttachmentRoutes } from './routes/attachments';
import { createChatRoutes } from './routes/chat';
import { createChatActionRoutes } from './routes/chat-actions';
import { createJobRoutes } from './routes/jobs';
import { createOrchestrationRoutes } from './routes/orchestration';
import { createGoalRoutes } from './routes/goal';
import { createTeamGraphRoutes } from './routes/team-graph';
import { createScheduleRoutes } from './routes/schedule';
import { createProjectDispatchRoutes } from './routes/project-dispatch';
import { createActionsSetupRoutes } from './routes/actions-setup';
import { createTeamConfigRoutes } from './routes/team-config';
import type { ApiEnv } from './env';
import { ApiGitHub, mapGitHubError } from './github';
import { createAnswerRoutes } from './routes/answer';
import { createOwnerRequestRoutes } from './routes/owner-request';
import { createBatchAnswerRoutes } from './routes/batch-answer';
import { createGitHubConnectionRoutes } from './routes/github-connection';
import { createInstallationRepositoriesRoutes } from './routes/installation-repositories';
import { healthzRoutes } from './routes/healthz';
import { appIdentityRoutes } from './routes/app-identity';
import { designRendererRoutes } from './routes/design-renderer';
import { connectedOwnerSource, type OwnerConnectionSource } from './projects/owner-connection';
import { createProjectRegistryRoutes } from './routes/project-registry';
import { createProjectsRoutes } from './routes/projects';
import { createProjectReadModelRoutes } from './routes/project-read-models';
import { createArtifactRoutes } from './routes/artifacts';
import { createDesignRoutes } from './routes/designs';
import { createDesignRevisionRoutes } from './routes/design-revisions';
import { createNeedsYouRoutes } from './routes/needs-you';
import { createOverviewRoutes } from './routes/overview';
import { createAnalyticsRoutes, createProjectCostRoutes } from './routes/analytics';
import { createDecisionLogRoutes } from './routes/decision-log';
import { createDecisionImportRoutes } from './routes/decision-log-import';
import { createSprintCommandsRoutes } from './routes/sprint-commands';
import { createTeamCommandsRoutes } from './routes/team-commands';
import { createPushRoutes } from './routes/push';
import { createNoticeRoutes } from './routes/notices';
import { createNotificationsRoutes } from './routes/notifications';
import { createEnvironmentRoutes } from './routes/environment';
import { createTrackerAskRoutes } from './routes/tracker/asks';
import { createTrackerCommentRoutes } from './routes/tracker/comments';
import { createTrackerDecisionRoutes } from './routes/tracker/decisions';
import { createTrackerRequestRoutes } from './routes/tracker/requests';
import { createTrackerItemLinkRoutes } from './routes/tracker/item-links';
import { createTrackerPrLinkRoutes } from './routes/tracker/pr-links';
import { createTrackerItemRoutes } from './routes/tracker/items';
import { createTrackerLabelRoutes } from './routes/tracker/labels';
import { createTrackerSprintRoutes } from './routes/tracker/sprints';
import type { FetchLike } from '@worker/routines';
import { mapReadModelError } from './read-models/errors';
import { createPullRequestRoutes } from './routes/pull-requests';
import { mapVcsError } from '@worker/vcs';

export interface CreateApiAppOptions {
  readonly logSink?: LogSink;
  /** Per-isolate GitHub state; a test passes its own to script GitHub or to share caches between requests. */
  readonly github?: ApiGitHub;
  /** The connected owner account for the registry; defaults to the #59 connection. */
  readonly ownerConnection?: OwnerConnectionSource;
  /** The transport of "Run now" fires (#114); a test passes the fake routines API. */
  readonly routinesFetch?: FetchLike;
  readonly routinesDeadlineMs?: number;
  /** The transport of web pushes (#11); a test passes the fake push service. */
  readonly pushFetch?: FetchLike;
  /** Milliseconds since the epoch for the push routes; a seam for the test-push interval. */
  readonly pushNow?: () => number;
}

function isApiPath(path: string): boolean {
  return path === '/api' || path.startsWith('/api/');
}

/**
 * The `api` Worker. `run_worker_first: ["/api", "/api/*"]` means only API paths normally reach it; should anything
 * else arrive, it is handed to the assets binding so the SPA fallback is never answered with a JSON 404 —
 * and an unknown `/api/*` path is never answered with the SPA.
 */
export function createApiApp(options: CreateApiAppOptions = {}): Hono<WorkerHonoEnv<ApiEnv>> {
  const app = createWorkerApp<ApiEnv>({
    service: 'api',
    notFound: async (c) =>
      isApiPath(c.req.path)
        ? problem(c, { type: 'not-found', title: 'Not Found', status: 404 })
        : // The SPA fallback: the assets binding's own `_headers` governs it, not this Worker's security headers.
          markAssetResponse(await c.env.ASSETS.fetch(c.req.raw)),
    mapError: (error) => mapGitHubError(error) ?? mapVcsError(error) ?? mapReadModelError(error),
    noStore: true,
    ...(options.logSink === undefined ? {} : { logSink: options.logSink }),
  });
  const github = options.github ?? new ApiGitHub();
  const owners = options.ownerConnection ?? connectedOwnerSource(github);

  // The manifest and the icons index.html links to, per ENVIRONMENT (#237); outside /api, so no auth middleware —
  // Access in front of the whole origin still covers them.
  app.route('/', appIdentityRoutes);
  // The design renderer's sandboxed page (#780 S3), with its own CSP; Access covers it like the shell.
  app.route('/', designRendererRoutes);

  // #1616: a job's project calls under the runner's path. Before the seam, since it answers every request itself: it
  // authenticates the job, then sends the canonical `/projects/<slug>/…` request through this same app and its seam.
  app.use(
    '/api/v1/runner/jobs/:id/project/*',
    jobProjectDoor((request, env, ctx) => app.fetch(request, env, ctx)),
  );

  // The only auth seam, mounted once before every router; the route-inventory test in auth.middleware.spec.ts
  // proves every /api route sits behind it. Hono's '/api/*' also matches '/api' itself. A job identity goes no
  // further than the tracker's matrix routes (#444). Then the deny-by-default scope inventory (#466,
  // `route-scope.spec.ts`): a route it does not list is unreachable.
  app.use(
    '/api/*',
    authMiddleware,
    readerIdMiddleware,
    jobScopeMiddleware,
    routeScopeMiddleware,
    csrfMiddleware,
  );
  // Per-identity reads of the account routes (#879); after the inventory, so an unscoped path is never counted.
  // Hono's '/accounts/*' also matches '/accounts' itself.
  app.use('/api/v1/accounts/*', accountReadLimitMiddleware);

  // The push seams of the routes that notify account owners (#793) and of `/push` itself.
  const pushOptions = {
    ...(options.pushFetch === undefined ? {} : { pushFetch: options.pushFetch }),
    ...(options.pushNow === undefined ? {} : { pushNow: options.pushNow }),
  };

  const v1 = new Hono<WorkerHonoEnv<ApiEnv>>();
  v1.route('/healthz', healthzRoutes);
  v1.route('/projects', createProjectRegistryRoutes(github, owners, pushOptions));
  v1.route('/projects', createProjectsRoutes(github));
  v1.route('/projects', createProjectReadModelRoutes(github));
  v1.route('/projects', createArtifactRoutes(github));
  // Before the design reads: `…/designs/:issue/revisions` is no `:sha/file` path, but the revisions own their rows.
  v1.route('/projects', createDesignRevisionRoutes(github));
  v1.route('/projects', createDesignRoutes(github));
  v1.route('/needs-you', createNeedsYouRoutes(github));
  v1.route('/overview', createOverviewRoutes(github));
  v1.route('/analytics', createAnalyticsRoutes(github));
  // #1327 S2: the decision log across the caller's projects, visibility per account.
  v1.route('/decisions', createDecisionLogRoutes());
  // #1327 S4: the owner's one-time import of answer comments from GitHub; the Cron advances it.
  v1.route('/projects', createDecisionImportRoutes());
  // #1326 S2: what a task or a run cost, the account owner's.
  v1.route('/projects', createProjectCostRoutes());
  v1.route('/projects', createAnswerRoutes(github));
  v1.route('/projects', createBatchAnswerRoutes(github));
  v1.route(
    '/projects',
    createTeamCommandsRoutes(github, {
      ...(options.routinesFetch === undefined ? {} : { routinesFetch: options.routinesFetch }),
      ...(options.routinesDeadlineMs === undefined ? {} : { routinesDeadlineMs: options.routinesDeadlineMs }),
      ...(options.ownerConnection === undefined ? {} : { ownerConnection: options.ownerConnection }),
    }),
  );
  v1.route('/projects', createNotificationsRoutes(github));
  v1.route('/projects', createSprintCommandsRoutes(github));
  v1.route('/projects', createOwnerRequestRoutes(github));
  // The console's own tracker (#410, #434, ADR 0006): D1 only, except project.yml's freeze length for a move into a
  // sprint near its demo (#556). Every route passes its row of the route matrix (`auth/tracker-matrix.ts`); a job
  // identity exists only under the local bypass until Phase 2.
  v1.route('/projects', createTrackerItemRoutes(github));
  v1.route('/projects', createTrackerCommentRoutes());
  v1.route('/projects', createAttachmentRoutes());
  v1.route('/projects', createTrackerSprintRoutes());
  v1.route('/projects', createTrackerLabelRoutes());
  v1.route('/projects', createTrackerAskRoutes());
  v1.route('/projects', createTrackerDecisionRoutes());
  v1.route('/projects', createTrackerRequestRoutes());
  // A new link is checked on the provider (#529): the one tracker write that reads GitHub, through the VCS adapter.
  v1.route('/projects', createTrackerPrLinkRoutes(github, owners));
  v1.route('/projects', createTrackerItemLinkRoutes());
  // Pull requests (#463): D1's mirror behind the same matrix; `?fresh=1` reads GitHub through the VCS adapter.
  v1.route('/projects', createPullRequestRoutes(github, owners));
  // #1102 (2-C): a review job's signed verdict on a pull request's head.
  v1.route('/projects', createVerdictRoutes());
  // #1103 (2-C): the console's merge gate over verdict rows, and the owner's switch of which gate decides.
  v1.route('/projects', createGateRoutes(github, owners));
  v1.route('/projects', createGateEvidenceRoutes(github, owners));
  v1.route('/projects', createPullRequestSummaryRoutes(github, owners));
  // #1567: what a review job reads of its own pull request.
  v1.route('/projects', createReviewInputRoutes(github, owners));
  // Before the connection routes: their owner-only `use('*')` would otherwise also guard this read (#194), which
  // the service identity may make on dev/stage like every other read (installation-repositories.spec.ts proves it).
  v1.route('/github', createInstallationRepositoriesRoutes(github, owners));
  v1.route('/github', createGitHubConnectionRoutes(github));
  v1.route(
    '/push',
    createPushRoutes({
      ...(pushOptions.pushFetch === undefined ? {} : { fetch: pushOptions.pushFetch }),
      ...(pushOptions.pushNow === undefined ? {} : { now: pushOptions.pushNow }),
    }),
  );
  // The owner's notice inbox (#793 slice 4): the accounts the identity owns, the user's own read marks.
  v1.route(
    '/notices',
    createNoticeRoutes(pushOptions.pushNow === undefined ? {} : { now: pushOptions.pushNow }),
  );
  v1.route('/environment', createEnvironmentRoutes());
  // The account's own settings, members and audit (ADR 0008 decision 5, T-2): owner-of-account only.
  v1.route('/accounts', createAccountRoutes());
  // Runners of the account (#467, ADR 0008 row 2-A): enrolment codes, list, allowed projects, revoke.
  v1.route('/accounts', createAccountRunnerRoutes(pushOptions));
  // #1326 S2: «Лимиты» — the owner's runners' plan usage and the account's limit policy.
  v1.route('/accounts', createAccountLimitsRoutes());
  // #1559: "Stop everything".
  v1.route('/accounts', createAccountStopRoutes(pushOptions));
  // #1102 (2-C): the owner revokes one role key of a runner of the account.
  v1.route('/accounts', createAccountRoleKeyRoutes());
  // The runner's own door: enrolment by the one-time code, then the runner JWT alone (`auth/runner-auth.ts`).
  v1.route('/runner', createRunnerRoutes(pushOptions));
  // Enrolment intents (#634): the owner's wizard makes and approves a request, the runner binds its key and polls.
  v1.route('/accounts', createAccountEnrolmentIntentRoutes(pushOptions));
  v1.route('/runner', createRunnerEnrolmentIntentRoutes());
  // The queue (#467): the owner's Run now and the reads behind the matrix; the runner's claim, heartbeat, events, finish.
  v1.route('/projects', createJobRoutes(github));
  // #1039: console-driven orchestration, beside the queue it writes.
  v1.route('/projects', createOrchestrationRoutes(github));
  // #1153: the team graph, one D1 read of what every stage of the team is doing.
  v1.route('/projects', createTeamGraphRoutes());
  v1.route('/projects', createGoalRoutes(github));
  // #1037: the scheduled start of a console run; the Cron fires it (`actions/sweep.ts` `sweepSchedules`).
  v1.route('/projects', createScheduleRoutes());
  // #17: the PM chat; an owner message wakes the project's `chat` job, its reply is pushed to the account's owners.
  v1.route('/projects', createChatRoutes(github, pushOptions));
  // #1553: actions from the chat — the `chat` job's receipts and proposals, the owner's tap on a card.
  v1.route('/projects', createChatActionRoutes(github, pushOptions));
  // Pull or GitHub Actions per project (#670): the owner's switch; an Actions job is dispatched at enqueue.
  v1.route('/projects', createProjectDispatchRoutes(github));
  // The customer's Actions setup (#759): this console's rendering of the runner workflow and the readiness check.
  v1.route('/projects', createActionsSetupRoutes(github));
  v1.route('/runner', createRunnerJobRoutes(github, pushOptions));
  // #1371: a push token for the runner's live `task` job, and its report; switched off by `ALLOW_JOB_PUSH_TOKENS`.
  v1.route('/runner', createRunnerPushTokenRoutes(github));
  // #1695: a read token for the runner's own fetch, and its report; switched off by `ALLOW_JOB_READ_TOKENS`.
  v1.route('/runner', createRunnerReadTokenRoutes(github));
  // Runner checks (#1059): the owner starts and reads one; the runner's claim delivers it and `finish` reports it.
  v1.route('/accounts', createAccountRunnerCheckRoutes());
  v1.route('/runner', createRunnerCheckRoutes());
  // Team configuration (#687, ADR 0009): D1 behind the matrix; the import reads project.yml through the VCS adapter.
  v1.route('/projects', createTeamConfigRoutes(github, owners, pushOptions));
  // The runner's own pause on a usage or rate limit (#571): the claim skips it until `until`.
  v1.route('/runner', createRunnerPauseRoutes());
  // The runner's own row and the projects its scope serves (#775): what it holds itself to, refreshed without a restart.
  v1.route('/runner', createRunnerSelfRoutes());
  // #1102 (2-C): the runner registers a role's key lazily, at its first review job of that role.
  v1.route('/runner', createRunnerKeyRoutes());
  // A GitHub Actions run's OIDC token for an ephemeral identity of its one job (#668).
  v1.route('/runner', createRunnerOidcRoutes());
  app.route('/api/v1', v1);

  return app;
}
