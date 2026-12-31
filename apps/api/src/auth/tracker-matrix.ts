import { DEVELOPER_ROLES, REVIEWER_ROLES, roleDecisions, type JobRole } from './job-roles';
import type { PolicyActor } from './policy';
import { matchRoute, routePatternsOf, type RoutePattern } from './route-pattern';

/**
 * The tracker's route matrix (ADR 0006 decision 11 and "API and authorisation", #444): who reaches each tracker
 * route, as one table the `trackerAccess` middleware enforces and `tracker-matrix.spec.ts` proves cell by cell.
 * What a route then does with the body is judged further down — item writes by the transition table
 * (`transitionRefusal`), comment kinds by `commentKindRefusal` — so a row here is the outer gate only.
 *
 * Every row admits a job of the route's own project only; a job of another project gets 404 `project-not-found`
 * (never 403, so a job cannot enumerate projects). An identity with no policy actor (the service) gets 403
 * `owner-only`. Phase 2 swaps the identity behind the `job` actor, not this table.
 */

export type TrackerRefusalType =
  | 'owner-only'
  | 'ask-role'
  | 'request-handled-role'
  | 'sprint-role'
  | 'queue-role'
  | 'member-role'
  | 'pr-link-role'
  | 'review-request-role'
  | 'verdict-role'
  | 'review-input-refused'
  | 'child-role'
  | 'chat-role'
  | 'chat-reply-role'
  | 'chat-action-role'
  | 'design-revision-role'
  | 'attachment-link-role';

export interface TrackerRouteRule {
  readonly owner: boolean;
  /**
   * The `member` actor of the account (#466): reads, comments, proposed items and requests (ADR 0008). Until T-3
   * gives the tracker tables a `user` actor kind, a member's writes are refused here (`member-role`), so a
   * membership never records a write under another actor's name.
   */
  readonly member: boolean;
  /** Which job roles the route admits: every role decided (`roleDecisions`), so none falls through by default. */
  readonly job: Readonly<Record<JobRole, boolean>>;
  /** The 403 for an actor the row does not admit. */
  readonly refusal: TrackerRefusalType;
  readonly detail: string;
}

const ANY_ROLE = roleDecisions(() => true);
const NO_ROLE = roleDecisions(() => false);
const PM_ONLY = roleDecisions((role) => role === 'pm');
const UI_DESIGNER_ONLY = roleDecisions((role) => role === 'ui-designer');
/** #445: who opens pull requests in the plugin (`slot-dev`), and the orchestrator that runs the slots. */
const PR_LINKERS = roleDecisions((role) => DEVELOPER_ROLES.has(role) || role === 'orchestrator');

const READ: TrackerRouteRule = {
  owner: true,
  member: true,
  job: ANY_ROLE,
  refusal: 'owner-only',
  detail: 'Tracker reads are for the account’s members and the jobs of the project',
};

/** A write any role may attempt; the transition table or the comment kind then judges it. A member's turn is T-3. */
const WRITE = (detail: string): TrackerRouteRule => ({
  ...READ,
  member: false,
  refusal: 'member-role',
  detail,
});

const OWNER_ONLY = (detail: string): TrackerRouteRule => ({
  owner: true,
  member: false,
  job: NO_ROLE,
  refusal: 'owner-only',
  detail,
});

/** A read of the owner and the account's members that no job makes (#687: the document, its history). */
const ACCOUNT_READ = (detail: string): TrackerRouteRule => ({
  owner: true,
  member: true,
  job: NO_ROLE,
  refusal: 'owner-only',
  detail,
});

const SPRINT_WRITE: TrackerRouteRule = {
  owner: true,
  member: false,
  job: PM_ONLY,
  refusal: 'sprint-role',
  detail: 'Sprints are planned by the owner and the PM',
};

/** #456: the queue is the owner's order of work; the PM reorders on the owner's behalf (`priority` requests later). */
const QUEUE_WRITE: TrackerRouteRule = {
  owner: true,
  member: false,
  job: PM_ONLY,
  refusal: 'queue-role',
  detail: 'The queue is ordered by the owner and the PM',
};

/**
 * #1555 (ADR 0016 "Who reads a file"): the people who read a file are exactly those who read the item's comments, by
 * the same rule object, not a copy; any job of the project passes here and `AttachmentsRepo`'s reader rule decides.
 */
const ITEM_TEXT_READ = READ;

/** One sentence for every refusal of `GET …/review-input`, the row's and the route's. */
export const REVIEW_INPUT_REFUSED_DETAIL =
  'Read by the running review job of this pull request, in its own role';

