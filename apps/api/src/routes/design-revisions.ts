import { Hono } from 'hono';
import {
  DESIGN_REVISION_BODY_MAX_BYTES,
  DESIGN_REVISION_LIST_MAX,
  DESIGN_REVISION_WORDS_MAX_BYTES,
  KIND_NOT_RUN,
  applyDesignOps,
  checkDesignRevisionInput,
  checkDesignRevisionOutcome,
  designRevisionTextsOf,
  designRevisionWordsOf,
  isDesignTarget,
  isUlid,
  roleOfJobKind,
  type DesignRevisionDto,
  type DesignRevisionListDto,
} from '@shared/contracts';
import { designRevisionRequestComment } from '@shared/owner-grammar';
import { findSecretInText } from '@shared/redaction';
import { errorFieldsOf, newUlid, problem, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import {
  DesignRevisionsRepo,
  JobsRepo,
  OrchestrationRepo,
  RunnerRefusedKindsRepo,
  currentResolvedViewOf,
  roleEnqueueLimitsOf,
  type DesignRevisionRecord,
  type ProjectRow,
} from '@worker/db';
import { dispatchActionsJob } from '../actions/dispatch';
import type { Identity } from '../auth/auth.types';
import { holdsItem } from '../auth/policy';
import { isOwnerIdentity, ownerOnlyRefusal } from '../auth/owner-only.middleware';
import {
  policyActorOfContext,
  trackerAccess,
  trackerProjectOfContext,
} from '../auth/tracker-access.middleware';
import type { ApiEnv } from '../env';
import type { ApiGitHub } from '../github';
import { jsonBody } from '../json-body';
import { ownerWriter } from '../owner/owner-writer';
import { postOwnerAnswer } from '../owner/post-owner-answer';
import { repoOf } from '../projects/lookup';
import { ownerLanguageOf } from '../projects/project-yml';
import { DesignReads } from '../read-models/design-reads';
import { ProjectReads } from '../read-models/project-reads';
import { SMALL_WRITE_MAX_BYTES, writeLimit } from '../tracker/http';
import { jobAuditOf } from './jobs';

type Context = WorkerContext<ApiEnv>;

const P = '/api/v1/projects/:slug';
// An issue number as GitHub assigns them, as the design reads take it.
const ISSUE_NUMBER = /^[1-9][0-9]{0,8}$/;

function dtoOf(record: DesignRevisionRecord): DesignRevisionDto {
  return {
    id: record.id,
    issue: record.issue,
    round: record.round,
    baseSha: record.baseSha,
    ops: record.ops,
    comments: record.comments,
    note: record.note,
    words: record.words,
    state: record.state,
    outcomeCommit: record.outcomeCommit,
    outcomeText: record.outcomeText,
    requestUrl: record.requestUrl,
    createdAt: record.createdAt,
    closedAt: record.closedAt,
  };
}

const notFound = (c: Context): Response =>
  problem(c, { type: 'design-revision-not-found', title: 'No such design revision', status: 404 });

const invalid = (c: Context, field: string, detail: string): Response =>
  problem(c, {
    type: 'design-revision-invalid',
    title: 'Invalid request',
    status: 422,
    detail,
    extensions: { field },
  });

function issueOf(c: Context): number | null {
  const raw = c.req.param('issue') ?? '';
  return ISSUE_NUMBER.test(raw) ? Number(raw) : null;
}

/** The issue and, on `/:id` routes, a well-formed revision id; anything else is the same 404 as a missing row. */
function targetOf(c: Context): { issue: number; id: string } | null {
  const issue = issueOf(c);
  const id = c.req.param('id') ?? '';
  return issue === null || !isUlid(id) ? null : { issue, id };
}

/**
 * A job reads and answers only the revisions of an issue its payload holds (#1266, S6 SECURITY); the owner reads every
 * issue's. The matrix row has admitted only the owner and the project's `ui-designer` job by now.
 */
function heldIssueRefusal(c: Context, issue: number): Response | null {
  const actor = policyActorOfContext(c);
  if (actor.kind !== 'job' || holdsItem(actor, issue)) {
    return null;
  }
  c.get('logger').warn('design revision refused', { type: 'design-revision-role', reason: 'item-not-held' });
  return problem(c, {
    type: 'design-revision-role',
    title: 'Forbidden',
    status: 403,
    detail: 'A revision is read and answered by the ui-designer job that holds its issue',
    extensions: { reason: 'item-not-held' },
  });
}

/**
 * Owner text is stored and later read by a job (#1171 SECURITY): a credential in it is refused as 422 `body-secret`,
 * naming the member and the kind of secret, never the value. Unlike `bodySecretRefusal`, the owner is judged too.
 */
function secretRefusal(c: Context, texts: Readonly<Record<string, string>>): Response | null {
  for (const [field, text] of Object.entries(texts)) {
    const kind = findSecretInText(text);
    if (kind !== null) {
      c.get('logger').warn('design revision refused', { type: 'body-secret', field, kind });
      return problem(c, {
        type: 'body-secret',
        title: 'The text carries a secret',
        status: 422,
        detail: 'Remove the credential from the text; a revision never stores one',
        extensions: { field, kind },
      });
    }
  }
  return null;
}

/**
 * Design revisions (#1171, #780 S6; addendum §4), behind the route matrix:
 * - `POST …/designs/:issue/revisions` (the environment owner, who owns the account): checks the ops against the round's
 *   document at the head the console read, stores the revision, then asks the designer with one comment on the
 *   issue on the owner's token (the owner-request path), carrying the diff in words;
 * - `GET …/designs/:issue/revisions[/:id]` (the owner, and the project's `ui-designer` job holding the issue);
 * - `POST …/revisions/:id/withdraw` (the owner), which also cancels the revision's still-queued job;
 * - `POST …/revisions/:id/outcome` (the `ui-designer` job holding the issue): `applied {commit}` or `question {text}`,
 *   409 once the revision is not open.
 * A member gets 403 on every route. Audit rows and logs carry ids and counts only, never the owner's or the agent's
 * text.
 */
export function createDesignRevisionRoutes(github: ApiGitHub): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>()
    .get('/:slug/designs/:issue/revisions', trackerAccess(`GET ${P}/designs/:issue/revisions`), async (c) => {
      const issue = issueOf(c);
      if (issue === null) {
        return notFound(c);
      }
      const refusal = heldIssueRefusal(c, issue);
      if (refusal !== null) {
        return refusal;
      }
      const records = await new DesignRevisionsRepo(c.env.DB).listFor(
        trackerProjectOfContext(c).slug,
        issue,
        DESIGN_REVISION_LIST_MAX,
      );
      c.header('Cache-Control', 'no-store');
      return c.json({ revisions: records.map(dtoOf) } satisfies DesignRevisionListDto);
    })
    .get(
      '/:slug/designs/:issue/revisions/:id',
      trackerAccess(`GET ${P}/designs/:issue/revisions/:id`),
      async (c) => {
        const target = targetOf(c);
        if (target === null) {
          return notFound(c);
        }
        const refusal = heldIssueRefusal(c, target.issue);
        if (refusal !== null) {
          return refusal;
        }
        const record = await new DesignRevisionsRepo(c.env.DB).find(
          trackerProjectOfContext(c).slug,
          target.issue,
          target.id,
        );
        if (record === null) {
          return notFound(c);
        }
        c.header('Cache-Control', 'no-store');
        return c.json(dtoOf(record));
      },
    )
    .post(
      '/:slug/designs/:issue/revisions',
      trackerAccess(`POST ${P}/designs/:issue/revisions`),
      writeLimit(DESIGN_REVISION_BODY_MAX_BYTES),
      async (c) => create(c, github),
    )
    .post(
      '/:slug/designs/:issue/revisions/:id/withdraw',
      trackerAccess(`POST ${P}/designs/:issue/revisions/:id/withdraw`),
      writeLimit(SMALL_WRITE_MAX_BYTES),
      async (c) => withdraw(c),
    )
    .post(
      '/:slug/designs/:issue/revisions/:id/outcome',
      trackerAccess(`POST ${P}/designs/:issue/revisions/:id/outcome`),
      writeLimit(SMALL_WRITE_MAX_BYTES * 2),
      async (c) => answer(c),
    );
}

