import type { MiddlewareHandler } from 'hono';
import { problem, routePatternOf, type WorkerHonoEnv } from '@worker/core';
import type { ApiEnv } from '../env';
import { matchRoute, routePatternsOf } from './route-pattern';
import { scopeOf } from './scope';

/**
 * The deny-by-default route inventory (ADR 0008 decision 2, threat model C9, #466): every route registered on the
 * Hono app declares how it is scoped, and `route-scope.spec.ts` walks `app.routes` and fails on one that does not.
 * `routeScopeMiddleware` refuses an unlisted route at run time too, so a route added without a row is unreachable
 * rather than open.
 *
 * - `project`: a `:slug` route (or the environment status's `?project=<slug>`, #750); the project is reached only
 *   through `projects/lookup.ts`, which answers 404 `project-not-found` outside the request's scope — the same
 *   answer as a slug that does not exist.
 * - `projects`: a listing over the scope's projects (`scopedProjectsOf`), never the environment's — or, for
 *   `GET /accounts`, over the caller's own memberships (`membershipsOf`).
 * - `account`: `/api/v1/accounts/:id/*`, owner-of-account; a non-member gets 404 `account-not-found`.
 * - `own-user`: the user's own connection; the owner's until T-4 binds it per user.
 * - `own-devices`: the caller's own push devices (#793): any signed-in account owner (the environment's owner
 *   included), rows scoped to their user id in `routes/push.ts`; a member gets 403 `account-owner-only`.
 * - `held-device`: the push subscription of the browser that sends it, proved by its keys; any signed-in user.
 * - `own-notices`: the caller's own notice inbox (#793 slice 4): the accounts they own, from the identity's
 *   memberships, and their own read marks (`routes/notices.ts`); a member gets 403 `account-owner-only`, another
 *   account's notice id 404 `notice-not-found`.
 * - `runner`: `/runner/*` (#467): the `runner` identity alone, minted from its JWT by `runner-auth.ts`; what it
 *   then reaches is its `allowed_projects` inside its account (the claim statement and `projects/lookup.ts`).
 * - `enrolment`: `POST /runner/enrol`, `POST /runner/oidc-exchange` (#668) and `POST /runner/enrol/start|poll`
 *   (#634) — no identity yet, what admits the caller is in the body (the one-time code, a GitHub Actions OIDC token,
 *   an enrolment intent's id and poll token).
 * - `operator`: `/admin/*` (T-5); no identity satisfies it yet.
 * - `public`: no scope (`/healthz`).
 */
export type ScopeRule =
  | 'project'
  | 'projects'
  | 'account'
  | 'own-user'
  | 'own-devices'
  | 'held-device'
  | 'own-notices'
  | 'operator'
  | 'runner'
  | 'enrolment'
  | 'public';

const P = '/api/v1/projects/:slug';
const PROJECT = 'project' satisfies ScopeRule;