const P = '/api/v1/projects/:slug';

export const TRACKER_MATRIX = {
  [`GET ${P}/items`]: READ,
  [`GET ${P}/items/:key`]: READ,
  [`GET ${P}/items/:key/events`]: READ,
  [`GET ${P}/items/:key/comments`]: ITEM_TEXT_READ,
  [`GET ${P}/items/:key/asks`]: READ,
  [`GET ${P}/items/:key/decisions`]: READ,
  [`GET ${P}/items/:key/requests`]: READ,
  [`GET ${P}/items/:key/links`]: READ,
  // #445: the project-wide feeds of the plugin (`backlog reversals`, `backlog requests`). The requests row is the
  // `?state=` form only; the same path without it is the owner's GitHub list (#219), which `jobScopeMiddleware`
  // refuses a job (`JOB_QUERY_REQUIRED`, #529).
  [`GET ${P}/decisions`]: READ,
  [`GET ${P}/requests`]: READ,
  [`GET ${P}/sprints`]: READ,
  [`GET ${P}/sprints/:number`]: READ,
  [`GET ${P}/labels`]: READ,
  // #463: the VCS mirror; `?fresh=1` reads GitHub with the read-only installation token, writes only `pull_requests`.
  [`GET ${P}/prs`]: READ,
  [`GET ${P}/prs/:number`]: READ,
  // #627: the items `pr-linked` events link to a pull request, for the plugin's merge gate; D1 only.
  [`GET ${P}/prs/:number/items`]: READ,
  // #612: `slot-qa`'s `pr request-reviews`; the orchestrator job enqueues review jobs, the lineage rule is the route's.
  // #1636: the owner asks by hand, for a review a run is refused.
  [`POST ${P}/prs/:number/reviews`]: {
    owner: true,
    member: false,
    job: roleDecisions((role) => role === 'orchestrator'),
    refusal: 'review-request-role',
    detail: 'Reviews of a pull request are requested by the owner and the orchestrator job',
  },
  // #1102 (2-C): a review job records its signed verdict. The review roles only — never the owner, a member, the
  // orchestrator or a developer — refused here before the body is read; the binding and the signature are the route's.
  [`POST ${P}/prs/:number/verdicts`]: {
    owner: false,
    member: false,
    job: roleDecisions((role) => REVIEWER_ROLES.has(role)),
    refusal: 'verdict-role',
    detail: 'A verdict is recorded by a qa, reviewer or security review job',
  },
  // #1567: what a review job reads of its pull request; the route binds it to the job's own target and answers the
  // same 403 for any other, so a job learns nothing from asking. People read the pull request itself.
  [`GET ${P}/prs/:number/review-input`]: {
    owner: false,
    member: false,
    job: roleDecisions((role) => REVIEWER_ROLES.has(role)),
    refusal: 'review-input-refused',
    detail: REVIEW_INPUT_REFUSED_DETAIL,
  },
  // #1103 (2-C): the console's merge gate; read by the account and any job of the project, like `pr gate`.
  [`GET ${P}/prs/:number/gate`]: READ,
  // #1106: the reviewers' text is for the account's people; no job reads another role's verdict body.
  [`GET ${P}/prs/:number/verdicts`]: ACCOUNT_READ('Verdict texts are read by the account'),
  // #1556 slice 2: the PR author's words for the owner are the page's alone; no job reads them, so no model does.
  [`GET ${P}/prs/:number/summary`]: ACCOUNT_READ('The author’s text for the owner is read by the account'),
  // #1103 (D5 (a)): which gate decides the project's merges is the owner's alone.
  [`GET ${P}/gate-source`]: OWNER_ONLY('The gate-source switch and its readiness are the owner’s'),
  [`PUT ${P}/gate-source`]: OWNER_ONLY('Which gate decides merges is the owner’s'),
  // #1567: so is the evidence that opens the switch.
  [`POST ${P}/gate-rehearsals`]: OWNER_ONLY('A rehearsal is recorded by the owner'),
  [`POST ${P}/prs/:number/gate-confirmations`]: OWNER_ONLY('Verdicts are confirmed as read by the owner'),
  // #1037: the scheduled start is the account's to read and the owner's to set; no job reads or writes it.
  [`GET ${P}/schedule`]: ACCOUNT_READ('The schedule is read by the account'),
  [`PUT ${P}/schedule`]: OWNER_ONLY('The schedule is the owner’s'),
  // #467: the queue and its run log; a job reads its own project's (R4), the owner enqueues (Run now).
  [`GET ${P}/jobs`]: READ,
  [`GET ${P}/jobs/:id`]: READ,
  [`GET ${P}/jobs/:id/events`]: READ,
  [`GET ${P}/runner-policy`]: READ,
  [`POST ${P}/jobs`]: OWNER_ONLY('Run now is the owner’s'),
  [`PUT ${P}/runner-policy`]: OWNER_ONLY('Placement is the owner’s'),
  // #1039 (ADR 0010): the owner starts and stops a run and cancels a job; every actor of the project reads the run
  // and a job's children; only the orchestrator job mints children, and only of itself (the route's rule).
  [`POST ${P}/orchestration/start`]: OWNER_ONLY('A team run is started by the owner'),
  [`POST ${P}/orchestration/stop`]: OWNER_ONLY('A team run is stopped by the owner'),
  [`POST ${P}/orchestration/continue`]: OWNER_ONLY('A waiting team run is continued by the owner'),
  [`POST ${P}/jobs/:id/cancel`]: OWNER_ONLY('A job is cancelled by the owner'),
  [`GET ${P}/orchestration`]: READ,
  // #1036: the run view is the account's (the owner and members follow a run); no job needs the whole story.
  [`GET ${P}/orchestration/run`]: ACCOUNT_READ('The team run view is read by the account'),
  // #1242: the run history and an older run's story, read-only; the run view's, so the account's.
  [`GET ${P}/orchestration/runs`]: ACCOUNT_READ('The team run history is read by the account'),
  [`GET ${P}/orchestration/runs/:run`]: ACCOUNT_READ('The team run history is read by the account'),
  // #1153: the team graph reads jobs, pull requests and verdicts across the project; the account's, like the run view.
  [`GET ${P}/team/graph`]: ACCOUNT_READ('The team graph is read by the account'),
  // #1324: «До цели» reads the tracker, jobs and pull requests; no money on it, so the account's, like the graph.
  [`GET ${P}/goal`]: ACCOUNT_READ('The goal screen is read by the account'),
  [`GET ${P}/jobs/:id/children`]: READ,
  [`POST ${P}/jobs/:id/children`]: {
    owner: false,
    member: false,
    job: roleDecisions((role) => role === 'orchestrator'),
    refusal: 'child-role',
    detail: 'Child jobs are minted by the orchestrator job',
  },
  // #17 (ADR 0011): the PM chat. The account reads the thread and the status; the project's `pm` job reads the thread
  // and what is unanswered; the owner writes and wakes; only the `pm` job replies (the route adds `kind = 'chat'`).
  [`GET ${P}/chat`]: {
    ...READ,
    job: PM_ONLY,
    refusal: 'chat-role',
    detail: 'The chat is read by the account and the PM',
  },
  [`GET ${P}/chat/status`]: ACCOUNT_READ('The PM chat status is read by the account'),
  // #1555: one message, whose files the `chat` job opens; read by whoever reads the thread.
  [`GET ${P}/chat/messages/:id`]: {
    ...READ,
    job: PM_ONLY,
    refusal: 'chat-role',
    detail: 'The chat is read by the account and the PM',
  },
  [`GET ${P}/chat/unanswered`]: {
    owner: true,
    member: false,
    job: PM_ONLY,
    refusal: 'chat-role',
    detail: 'What the PM has not answered is read by the owner and the PM',
  },
  [`POST ${P}/chat`]: OWNER_ONLY('A chat message is the owner’s'),
  [`POST ${P}/chat/wake`]: OWNER_ONLY('The PM is woken by the owner'),
  [`POST ${P}/chat/replies`]: {
    owner: false,
    member: false,
    job: PM_ONLY,
    refusal: 'chat-reply-role',
    detail: 'PM replies are written by the project’s chat job',
  },
  // #1553 (ADR 0011 d.7–11): the cards. The account and the `pm` job read them; only the `pm` job writes one (the
  // route adds `kind = 'chat'`, the schema a live chat job of the project); only the owner taps one. The owner-only
  // rows of runs, pauses and decisions stay closed to every job: a chat action never widens them.
  [`GET ${P}/chat/actions`]: {
    ...READ,
    job: PM_ONLY,
    refusal: 'chat-role',
    detail: 'Chat actions are read by the account and the PM',
  },
  [`POST ${P}/chat/actions`]: {
    owner: false,
    member: false,
    job: PM_ONLY,
    refusal: 'chat-action-role',
    detail: 'Chat actions are written by the project’s chat job',
  },
  [`POST ${P}/chat/actions/:id/confirm`]: OWNER_ONLY('A chat action is confirmed by the owner'),
  [`POST ${P}/chat/actions/:id/dismiss`]: OWNER_ONLY('A chat action is dismissed by the owner'),
  // #1171 (#780 S6): design revisions. The owner's edits are owner text the designer acts on: the owner writes and
  // withdraws; the owner and the project's `ui-designer` job read; only that job answers, and only for an issue it
  // holds (`item-not-held`, the route's). A member gets 403 on every row, reads included (addendum §0 Q10).
  [`GET ${P}/designs/:issue/revisions`]: {
    owner: true,
    member: false,
    job: UI_DESIGNER_ONLY,
    refusal: 'design-revision-role',
    detail: 'Design revisions are read by the owner and the ui-designer job',
  },
  [`GET ${P}/designs/:issue/revisions/:id`]: {
    owner: true,
    member: false,
    job: UI_DESIGNER_ONLY,
    refusal: 'design-revision-role',
    detail: 'Design revisions are read by the owner and the ui-designer job',
  },
  [`POST ${P}/designs/:issue/revisions`]: OWNER_ONLY('A design revision is the owner’s'),
  [`POST ${P}/designs/:issue/revisions/:id/withdraw`]: OWNER_ONLY(
    'A design revision is withdrawn by the owner',
  ),
  [`POST ${P}/designs/:issue/revisions/:id/outcome`]: {
    owner: false,
    member: false,
    job: UI_DESIGNER_ONLY,
    refusal: 'design-revision-role',
    detail: 'A design revision is answered by the ui-designer job',
  },
  // #1555 (ADR 0016): files. Uploading and deleting are the owner's (members' uploads need their own threat model
  // round, F22); reading is `ITEM_TEXT_READ` and then the reader rule; only the owner and a `pm` job link a file to
  // an item, judged further by the link rule.
  [`GET ${P}/attachments/limits`]: ACCOUNT_READ('Whether files are on is read by the account'),
  [`POST ${P}/attachments`]: OWNER_ONLY('Files are uploaded by the owner'),
  [`PUT ${P}/attachments/:id/parts/:n`]: OWNER_ONLY('Files are uploaded by the owner'),
  [`POST ${P}/attachments/:id/complete`]: OWNER_ONLY('Files are uploaded by the owner'),
  [`DELETE ${P}/attachments/:id`]: OWNER_ONLY('Files are deleted by the owner'),
  [`GET ${P}/attachments/:id`]: ITEM_TEXT_READ,
  [`GET ${P}/attachments/:id/content`]: ITEM_TEXT_READ,
  [`GET ${P}/items/:key/attachments`]: ITEM_TEXT_READ,
  [`POST ${P}/items/:key/attachments`]: {
    owner: true,
    member: false,
    job: PM_ONLY,
    refusal: 'attachment-link-role',
    detail: 'Files are linked to an item by the owner and the PM',
  },
  // #670: pull or GitHub Actions; the account reads it, the owner switches it (it spends the owner's Actions minutes).
  [`GET ${P}/dispatch`]: ACCOUNT_READ('How the project’s jobs run is read by the account'),
  [`PUT ${P}/dispatch`]: OWNER_ONLY('Dispatch is the owner’s'),
  // #759: this console's rendering of the runner workflow, the same for every project; no GitHub call, no token.
  [`GET ${P}/actions-setup/workflow`]: ACCOUNT_READ('The runner workflow is read by the account'),
  // #759 PR 3 (security note row "Cross-tenant or member trigger"): every readiness check mints a token at GitHub.
  [`GET ${P}/actions-setup`]: OWNER_ONLY('The Actions readiness check is the owner’s'),
  // #759 PR 4: the one write to a customer repository; a member, a job and the service identity never trigger it.
  [`POST ${P}/actions-setup/workflow-pr`]: OWNER_ONLY('Opening the workflow pull request is the owner’s'),
  // #687 (ADR 0009 d.9, threat model C12): the account reads the document and its history; a job reads only its own
  // resolved view; every write is the owner's.
  [`GET ${P}/team-config`]: ACCOUNT_READ(
    'The team configuration is read by the account; a job reads its resolved view',
  ),
  [`GET ${P}/team-config/revisions`]: ACCOUNT_READ('The configuration history is read by the account'),
  [`GET ${P}/team-config/revisions/:n`]: ACCOUNT_READ('The configuration history is read by the account'),
  [`GET ${P}/team-config/resolved`]: READ,
  [`PUT ${P}/team-config`]: OWNER_ONLY('The team configuration is the owner’s'),
  [`POST ${P}/team-config/reset`]: OWNER_ONLY('The team configuration is the owner’s'),
  [`POST ${P}/team-config/import`]: OWNER_ONLY('The team configuration is the owner’s'),
  // Any role reaches them; the transition table decides what it may change (R5) and refuses with its own 403s.
  [`POST ${P}/items`]: WRITE('Items are written within the transition table'),
  [`PATCH ${P}/items/:key`]: WRITE('Items are written within the transition table'),
  [`POST ${P}/items/:key/queue`]: QUEUE_WRITE,
  // #1324: an item's epic and blockers are item writes; the route refuses loops and cross-project targets.
  [`PUT ${P}/items/:key/links/:kind/:target`]: WRITE('Item links are written by the owner and the jobs'),
  [`DELETE ${P}/items/:key/links/:kind/:target`]: WRITE('Item links are written by the owner and the jobs'),
  // Any role; which `kind` it may write is `commentKindRefusal`'s.
  [`POST ${P}/items/:key/comments`]: WRITE('Comments are written by the owner and the jobs'),
  [`POST ${P}/sprints`]: SPRINT_WRITE,
  [`PATCH ${P}/sprints/:number`]: SPRINT_WRITE,
  // The owner's custom flags; the builtin set is seeded at cut-over, so no job needs to add one.
  [`POST ${P}/labels`]: OWNER_ONLY('Labels are the owner’s'),
  [`POST ${P}/items/:key/asks`]: {
    owner: false,
    member: false,
    job: roleDecisions((role) => !DEVELOPER_ROLES.has(role)),
    refusal: 'ask-role',
    detail: 'Questions to the owner are asked by a team role other than dev',
  },
  // R5 and threat-model invariant 1: the owner's decisions and wishes are never a job's write.
  [`POST ${P}/items/:key/decisions`]: OWNER_ONLY('Only the owner decides; a decision is never a job write'),
  [`POST ${P}/items/:key/requests`]: OWNER_ONLY('A request to the PM is the owner’s own wish'),
  // #462: masking the audit trail is incident response; no job rewrites history, its own included. #477: the same
  // route masks the item's comments, asks and request reasons, and a sprint's text has its own; the PM plans sprints
  // but does not scrub one.
  [`POST ${P}/items/:key/events/scrub`]: OWNER_ONLY('Only the owner scrubs an item’s history'),
  [`POST ${P}/sprints/:number/scrub`]: OWNER_ONLY('Only the owner scrubs a sprint’s text'),
  // #445: `backlog link-pr`; a developer links only an item it holds (`item-not-held`, judged by the route).
  [`POST ${P}/items/:key/pr-links`]: {
    owner: false,
    member: false,
    job: PR_LINKERS,
    refusal: 'pr-link-role',
    detail: 'A pull request is linked by the developer who opened it or by the orchestrator',
  },
  // ADR 0005: the PM answers a request, never silently; the record of who handled it is the job.
  [`POST ${P}/requests/:id/handled`]: {
    owner: false,
    member: false,
    job: PM_ONLY,
    refusal: 'request-handled-role',
    detail: 'Only the PM job answers a request',
  },
} as const satisfies Readonly<Record<string, TrackerRouteRule>>;