async function create(c: Context, github: ApiGitHub): Promise<Response> {
  const project = trackerProjectOfContext(c);
  const issue = issueOf(c);
  if (issue === null) {
    return notFound(c);
  }
  const input = checkDesignRevisionInput(await jsonBody(c));
  if (!input.ok) {
    return invalid(c, input.field, input.detail);
  }
  const secret = secretRefusal(c, designRevisionTextsOf(input.value));
  if (secret !== null) {
    return secret;
  }
  // The request comment is written on the environment owner's GitHub token (#482): only that owner sends one. Judged
  // after the body, before anything is read, so every owner hears the same answer about a malformed revision.
  if (!isOwnerIdentity(c.get('identity'), c.env)) {
    return ownerOnlyRefusal(c, 'A design revision is sent on the environment owner’s GitHub connection');
  }
  const repo = repoOf(c, project);
  if (repo instanceof Response) {
    return repo;
  }
  const logger = c.get('logger');
  // D1 only: no connection is 403 github-owner-not-connected before GitHub is asked anything.
  await (await github.ownerConnection(c.env, logger)).account();
  const installation = await github.connect(c.env);
  const reads = new ProjectReads(github, c.env, project, repo, github.now, installation);
  const manifest = await new DesignReads(
    github,
    c.env,
    project,
    repo,
    reads,
    c.env.DB,
    logger,
    github.now,
  ).manifest(issue);
  const live = manifest.doc;
  if (live === null || manifest.sha !== input.value.baseSha || live.round !== input.value.round) {
    // The console reloads at the new head and offers what still applies (addendum §6 L8).
    return problem(c, {
      type: 'design-moved',
      title: 'The design changed meanwhile',
      status: 409,
      detail: 'Reload the design and send the revision again',
      extensions: { sha: manifest.sha, round: live?.round ?? null },
    });
  }
  const applied = applyDesignOps(live.document, input.value.ops);
  if (!applied.ok) {
    return invalid(
      c,
      applied.index === null ? 'ops' : `ops[${String(applied.index)}]`,
      `The change does not fit the round: ${applied.detail}`,
    );
  }
  const strayComment = input.value.comments.findIndex(
    (comment) => !isDesignTarget(live.document, comment.target),
  );
  if (strayComment !== -1) {
    return invalid(c, `comments[${String(strayComment)}].target`, 'No such frame or block in the round');
  }

  const now = new Date(github.now());
  const at = now.toISOString();
  const id = newUlid(now.getTime());
  const counts = { ops: input.value.ops.length, comments: input.value.comments.length };
  const fields = { slug: project.slug, issue, revision: id, ...counts };
  const revisions = new DesignRevisionsRepo(c.env.DB);
  const words = designRevisionWordsOf(live.document, applied.facts, input.value.comments);
  if (new TextEncoder().encode(JSON.stringify(words)).length > DESIGN_REVISION_WORDS_MAX_BYTES) {
    return invalid(c, 'ops', 'The revision is too large to describe; send it in parts');
  }
  const created = await revisions.create(
    {
      id,
      accountId: project.account_id,
      projectSlug: project.slug,
      issue,
      ...input.value,
      words,
      createdBy: jobAuditOf(c, project.account_id, at, 'design-revision.created', id, {}).actor,
      createdAt: at,
    },
    jobAuditOf(c, project.account_id, at, 'design-revision.created', id, {
      revision: id,
      slug: project.slug,
      issue,
      round: input.value.round,
      ...counts,
    }),
  );
  if (created === 'open-exists') {
    return problem(c, {
      type: 'design-revision-open',
      title: 'A revision is waiting for the designer',
      status: 409,
      detail: 'Wait for its answer or withdraw it first',
    });
  }

  const file = await reads.projectYmlFile();
  const body = designRevisionRequestComment({
    id,
    issue,
    round: input.value.round,
    ...counts,
    words,
    language: file === null || file.text === null ? 'ru' : ownerLanguageOf(file.text),
  });
  const target = { repo, registered: project.repo, number: issue, body, kind: 'request' as const };
  const takeBack = async (cause: string): Promise<void> => {
    const closedAt = new Date(github.now()).toISOString();
    await revisions.withdraw(
      project.slug,
      issue,
      id,
      closedAt,
      jobAuditOf(c, project.account_id, closedAt, 'design-revision.withdrawn', id, { revision: id, cause }),
    );
  };
  let outcome: Awaited<ReturnType<typeof postOwnerAnswer>>;
  try {
    outcome = await postOwnerAnswer(c, github, target, {
      writer: async () => ownerWriter(c.env, logger, github, installation, target),
      recheck: async () => null,
      fields,
    });
  } catch (error: unknown) {
    // No designer was asked: the revision does not wait for one. The owner sends it again.
    logger.warn('design revision request failed; the revision is withdrawn', {
      ...fields,
      error: errorFieldsOf(error),
    });
    await takeBack('request-failed');
    throw error;
  }
  if (outcome.kind === 'in-progress' || outcome.kind === 'refused') {
    await takeBack('request-refused');
    return outcome.kind === 'refused'
      ? outcome.response
      : problem(c, {
          type: 'request-in-progress',
          title: 'The same request is being written',
          status: 409,
          retryAfter: 2,
        });
  }
  try {
    await revisions.recordRequest(id, outcome.write.commentId, outcome.write.url);
  } catch (error: unknown) {
    // The comment exists and the revision is stored: an error would invite a second request. The link is missing only.
    logger.error('design revision requested but the link was not recorded', {
      ...fields,
      error: errorFieldsOf(error),
    });
  }
  try {
    await queueDesigner(c, github, project, { id, issue, round: input.value.round }, fields);
  } catch (error: unknown) {
    // #1263: the revision and its request comment stand, so the save is 201. The owner sees the revision waiting and
    // may withdraw it; a 500 here would only meet 409 design-revision-open on the retry.
    logger.error('design revision not queued', { ...fields, reason: 'error', error: errorFieldsOf(error) });
  }
  logger.info('design revision created', fields);
  const record = await revisions.find(project.slug, issue, id);
  if (record === null) {
    throw new Error('a design revision vanished after it was written');
  }
  c.header('Cache-Control', 'no-store');
  return c.json(dtoOf(record), 201);
}