export const ROUTE_SCOPES = {
  'GET /api/v1/healthz': 'public',
  'GET /api/v1/projects': 'projects',
  'POST /api/v1/projects': 'projects',
  [`PATCH ${P}`]: PROJECT,
  [`POST ${P}/archive`]: PROJECT,
  [`GET ${P}/setup`]: PROJECT,
  [`GET ${P}/repository`]: PROJECT,
  [`GET ${P}/inbox`]: PROJECT,
  [`GET ${P}/questions`]: PROJECT,
  [`GET ${P}/sprint`]: PROJECT,
  [`GET ${P}/requests`]: PROJECT,
  [`GET ${P}/embed-origins`]: PROJECT,
  [`GET ${P}/sprint-freeze`]: PROJECT,
  [`GET ${P}/artifacts`]: PROJECT,
  // #780 S4: the whole design board; a job is refused before it (`jobScopeMiddleware`), like every design read.
  [`GET ${P}/designs/board`]: PROJECT,
  [`GET ${P}/designs/:issue`]: PROJECT,
  [`GET ${P}/designs/:issue/:sha/file`]: PROJECT,
  // #1171 (#780 S6): design revisions behind the route matrix (`trackerAccess`), within the project.
  [`GET ${P}/designs/:issue/revisions`]: PROJECT,
  [`GET ${P}/designs/:issue/revisions/:id`]: PROJECT,
  [`POST ${P}/designs/:issue/revisions`]: PROJECT,
  [`POST ${P}/designs/:issue/revisions/:id/withdraw`]: PROJECT,
  [`POST ${P}/designs/:issue/revisions/:id/outcome`]: PROJECT,
  'GET /api/v1/needs-you': 'projects',
  'GET /api/v1/overview': 'projects',
  // #1162 (#783 S2): analytics over the scope's projects, or one `?project=` reached through `findProject`.
  'GET /api/v1/analytics': 'projects',
  'GET /api/v1/analytics/items': 'projects',
  // #1327 S2: the decision log; `?project=` through `findProject`, visibility per account in the one SQL read.
  'GET /api/v1/decisions': 'projects',
  'GET /api/v1/decisions/:id': 'projects',
  // #1445: the epic filter's choices, under the list's visibility.
  'GET /api/v1/decisions/epics': 'projects',
  // #1327 S5: «Заменено», the owner of the entry's account only (both entries through the same visibility read).
  'POST /api/v1/decisions/:id/supersede': 'projects',
  [`POST ${P}/issues/:number/answer`]: PROJECT,
  [`POST ${P}/issues/:number/answer/lookup`]: PROJECT,
  [`POST ${P}/answers/batch`]: PROJECT,
  [`GET ${P}/team/status`]: PROJECT,
  [`POST ${P}/team/pause`]: PROJECT,
  [`POST ${P}/team/resume`]: PROJECT,
  [`POST ${P}/runs`]: PROJECT,
  [`PUT ${P}/notifications/snooze`]: PROJECT,
  [`DELETE ${P}/notifications/snooze`]: PROJECT,
  [`PUT ${P}/notifications/chat-notices`]: PROJECT,
  [`POST ${P}/sprint/demo-date`]: PROJECT,
  [`POST ${P}/sprint/next`]: PROJECT,
  [`GET ${P}/issues/:number/request`]: PROJECT,
  [`POST ${P}/issues/:number/request`]: PROJECT,
  // The console's own tracker (#444): `trackerAccess` applies the scope through the same lookup, then the matrix.
  [`GET ${P}/items`]: PROJECT,
  [`POST ${P}/items`]: PROJECT,
  [`GET ${P}/items/:key`]: PROJECT,
  [`PATCH ${P}/items/:key`]: PROJECT,
  [`POST ${P}/items/:key/queue`]: PROJECT,
  [`GET ${P}/items/:key/links`]: PROJECT,
  [`PUT ${P}/items/:key/links/:kind/:target`]: PROJECT,
  [`DELETE ${P}/items/:key/links/:kind/:target`]: PROJECT,
  [`GET ${P}/items/:key/events`]: PROJECT,
  [`POST ${P}/items/:key/events/scrub`]: PROJECT,
  [`GET ${P}/items/:key/comments`]: PROJECT,
  [`POST ${P}/items/:key/comments`]: PROJECT,
  [`GET ${P}/items/:key/asks`]: PROJECT,
  [`POST ${P}/items/:key/asks`]: PROJECT,
  [`GET ${P}/items/:key/decisions`]: PROJECT,
  [`POST ${P}/items/:key/decisions`]: PROJECT,
  [`GET ${P}/items/:key/requests`]: PROJECT,
  [`POST ${P}/items/:key/requests`]: PROJECT,
  [`POST ${P}/requests/:id/handled`]: PROJECT,
  // #445: the decisions feed and pull request links (the project-wide requests list is `GET ${P}/requests?state=`).
  [`GET ${P}/decisions`]: PROJECT,
  // #1327 S4: the owner's one-time decision import (`projectOwnerRefusal`; a job is refused before it).
  [`GET ${P}/decisions/import`]: PROJECT,
  [`POST ${P}/decisions/import`]: PROJECT,
  [`POST ${P}/decisions/import/stop`]: PROJECT,
  [`POST ${P}/items/:key/pr-links`]: PROJECT,
  [`GET ${P}/sprints`]: PROJECT,
  [`GET ${P}/sprints/:number`]: PROJECT,
  [`POST ${P}/sprints`]: PROJECT,
  [`PATCH ${P}/sprints/:number`]: PROJECT,
  [`POST ${P}/sprints/:number/scrub`]: PROJECT,
  [`GET ${P}/labels`]: PROJECT,
  [`POST ${P}/labels`]: PROJECT,
  // Pull requests (#463): the mirror in D1; `?fresh=1` is the account's (never a job's) and reads by `repo_id`.
  [`GET ${P}/prs`]: PROJECT,
  [`GET ${P}/prs/:number`]: PROJECT,
  // #627: the items linked to a pull request, read within the project's items.
  [`GET ${P}/prs/:number/items`]: PROJECT,
  // #612: the orchestrator job's review request; the parent job and the pull request are read within the project.
  [`POST ${P}/prs/:number/reviews`]: PROJECT,
  // #1102 (2-C): a review job's signed verdict; its job, the pull request and the key are read within the project.
  [`POST ${P}/prs/:number/verdicts`]: PROJECT,
  // #1567: a review job's read of its own pull request, live by repository id.
  [`GET ${P}/prs/:number/review-input`]: PROJECT,
  // #1103 (2-C): the merge gate and its source, read and written within the project.
  [`GET ${P}/prs/:number/gate`]: PROJECT,
  [`GET ${P}/prs/:number/verdicts`]: PROJECT,
  // #1556 slice 2: the author's text for the owner, read live by repository id.
  [`GET ${P}/prs/:number/summary`]: PROJECT,
  [`GET ${P}/gate-source`]: PROJECT,
  [`PUT ${P}/gate-source`]: PROJECT,
  [`POST ${P}/gate-rehearsals`]: PROJECT,
  [`POST ${P}/prs/:number/gate-confirmations`]: PROJECT,
  // #1037: the project's scheduled start.
  [`GET ${P}/schedule`]: PROJECT,
  [`PUT ${P}/schedule`]: PROJECT,
  // Which repositories the installation sees, with the scope's registrations only.
  'GET /api/v1/github/installation/repositories': 'projects',
  'POST /api/v1/github/connect': 'own-user',
  'GET /api/v1/github/callback': 'own-user',
  'GET /api/v1/github/connection': 'own-user',
  'DELETE /api/v1/github/connection': 'own-user',
  // #793: every account owner's own devices; `routes/push.ts` scopes the rows to the identity's user id.
  'GET /api/v1/push/config': 'own-devices',
  'GET /api/v1/push/subscriptions': 'own-devices',
  'PUT /api/v1/push/subscriptions': 'own-devices',
  'DELETE /api/v1/push/subscriptions': 'own-devices',
  'POST /api/v1/push/test': 'own-devices',
  'POST /api/v1/push/release': 'held-device',
  // #793 slice 4: the owner's notice inbox over the accounts the identity owns; read marks are the user's own.
  'GET /api/v1/notices': 'own-notices',
  'POST /api/v1/notices/read-all': 'own-notices',
  'POST /api/v1/notices/:id/read': 'own-notices',
  // The operator's map of the environment (#750): the console's own rows, or one `?project=` reached through
  // `findProject`; never a listing of projects.
  'GET /api/v1/environment/status': PROJECT,
  // The caller's own memberships (#464): a listing over the scope's accounts, read from the identity alone.
  'GET /api/v1/accounts': 'projects',
  'GET /api/v1/accounts/:id/settings': 'account',
  'GET /api/v1/accounts/:id/members': 'account',
  'GET /api/v1/accounts/:id/audit': 'account',
  // Runners of the account (#467, ADR 0008 row 2-A): owner-of-account; a runner id of another account is 404.
  'POST /api/v1/accounts/:id/runners/enrolment-code': 'account',
  'GET /api/v1/accounts/:id/runners': 'account',
  'PATCH /api/v1/accounts/:id/runners/:runner': 'account',
  'POST /api/v1/accounts/:id/runners/:runner/revoke': 'account',
  // #1102: the owner revokes one role key of a runner of the account; another account's key is 404.
  'POST /api/v1/accounts/:id/runners/:runner/keys/:key/revoke': 'account',
  // #492: the owner clears a suspect mark and withdraws a pending code; another account's is 404, as above.
  'POST /api/v1/accounts/:id/runners/:runner/clear-suspect': 'account',
  // #827: the sole owner claims a runner from before `enrolled_by`; another account's is 404, as above.
  'POST /api/v1/accounts/:id/runners/:runner/claim-enroller': 'account',
  'POST /api/v1/accounts/:id/runners/enrolment-codes/:enrolment/withdraw': 'account',
  // #1059: any owner of the account starts and reads a runner check; another account's runner or check is 404.
  'POST /api/v1/accounts/:id/runners/:runner/checks': 'account',
  'GET /api/v1/accounts/:id/runners/:runner/checks/:check': 'account',
  // #634: enrolment intents of the owner's wizard; one of another account or another owner is 404 (R-INT-2).
  'POST /api/v1/accounts/:id/runners/enrolment-intents': 'account',
  // #817: the caller's own open intents, never another owner's.
  'GET /api/v1/accounts/:id/runners/enrolment-intents': 'account',
  'GET /api/v1/accounts/:id/runners/enrolment-intents/:intent': 'account',
  'POST /api/v1/accounts/:id/runners/enrolment-intents/:intent/approve': 'account',
  'POST /api/v1/accounts/:id/runners/enrolment-intents/:intent/withdraw': 'account',
  // #467 jobs: the queue behind the matrix (a job reads its own project's), placement per project and per account.
  [`GET ${P}/jobs`]: PROJECT,
  [`POST ${P}/jobs`]: PROJECT,
  [`GET ${P}/jobs/:id`]: PROJECT,
  [`GET ${P}/jobs/:id/events`]: PROJECT,
  [`GET ${P}/runner-policy`]: PROJECT,
  [`PUT ${P}/runner-policy`]: PROJECT,
  // #1555 (ADR 0016): files on tasks, comments and chat messages, in the project's bucket.
  [`GET ${P}/attachments/limits`]: PROJECT,
  [`POST ${P}/attachments`]: PROJECT,
  [`PUT ${P}/attachments/:id/parts/:n`]: PROJECT,
  [`POST ${P}/attachments/:id/complete`]: PROJECT,
  [`DELETE ${P}/attachments/:id`]: PROJECT,
  [`GET ${P}/attachments/:id`]: PROJECT,
  [`GET ${P}/attachments/:id/content`]: PROJECT,
  [`GET ${P}/items/:key/attachments`]: PROJECT,
  [`POST ${P}/items/:key/attachments`]: PROJECT,
  // #17: the PM chat of the project.
  [`GET ${P}/chat`]: PROJECT,
  [`GET ${P}/chat/status`]: PROJECT,
  [`GET ${P}/chat/messages/:id`]: PROJECT,
  [`GET ${P}/chat/unanswered`]: PROJECT,
  [`POST ${P}/chat`]: PROJECT,
  [`POST ${P}/chat/wake`]: PROJECT,
  [`POST ${P}/chat/replies`]: PROJECT,
  // #1553: actions from the chat of the project.
  [`GET ${P}/chat/actions`]: PROJECT,
  [`POST ${P}/chat/actions`]: PROJECT,
  [`POST ${P}/chat/actions/:id/confirm`]: PROJECT,
  [`POST ${P}/chat/actions/:id/dismiss`]: PROJECT,
  // #1039: console-driven orchestration; the run, a step's children and the owner's cancel, all within the project.
  [`POST ${P}/orchestration/start`]: PROJECT,
  [`POST ${P}/orchestration/stop`]: PROJECT,
  [`POST ${P}/orchestration/continue`]: PROJECT,
  [`GET ${P}/orchestration`]: PROJECT,
  [`GET ${P}/orchestration/run`]: PROJECT,
  [`GET ${P}/orchestration/runs`]: PROJECT,
  [`GET ${P}/orchestration/runs/:run`]: PROJECT,
  // #1153: the team graph's read model, within the project (the matrix keeps it the account's).
  [`GET ${P}/team/graph`]: PROJECT,
  // #1324: «До цели», within the project (the matrix keeps it the account's).
  [`GET ${P}/goal`]: PROJECT,
  // #1326 S2: what a task or a run cost; the account owner's (403 `account-owner-only` for a member).
  [`GET ${P}/cost`]: PROJECT,
  [`POST ${P}/jobs/:id/children`]: PROJECT,
  [`GET ${P}/jobs/:id/children`]: PROJECT,
  [`POST ${P}/jobs/:id/cancel`]: PROJECT,
  // #670: pull or GitHub Actions; the matrix decides the actor (the account reads, the owner switches).
  [`GET ${P}/dispatch`]: PROJECT,
  [`PUT ${P}/dispatch`]: PROJECT,
  // #759: the readiness check (owner-only in the matrix: every call mints) and the rendered workflow.
  [`GET ${P}/actions-setup`]: PROJECT,
  [`GET ${P}/actions-setup/workflow`]: PROJECT,
  // #759 PR 4: the pull request with that workflow in the project's repository (owner-only in the matrix).
  [`POST ${P}/actions-setup/workflow-pr`]: PROJECT,
  // #687 (ADR 0009 d.9): team configuration; the matrix decides the actor (owner-only writes, `…/resolved` for a job).
  [`GET ${P}/team-config`]: PROJECT,
  [`PUT ${P}/team-config`]: PROJECT,
  [`POST ${P}/team-config/reset`]: PROJECT,
  [`POST ${P}/team-config/import`]: PROJECT,
  [`GET ${P}/team-config/revisions`]: PROJECT,
  [`GET ${P}/team-config/revisions/:n`]: PROJECT,
  [`GET ${P}/team-config/resolved`]: PROJECT,
  'GET /api/v1/accounts/:id/runner-policy': 'account',
  'PUT /api/v1/accounts/:id/runner-policy': 'account',
  // #1326 S2: «Лимиты» and the account's limit policy, owner-of-account.
  'GET /api/v1/accounts/:id/limits': 'account',
  'PUT /api/v1/accounts/:id/limit-policy': 'account',
  // #1559: "Stop everything", owner-of-account.
  'GET /api/v1/accounts/:id/stop': 'account',
  'POST /api/v1/accounts/:id/stop': 'account',
  'POST /api/v1/accounts/:id/resume': 'account',
  // The runner's own door: the JWT alone (`runner-auth.ts`); enrolment by the one-time code.
  'POST /api/v1/runner/enrol': 'enrolment',
  // #668: a GitHub Actions run's OIDC token in the body; it creates the identity, so none exists yet.
  'POST /api/v1/runner/oidc-exchange': 'enrolment',
  // #634: an intent's bind and poll; the intent's id, then its poll token, in the body.
  'POST /api/v1/runner/enrol/start': 'enrolment',
  'POST /api/v1/runner/enrol/poll': 'enrolment',
  'GET /api/v1/runner/release': 'runner',
  // #775: the runner's own row and the projects its scope serves now (R-SELF: the exact key set, nothing else).
  'GET /api/v1/runner/self': 'runner',
  // #1102: the runner registers its own role keys; runner and account come from the JWT alone.
  'POST /api/v1/runner/keys': 'runner',
  'POST /api/v1/runner/jobs/claim': 'runner',
  'POST /api/v1/runner/jobs/:id/heartbeat': 'runner',
  'POST /api/v1/runner/jobs/:id/events': 'runner',
  'POST /api/v1/runner/jobs/:id/finish': 'runner',
  // #1371: the push token of the runner's live `task` job and the runner's report of it; job and runner from the JWT.
  'POST /api/v1/runner/jobs/:id/vcs-token': 'runner',
  'POST /api/v1/runner/jobs/:id/vcs-token/:token/settle': 'runner',
  // #1695: a read token for the runner's own fetch, and its report.
  'POST /api/v1/runner/jobs/:id/read-token': 'runner',
  'POST /api/v1/runner/jobs/:id/read-token/:token/settle': 'runner',
  // #1059: the runner reports its own running check; runner and account come from the JWT alone.
  'POST /api/v1/runner/checks/:id/finish': 'runner',
  // The runner's own pause (#571): itself only, inside its account; the identity names both, never the body.
  'POST /api/v1/runner/pause': 'runner',
  'POST /api/v1/runner/resume': 'runner',
} as const satisfies Readonly<Record<string, ScopeRule>>;

