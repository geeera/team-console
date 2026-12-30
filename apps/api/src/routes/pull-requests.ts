import { Hono } from 'hono';
import {
  REVIEW_REFUSED_COMMITS_MAX,
  REVIEW_TRIES_MAX,
  REVIEW_TRIES_PER_PULL_REQUEST_MAX,
  checkRequestReviewsInput,
  type PullRequestDto,
  type PullRequestItemsDto,
  type PullRequestListDto,
  type PullRequestSyncDto,
  type ReviewJobRole,
  type ReviewRequestDto,
} from '@shared/contracts';
import { withoutInvisibles } from '@shared/plain-text';
import { newUlid, problem, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import {
  ItemsRepo,
  JobsRepo,
  PullRequestsRepo,
  ReviewJobsRepo,
  currentResolvedViewOf,
  reviewDedupeKeyOf,
  reviewsAskable,
  roleEnqueueLimitsOf,
  type EnqueueOutcome,
  type JobRecord,
  type NewAuditEvent,
  type NewJob,
  type PullRequestRecord,
  type PullRequestRowState,
  type ProjectRow,
  type ReviewHistoryRecord,
} from '@worker/db';
import { cancelMovedReviews } from '@worker/orchestration';
import { isPullRequestState } from '@worker/vcs';
import { withJobTokenHold } from '../auth/job-auth';
import { liveOrchestratorParentOf, type JobActor } from '../jobs/parent-job';
import {
  policyActorOfContext,
  trackerAccess,
  trackerProjectOfContext,
} from '../auth/tracker-access.middleware';
import type { ApiEnv } from '../env';
import type { ApiGitHub } from '../github';
import { jsonBody } from '../json-body';
import { findProject, projectNotFound, repoOf, trackerProjectOf } from '../projects/lookup';
import type { OwnerConnectionSource } from '../projects/owner-connection';
import { syncPullRequest, syncPullRequests } from '../read-models/pull-request-sync';
import { repoIdOf } from '../read-models/repo-id';
import { invalid, keyPrefixOf, trackerWriteRefusal } from '../tracker/context';
import { itemSummaryDtoOf } from '../tracker/dto';
import { SMALL_WRITE_MAX_BYTES, pageOf, writeLimit } from '../tracker/http';
import { dispatchActionsJobs } from '../actions/dispatch';
import { actionsOnSubscription } from './dispatch-problems';
import { accountStopRefusal } from './accounts';
import { jobAuditOf, jobDtoOf, jobDtoViewOf } from './jobs';

type Context = WorkerContext<ApiEnv>;

const NUMBER = /^[1-9][0-9]{0,9}$/;

function pullRequestDtoOf(row: PullRequestRecord): PullRequestDto {
  return {
    number: row.number,
    title: withoutInvisibles(row.title),
    state: row.state,
    draft: row.draft,
    headRef: row.headRef,
    headSha: row.headSha,
    baseRef: row.baseRef,
    author: row.authorLogin,
    url: row.url,
    ci: row.ciState,
    ciStale: row.ciStale,
    updatedAt: row.updatedAt,
    syncedAt: row.syncedAt,
  };
}

/** `?fresh=1` or nothing; anything else is a 400 rather than silently a cached read. */
export function freshOf(c: Context): boolean | Response {
  const fresh = c.req.query('fresh');
  if (fresh === undefined) {
    return false;
  }
  return fresh === '1' ? true : invalid(c, 'query-invalid', 'fresh', 'fresh is 1 or absent');
}

/** `?state=open|closed|merged|all`, `open` by default. */
function stateOf(c: Context): PullRequestRowState | 'all' | Response {
  const state = c.req.query('state') ?? 'open';
  if (state === 'all' || isPullRequestState(state)) {
    return state;
  }
  return invalid(c, 'query-invalid', 'state', 'state is open, closed, merged or all');
}

/** The `:number` of the path, or the 400 that says it is not one. */
export function pullRequestNumberOf(c: Context): number | Response {
  const raw = c.req.param('number') ?? '';
  if (!NUMBER.test(raw)) {
    return problem(c, {
      type: 'pull-request-number',
      title: 'Not a pull request number',
      status: 400,
      detail: 'A pull request is named by its number',
    });
  }
  return Number(raw);
}

async function projectOf(c: Context): Promise<ProjectRow | Response> {
  const project = await findProject(c, c.req.param('slug') ?? '');
  return project ?? projectNotFound(c);
}

/**
 * A provider read on demand is the account's to ask for (T-2, #466): a job of the project reads the rows D1 holds,
 * never spends the budget (403 `fresh-role`). The owner and the members may.
 */
function freshRefusal(c: Context): Response | null {
  if (policyActorOfContext(c).kind !== 'job') {
    return null;
  }
  return problem(c, {
    type: 'fresh-role',
    title: 'Forbidden',
    status: 403,
    detail: 'A job reads the pull requests the console holds; a fresh read is the account’s',
  });
}

/**
 * A project's pull requests (#463, ADR 0008 row 3a) from `pull_requests`, which the hooks Worker keeps current from
 * signed deliveries. `?fresh=1` first reads the provider through the VCS adapter (read-only installation token,
 * budgeted) and writes what it read — a GET that writes D1, like the request read of #270: only the provider's own
 * state, never a body's, and nothing an authorisation reads. Behind the route matrix like the tracker reads.
 */
export function createPullRequestRoutes(
  github: ApiGitHub,
  owners: OwnerConnectionSource,
  now: () => number = () => Date.now(),
): Hono<WorkerHonoEnv<ApiEnv>> {
  const guard = {
    list: trackerAccess('GET /api/v1/projects/:slug/prs'),
    read: trackerAccess('GET /api/v1/projects/:slug/prs/:number'),
    reviews: trackerAccess('POST /api/v1/projects/:slug/prs/:number/reviews'),
    items: trackerAccess('GET /api/v1/projects/:slug/prs/:number/items'),
  };
  return new Hono<WorkerHonoEnv<ApiEnv>>()
    .get('/:slug/prs', guard.list, async (c) => {
      const state = stateOf(c);
      const page = pageOf(c);
      const fresh = freshOf(c);
      if (state instanceof Response) {
        return state;
      }
      if (page instanceof Response) {
        return page;
      }
      if (fresh instanceof Response) {
        return fresh;
      }
      const project = await projectOf(c);
      if (project instanceof Response) {
        return project;
      }
      let sync: PullRequestSyncDto | null = null;
      if (fresh) {
        const refused = freshRefusal(c);
        if (refused !== null) {
          return refused;
        }
        const repo = repoOf(c, project);
        if (repo instanceof Response) {
          return repo;
        }
        const repoId = await repoIdOf(c, github, owners, project, repo);
        if (repoId instanceof Response) {
          return repoId;
        }
        sync = await syncPullRequests(github, c.env, c.get('logger'), project, repo, repoId, now);
      }
      const result = await new PullRequestsRepo(c.env.DB).list(
        project.slug,
        state === 'all' ? {} : { state },
        page.after,
        page.limit,
      );
      const body: PullRequestListDto = {
        pullRequests: result.items.map(pullRequestDtoOf),
        next: result.next,
        sync,
      };
      c.header('Cache-Control', 'no-store');
      return c.json(body);
    })

    .get('/:slug/prs/:number', guard.read, async (c) => {
      const number = pullRequestNumberOf(c);
      const fresh = freshOf(c);
      if (number instanceof Response) {
        return number;
      }
      if (fresh instanceof Response) {
        return fresh;
      }
      const project = await projectOf(c);
      if (project instanceof Response) {
        return project;
      }
      const rows = new PullRequestsRepo(c.env.DB);
      let row = await rows.find(project.slug, number);
      if (fresh || row === null) {
        const refused = freshRefusal(c);
        if (refused !== null) {
          // A job gets the row the console holds, or its 404; the provider is not asked on its behalf.
          if (fresh) {
            return refused;
          }
        } else {
          const repo = repoOf(c, project);
          if (repo instanceof Response) {
            return repo;
          }
          const repoId = await repoIdOf(c, github, owners, project, repo);
          if (repoId instanceof Response) {
            return repoId;
          }
          if (await syncPullRequest(github, c.env, c.get('logger'), project, repo, repoId, number, now)) {
            row = await rows.find(project.slug, number);
          }
        }
      }
      if (row === null) {
        return problem(c, { type: 'pull-request-not-found', title: 'Pull request not found', status: 404 });
      }
      c.header('Cache-Control', 'no-store');
      return c.json(pullRequestDtoOf(row));
    })

    .get('/:slug/prs/:number/items', guard.items, async (c) => linkedItems(c))

    .post('/:slug/prs/:number/reviews', guard.reviews, writeLimit(SMALL_WRITE_MAX_BYTES), async (c) =>
      requestReviews(c, github),
    );
}

/**
 * `GET /api/v1/projects/:slug/prs/:number/items` (#627): the items linked to the pull request by `pr-linked` events
 * (`POST …/items/:key/pr-links`), with their labels, so the merge gate reads the console's links instead of the PR's
 * text. Answers from D1 alone: a pull request the mirror lacks, or one linked to nothing, is an empty page, never a
 * 404, so "no linked item" is one answer. `repo` lets the gate check the pull request belongs to the project (#628).
 */
async function linkedItems(c: Context): Promise<Response> {
  const number = pullRequestNumberOf(c);
  if (number instanceof Response) {
    return number;
  }
  const page = pageOf(c);
  if (page instanceof Response) {
    return page;
  }
  const row = trackerProjectOfContext(c);
  const result = await new ItemsRepo(c.env.DB).list(
    row.slug,
    { state: 'all', pullRequest: number },
    page.after,
    page.limit,
  );
  const keyPrefix = keyPrefixOf(trackerProjectOf(row));
  const body: PullRequestItemsDto = {
    number,
    provider: row.provider,
    repo: row.repo,
    items: result.items.map((item) => itemSummaryDtoOf(keyPrefix, item)),
    next: result.next,
  };
  c.header('Cache-Control', 'no-store');
  return c.json(body);
}

/** #612's refusal of a parent that is not a live orchestrator job (`liveOrchestratorParentOf`). */
async function parentJobOf(c: Context, actor: JobActor, slug: string): Promise<JobRecord | Response> {
  const parent = await liveOrchestratorParentOf(c.env.DB, actor, slug);
  if (parent !== null) {
    return parent;
  }
  c.get('logger').warn('review request refused', { type: 'review-lineage', reason: 'parent-not-live' });
  return problem(c, {
    type: 'review-lineage',
    title: 'Forbidden',
    status: 403,
    detail: 'Reviews are requested by a claimed or running orchestrator job of the project',
    extensions: { reason: 'parent-not-live' },
  });
}

/** Why a run gets no further review of a role (#1636, #1567); the owner may still ask. */
type ReviewRepeatReason = 'verdict-given' | 'tries-used' | 'tries-used-in-all' | 'rounds-used';

interface ReviewRepeat {
  readonly role: ReviewJobRole;
  readonly reason: ReviewRepeatReason;
}

const REPEAT_TEXT: Readonly<Record<ReviewRepeatReason, string>> = {
  'verdict-given': 'gave its verdict on this commit',
  'tries-used': `ended ${String(REVIEW_TRIES_MAX)} times without a verdict on this commit`,
  'tries-used-in-all': `ended ${String(REVIEW_TRIES_PER_PULL_REQUEST_MAX)} times without a verdict on this pull request`,
  'rounds-used': `asked for changes on ${String(REVIEW_REFUSED_COMMITS_MAX)} commits of this pull request`,
};

function repeatReasonOf(history: ReviewHistoryRecord): ReviewRepeatReason | null {
  if (history.hasVerdict) {
    return 'verdict-given';
  }
  if (history.refusedCommits >= REVIEW_REFUSED_COMMITS_MAX) {
    return 'rounds-used';
  }
  if (history.ended >= REVIEW_TRIES_MAX) {
    return 'tries-used';
  }
  return history.endedWithoutVerdict >= REVIEW_TRIES_PER_PULL_REQUEST_MAX ? 'tries-used-in-all' : null;
}

/** The roles a run may not ask again, live reviews aside. */
async function repeatsOf(
  c: Context,
  pull: PullRequestRecord,
  roles: readonly ReviewJobRole[],
): Promise<ReviewRepeat[]> {
  const reviews = new ReviewJobsRepo(c.env.DB);
  const refusals = await Promise.all(
    roles.map(async (role): Promise<ReviewRepeat[]> => {
      const reason = repeatReasonOf(await reviews.historyOf(pull, role));
      return reason === null ? [] : [{ role, reason }];
    }),
  );
  return refusals.flat();
}

function reviewRepeated(c: Context, number: number, refused: readonly ReviewRepeat[]): Response {
  c.get('logger').warn('review request refused', {
    type: 'review-repeated',
    pr: number,
    refused: refused.map(({ role, reason }) => `${role}:${reason}`).join(','),
  });
  const rolesOf = (...reasons: readonly ReviewRepeatReason[]): string[] =>
    refused.filter(({ reason }) => reasons.includes(reason)).map(({ role }) => role);
  const reviews = refused.map(({ role, reason }) => `the ${role} review ${REPEAT_TEXT[reason]}`).join('; ');
  return problem(c, {
    type: 'review-repeated',
    title: 'Conflict',
    status: 409,
    detail: `No review again: ${reviews}. Nothing was requested. Do not ask for it again: name the pull request for the owner, who can ask for a repeat`,
    extensions: {
      verdictGiven: rolesOf('verdict-given'),
      triesUsed: rolesOf('tries-used', 'tries-used-in-all'),
      roundsUsed: rolesOf('rounds-used'),
    },
  });
}

/**
 * `POST /api/v1/projects/:slug/prs/:number/reviews` (#612, `pr request-reviews` of `slot-qa`): one `review` job per
 * requested role, bound to the pull request's head and base as the console holds them (never the request's). Asked by
 * an orchestrator job, the parent of the reviews, or by the owner (#1636; no parent). The request carries roles alone,
 * no text (#1567). Live reviews of an earlier head or base are cancelled first, so a repeat never answers one. A
 * repeat while the jobs are live answers them (200); a request that adds a role enqueues only the new one (201).
 *
 * A run does not get a review again on the same head and base once the role's verdict is recorded, or after
 * `REVIEW_TRIES_MAX` that ended without one: 409 `review-repeated`, nothing enqueued for any role (#1636). "Changes
 * requested" refuses it on the head whatever the base, until a review the owner asked for answers (#1567). Across commits
 * a run stops at `REVIEW_REFUSED_COMMITS_MAX` with changes requested and `REVIEW_TRIES_PER_PULL_REQUEST_MAX` without a
 * verdict, both counted anew once a review the owner asked for afterwards gives its verdict.
 */
async function requestReviews(c: Context, github: ApiGitHub): Promise<Response> {
  const actor = policyActorOfContext(c);
  if (actor.kind !== 'job' && actor.kind !== 'owner') {
    // The matrix row admits the orchestrator job and the owner; anything else reaching here is a bug, never an open door.
    throw new Error('a review request reached the handler from neither a job nor the owner');
  }
  const number = pullRequestNumberOf(c);
  if (number instanceof Response) {
    return number;
  }
  const row = trackerProjectOfContext(c);
  const notCutOver = trackerWriteRefusal(c, trackerProjectOf(row));
  if (notCutOver !== null) {
    return notCutOver;
  }
  const input = checkRequestReviewsInput(await jsonBody(c));
  if (!input.ok) {
    return invalid(c, 'review-request-invalid', input.field, input.detail);
  }
  const { roles } = input.value;
  const parent = actor.kind === 'job' ? await parentJobOf(c, actor, row.slug) : null;
  if (parent instanceof Response) {
    return parent;
  }
  const stopped = parent === null ? await accountStopRefusal(c, row.account_id) : null;
  if (stopped !== null) {
    return stopped;
  }
  const pull = await new PullRequestsRepo(c.env.DB).gateTargetOf(row.slug, number);
  if (pull === null) {
    return problem(c, { type: 'pull-request-not-found', title: 'Pull request not found', status: 404 });
  }
  if (pull.state !== 'open') {
    return problem(c, {
      type: 'pull-request-not-open',
      title: 'The pull request is not open',
      status: 409,
      detail: 'Reviews are requested on an open pull request only',
    });
  }
  if (pull.headFork === true) {
    return problem(c, {
      type: 'pull-request-fork',
      title: 'The head lives in a fork',
      status: 409,
      detail: 'A head from a fork is never reviewed by the team',
    });
  }
  const keyOf = (role: ReviewJobRole): string => reviewDedupeKeyOf(row.slug, number, pull.headSha, role);
  await cancelMovedReviews(c.env.DB, c.get('logger'), row.slug, new Date());
  const jobs = new JobsRepo(c.env.DB);
  const live = new Set(
    (await jobs.findLiveByDedupeKeys(row.slug, roles.map(keyOf))).map((job) => job.dedupeKey),
  );
  const wanted = roles.filter((role) => !live.has(keyOf(role)));
  // The owner may ask for a repeat by hand, so their request is never refused as one.
  const repeats = parent === null ? [] : await repeatsOf(c, pull, wanted);
  if (repeats.length > 0) {
    return reviewRepeated(c, number, repeats);
  }
  // #684: each review job takes its role's `max_minutes` as configured now (qa, reviewer and security are never off).
  const view = await currentResolvedViewOf(c.env.DB, row.slug);
  const now = new Date();
  const at = now.toISOString();
  const entries = wanted.map((role): { readonly job: NewJob; readonly audit: NewAuditEvent } => {
    const id = newUlid(now.getTime());
    return {
      job: {
        id,
        accountId: row.account_id,
        projectSlug: row.slug,
        kind: 'review',
        role,
        payload: { pr: number, head_sha: pull.headSha, base_ref: pull.baseRef, role },
        priority: 1,
        // ADR 0006: the requester is named as the job it is (`job:<id>`); `parentJobId` is the same job (#1102).
        requestedBy: parent === null ? 'owner' : `job:${parent.id}`,
        dedupeKey: keyOf(role),
        needsLocal: false,
        maxMinutes: roleEnqueueLimitsOf(view, role, null).maxMinutes,
        at,
        ...(parent === null ? {} : { parentJobId: parent.id }),
      },
      // Ids and enums only (CLAUDE.md).
      audit: jobAuditOf(c, row.account_id, at, 'job.dispatched', id, {
        kind: 'review',
        role,
        pr: number,
        ...(parent === null ? {} : { parent: parent.id }),
        slug: row.slug,
      }),
    };
  });
  // The parent job is judged again inside the batch (#580): a narrowing, revoke or cancel since authentication wins.
  const unanswered = parent === null ? [] : [reviewsAskable(pull, wanted)];
  let enqueued: EnqueueOutcome | Response;
  try {
    enqueued = await withJobTokenHold(c, now, (hold) => jobs.enqueueAll(entries, hold, unanswered));
  } catch (error: unknown) {
    // A verdict recorded since `repeats` was read fails the batch: the same refusal then, any other failure as it is.
    const answered = parent === null ? [] : await repeatsOf(c, pull, wanted);
    if (answered.length > 0) {
      return reviewRepeated(c, number, answered);
    }
    throw error;
  }
  if (enqueued instanceof Response) {
    return enqueued;
  }
  if (enqueued === 'job-exists') {
    // A concurrent request for the same head and role won between the read and the write; a retry answers its job.
    return problem(c, {
      type: 'job-exists',
      title: 'Conflict',
      status: 409,
      detail: 'A review of this head by one of these roles was requested at the same time; retry to read it',
    });
  }
  if (enqueued === 'access-source-hosted') {
    return actionsOnSubscription(c);
  }
  // #670: the review jobs this request created are dispatched now when the project runs on GitHub Actions.
  const created = new Set(entries.map((entry) => entry.job.id));
  await dispatchActionsJobs(
    { env: c.env, github, logger: c.get('logger') },
    (await jobs.findLiveByDedupeKeys(row.slug, roles.map(keyOf))).filter((job) => created.has(job.id)),
  );
  const byKey = new Map(
    (await jobs.findLiveByDedupeKeys(row.slug, roles.map(keyOf))).map((job) => [job.dedupeKey, job] as const),
  );
  // A created job whose dispatch failed is no longer live; the caller still sees it, `failed`.
  for (const id of created) {
    const job = await jobs.findById(id);
    if (job !== null && !byKey.has(job.dedupeKey)) {
      byKey.set(job.dedupeKey, job);
    }
  }
  const body: ReviewRequestDto = {
    number,
    headSha: pull.headSha,
    jobs: roles.flatMap((role) => {
      const job = byKey.get(keyOf(role));
      return job === undefined ? [] : [jobDtoOf(job, jobDtoViewOf(c, row))];
    }),
  };
  c.get('logger').info('review jobs requested', {
    slug: row.slug,
    pr: number,
    roles: roles.join(','),
    created: entries.length,
  });
  c.header('Cache-Control', 'no-store');
  return c.json(body, entries.length > 0 ? 201 : 200);
}