/** One `design-revision` job per revision: the dedupe key keeps a retry of the same revision from queueing twice. */
export function designRevisionDedupeKeyOf(slug: string, revision: string): string {
  return `design-revision:${slug}:${revision}`;
}

/**
 * Queues the project's `ui-designer` to apply the revision (#1172, #780 S7): a `design-revision` job holding the issue,
 * its payload the revision's id and round (ids only; the job reads the revision's text from the route). The request
 * comment is already on the issue, so the revision stands even when no job can be queued (the role is switched off,
 * Actions on a subscription): the owner sees it waiting and may withdraw it. Never an error to the owner's save: the
 * caller logs a throw as `design revision not queued` and answers 201. A failed Actions dispatch after the job is
 * queued is logged here; the job stays queued for the Cron's dispatch sweep.
 */
async function queueDesigner(
  c: Context,
  github: ApiGitHub,
  project: ProjectRow,
  revision: { readonly id: string; readonly issue: number; readonly round: string },
  fields: Readonly<Record<string, string | number>>,
): Promise<void> {
  const logger = c.get('logger');
  const role = roleOfJobKind('design-revision', null);
  const limits = roleEnqueueLimitsOf(await currentResolvedViewOf(c.env.DB, project.slug), role, null);
  if (!limits.enabled) {
    logger.warn('design revision not queued', { ...fields, reason: 'role-disabled' });
    return;
  }
  const now = new Date(github.now());
  const at = now.toISOString();
  if (await new RunnerRefusedKindsRepo(c.env.DB).isBlocked(project.slug, 'design-revision', at)) {
    logger.warn('design revision not queued', { ...fields, reason: KIND_NOT_RUN });
    return;
  }
  const jobId = newUlid(now.getTime());
  const jobs = new JobsRepo(c.env.DB);
  const outcome = await jobs.enqueue(
    {
      id: jobId,
      accountId: project.account_id,
      projectSlug: project.slug,
      kind: 'design-revision',
      role,
      payload: { items: [revision.issue], revision: revision.id, round: revision.round },
      priority: 1,
      requestedBy: 'owner',
      dedupeKey: designRevisionDedupeKeyOf(project.slug, revision.id),
      needsLocal: false,
      maxMinutes: limits.maxMinutes,
      at,
    },
    jobAuditOf(c, project.account_id, at, 'job.dispatched', jobId, {
      kind: 'design-revision',
      role,
      items: [revision.issue],
      revision: revision.id,
      slug: project.slug,
    }),
  );
  if (outcome !== 'ok') {
    logger.warn('design revision not queued', { ...fields, reason: outcome });
    return;
  }
  logger.info('design revision queued', { ...fields, job: jobId });
  try {
    const queued = await jobs.findInProject(project.slug, jobId);
    if (queued?.dispatch === 'actions') {
      await dispatchActionsJob({ env: c.env, github, logger }, jobId);
    }
  } catch (error: unknown) {
    logger.error('design revision dispatch failed', { ...fields, job: jobId, error: errorFieldsOf(error) });
  }
}