export type ScopedRoute = keyof typeof ROUTE_SCOPES;

const PATTERNS = routePatternsOf(Object.keys(ROUTE_SCOPES) as ScopedRoute[]);

/** The inventory row of `method path` (the router's own path), or `null` for a route the inventory does not list. */
export function routeScopeOf(method: string, path: string): { route: ScopedRoute; rule: ScopeRule } | null {
  const route = matchRoute(PATTERNS, method, path);
  return route === null ? null : { route, rule: ROUTE_SCOPES[route] };
}

/**
 * The chokepoint, mounted once on `/api/*` after the auth seam: a request to a route the inventory does not list
 * is answered 404 `not-found` (as a path that does not exist), and an identity whose scope cannot hold the rule's
 * kind is refused before the route's code runs. What a scoped route then reaches is `projects/lookup.ts`'s.
 */
export const routeScopeMiddleware: MiddlewareHandler<WorkerHonoEnv<ApiEnv>> = async (c, next) => {
  const logger = c.get('logger');
  const scoped = routeScopeOf(c.req.method, c.req.path);
  if (scoped === null) {
    // Hono's own 404 for unknown paths is the same answer; a *registered* route landing here is a missing inventory
    // row, which route-scope.spec.ts fails on, so this is a safety net, not the gate.
    logger.warn('route refused', {
      reason: 'route-unscoped',
      method: c.req.method,
      route: routePatternOf(c),
    });
    return problem(c, { type: 'not-found', title: 'Not Found', status: 404 });
  }
  const identity = c.get('identity');
  const scope = scopeOf(identity, c.env);
  // The same log shape as `ownerOnlyMiddleware`: the identity's kind is the reason.
  const refuse = (detail: string): Response => {
    logger.warn('route refused', {
      reason: identity.kind,
      detail,
      rule: scoped.rule,
      method: c.req.method,
      route: scoped.route,
    });
    return problem(c, {
      type: 'owner-only',
      title: 'Forbidden',
      status: 403,
      detail: 'This route is not reachable by this identity',
    });
  };
  switch (scoped.rule) {
    case 'public':
      break;
    case 'project':
      if (scope.kind === 'none') {
        return refuse('no-scope');
      }
      break;
    case 'projects':
    case 'own-user':
    case 'own-devices':
    case 'held-device':
    case 'own-notices':
    case 'account':
      // A job's scope is one project. The service identity passes here and is judged by the route's own gate
      // (`ownerOnlyMiddleware` on `own-user`, `userOrOwnerMiddleware` and the owner-membership check on
      // `own-devices` and `own-notices`, the first alone on `held-device`, no membership on `account`), so its refusals keep their log lines.
      if (scope.kind !== 'accounts') {
        return refuse('no-account-scope');
      }
      break;
    case 'runner':
      // The auth seam mints `runner` on these paths or answers 401 itself; anything else here is a bug, refused.
      if (identity.kind !== 'runner') {
        return refuse('not-a-runner');
      }
      break;
    case 'enrolment':
      if (identity.kind !== 'enrolment') {
        return refuse('not-an-enrolment');
      }
      break;
    case 'operator':
      return refuse('rule-not-served');
  }
  await next();
  return;
};