export type TrackerRoute = keyof typeof TRACKER_MATRIX;

/** The refusal of `actor` on a row, or `null` when the row admits it. Project scope is the middleware's. */
export function matrixRefusal(rule: TrackerRouteRule, actor: PolicyActor): TrackerRefusalType | null {
  const isAdmitted =
    actor.kind === 'owner' ? rule.owner : actor.kind === 'member' ? rule.member : rule.job[actor.role];
  return isAdmitted ? null : rule.refusal;
}

const MATRIX_PATTERNS = routePatternsOf(Object.keys(TRACKER_MATRIX) as TrackerRoute[]);

/**
 * Whether `method path` is a matrix route. The job identity is confined to these: every other `/api` route
 * refuses it before its own code runs (`jobScopeMiddleware`), so no GitHub-backed or registry route becomes a job's.
 *
 * `path` is `c.req.path`, the path the router matches: `createWorkerApp` routes with `strict: false`, which drops
 * one trailing slash before matching and before `c.req.path` is set. So this matches exactly, as the router does on
 * that path (#462): `/items/` arrives here as `/items` and is a matrix route; `/items//` arrives as `/items/`, which
 * no route matches, and is not.
 */
export function isTrackerMatrixRoute(method: string, path: string): boolean {
  return matchRoute(MATRIX_PATTERNS, method, path) !== null;
}