async function withdraw(c: Context): Promise<Response> {
  const project = trackerProjectOfContext(c);
  const target = targetOf(c);
  if (target === null) {
    return notFound(c);
  }
  const at = new Date().toISOString();
  const revisions = new DesignRevisionsRepo(c.env.DB);
  const closed = await revisions.withdraw(
    project.slug,
    target.issue,
    target.id,
    at,
    jobAuditOf(c, project.account_id, at, 'design-revision.withdrawn', target.id, {
      revision: target.id,
      slug: project.slug,
      issue: target.issue,
      cause: 'owner',
    }),
  );
  if (closed === 'closed') {
    await cancelQueuedDesigner(c, project, target);
  }
  return closedResponse(c, closed, revisions, project.slug, target);
}

/**
 * A withdrawn revision leaves its job nothing to do (#1263): a still-queued `design-revision` job is cancelled, so it
 * never takes a runner slot. A claimed or running one keeps its lease, and its answer meets 409
 * `design-revision-closed`. Never an error to the withdrawal, which has closed the revision already.
 */
async function cancelQueuedDesigner(
  c: Context,
  project: ProjectRow,
  target: { readonly issue: number; readonly id: string },
): Promise<void> {
  const logger = c.get('logger');
  const fields = { slug: project.slug, issue: target.issue, revision: target.id };
  try {
    const live = await new JobsRepo(c.env.DB).findLiveByDedupeKeys(project.slug, [
      designRevisionDedupeKeyOf(project.slug, target.id),
    ]);
    for (const job of live) {
      if (job.state !== 'queued') {
        logger.info('design revision job left running', { ...fields, job: job.id, state: job.state });
        continue;
      }
      const at = new Date().toISOString();
      // Only while still queued, in the UPDATE: a claim since the read above keeps the job running.
      const cancelled = await new OrchestrationRepo(c.env.DB).cancelQueued(
        project.slug,
        job.id,
        at,
        'revision-withdrawn',
        jobAuditOf(c, project.account_id, at, 'job.cancelled', job.id, {
          kind: 'design-revision',
          slug: project.slug,
          revision: target.id,
          cause: 'revision-withdrawn',
        }),
      );
      logger.info('design revision job cancelled', { ...fields, job: job.id, cancelled });
    }
  } catch (error: unknown) {
    logger.error('design revision job not cancelled', { ...fields, error: errorFieldsOf(error) });
  }
}

async function answer(c: Context): Promise<Response> {
  const actor = policyActorOfContext(c);
  const identity = c.get('identity');
  if (actor.kind !== 'job' || identity.kind !== 'job') {
    // The matrix row admits the `ui-designer` job only; anything else reaching here is a bug, never an open door.
    throw new Error('a design revision outcome reached the handler without a job actor');
  }
  const project = trackerProjectOfContext(c);
  const target = targetOf(c);
  if (target === null) {
    return notFound(c);
  }
  const refusal = heldIssueRefusal(c, target.issue);
  if (refusal !== null) {
    return refusal;
  }
  const input = checkDesignRevisionOutcome(await jsonBody(c));
  if (!input.ok) {
    return invalid(c, input.field, input.detail);
  }
  if ('question' in input.value) {
    const secret = secretRefusal(c, { 'question.text': input.value.question.text });
    if (secret !== null) {
      return secret;
    }
  }
  const at = new Date().toISOString();
  const revisions = new DesignRevisionsRepo(c.env.DB);
  const closed = await revisions.answer(
    project.slug,
    target.issue,
    target.id,
    input.value,
    { id: actor.jobId, tokenHash: jobTokenHashOf(identity) },
    at,
    jobAuditOf(c, project.account_id, at, 'design-revision.answered', target.id, {
      revision: target.id,
      slug: project.slug,
      issue: target.issue,
      outcome: 'applied' in input.value ? 'applied' : 'question',
      job: actor.jobId,
    }),
  );
  return closedResponse(c, closed, revisions, project.slug, target);
}