/**
 * The read models a job of the project reads besides the matrix (#445, architect note on #436 §5 item 6): the
 * plugin's `inbox show`, `digest` and board. Their handlers reach the project through `projects/lookup.ts` with the
 * request's scope, so a job sees its own project only (another is 404 `project-not-found`); every role reads them.
 * The identity is not a policy actor there: these routes write nothing.
 */
export const JOB_READ_MODEL_ROUTES = [
  `GET ${P}/inbox`,
  `GET ${P}/questions`,
  `GET ${P}/sprint`,
  // #687: the job's resolved team configuration, the one team-config route a job reaches (also a matrix `READ` row,
  // so `trackerAccess` judges its project and actor).
  `GET ${P}/team-config/resolved`,
] as const;

const READ_MODEL_PATTERNS = routePatternsOf([...JOB_READ_MODEL_ROUTES]);

/**
 * Matrix routes whose path a job shares with an owner-only handler, told apart by a query parameter (#529): the
 * `?state=` form of `GET …/requests` is the tracker's list, the bare path the owner's GitHub list (#219).
 */
const JOB_QUERY_REQUIRED: Partial<Readonly<Record<TrackerRoute, string>>> = {
  [`GET ${P}/requests`]: 'state',
};

/**
 * The writes of a job kind that is narrower than its role (#1553, ADR 0011 decision 12). A `chat` job reads the owner's
 * messages and every task text with a `pm` token, so it is assumed steerable: it reads what a `pm` job reads and
 * writes its replies and its chat actions, nothing else (no file link either, #1555). An allow-list: a write row added
 * to the matrix later is refused until it is listed.
 *
 * An `orchestrate` step, a developer's `task` and a `review` (#1567) write what their skills' commands write and no
 * more. The first two need comments for the reason of a status change; a review gives its verdict.
 */