/**
 * The token the job called with, judged again in the UPDATE. A real job always carries one; only the local stand-in
 * (`trackerAccess` admits it on the local bypass alone) has none, and then the running job row is the whole check.
 */
function jobTokenHashOf(identity: Extract<Identity, { kind: 'job' }>): string | null {
  if (identity.source === 'token') {
    if (identity.tokenHash === undefined) {
      throw new Error('a job token reached the outcome route without its hash');
    }
    return identity.tokenHash;
  }
  return null;
}

async function closedResponse(
  c: Context,
  closed: Awaited<ReturnType<DesignRevisionsRepo['withdraw']>>,
  revisions: DesignRevisionsRepo,
  slug: string,
  target: { readonly issue: number; readonly id: string },
): Promise<Response> {
  switch (closed) {
    case 'not-found':
      return notFound(c);
    case 'not-open':
      return problem(c, {
        type: 'design-revision-closed',
        title: 'Conflict',
        status: 409,
        detail: 'The revision was answered or withdrawn already',
      });
    case 'job-not-live':
      return problem(c, {
        type: 'job-finished',
        title: 'Conflict',
        status: 409,
        detail: 'The ui-designer job is no longer running',
      });
    case 'closed':
      break;
  }
  const record = await revisions.find(slug, target.issue, target.id);
  if (record === null) {
    throw new Error('a design revision vanished after it was closed');
  }
  c.get('logger').info('design revision closed', {
    slug,
    issue: target.issue,
    revision: target.id,
    state: record.state,
  });
  c.header('Cache-Control', 'no-store');
  return c.json(dtoOf(record));
}