const JOB_KIND_WRITES: ReadonlyMap<string, ReadonlyMap<TrackerRoute, RoutePattern>> = new Map([
  ['chat', routePatternsOf<TrackerRoute>([`POST ${P}/chat/replies`, `POST ${P}/chat/actions`])],
  [
    'orchestrate',
    routePatternsOf<TrackerRoute>([
      `PATCH ${P}/items/:key`,
      `PUT ${P}/items/:key/links/:kind/:target`,
      `POST ${P}/items/:key/comments`,
      `POST ${P}/prs/:number/reviews`,
      `POST ${P}/jobs/:id/children`,
    ]),
  ],
  [
    'task',
    routePatternsOf<TrackerRoute>([
      `PATCH ${P}/items/:key`,
      `POST ${P}/items/:key/comments`,
      `POST ${P}/items/:key/pr-links`,
    ]),
  ],
  ['review', routePatternsOf<TrackerRoute>([`POST ${P}/prs/:number/verdicts`])],
]);

/** Whether `method path` is a write the job's kind does not have, whatever its role's matrix row says. */
export function isRefusedToJobKind(jobKind: string | undefined, method: string, path: string): boolean {
  if (jobKind === undefined || method === 'GET' || method === 'HEAD') {
    return false;
  }
  const writes = JOB_KIND_WRITES.get(jobKind);
  return writes !== undefined && matchRoute(writes, method, path) === null;
}

/** The matrix row of `method path` when it refuses `role` itself: that row's answer then says more than the kind's. */
export function rowRefusingRole(role: JobRole, method: string, path: string): TrackerRouteRule | null {
  const route = matchRoute(MATRIX_PATTERNS, method, path);
  const rule: TrackerRouteRule | null = route === null ? null : TRACKER_MATRIX[route];
  return rule === null || rule.job[role] ? null : rule;
}

/**
 * Whether a job identity may reach `method path` at all: a matrix route (with its required query parameter, when
 * the row has one; `hasQuery` answers for the request) or one of the job's read models.
 */
export function isJobRoute(method: string, path: string, hasQuery: (name: string) => boolean): boolean {
  const route = matchRoute(MATRIX_PATTERNS, method, path);
  if (route !== null) {
    const required = JOB_QUERY_REQUIRED[route];
    return required === undefined || hasQuery(required);
  }
  return matchRoute(READ_MODEL_PATTERNS, method, path) !== null;
}
