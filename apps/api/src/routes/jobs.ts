import { Hono } from 'hono';
import {
  checkCreateJobInput,
  checkRunnerPolicy,
  isJobKindBeforeCutover,
  isDesignRevisionTargetDto,
  isJobState,
  isReviewTargetDto,
  isUlid,
  JOB_COST_METRIC_KEYS,
  roleOfJobKind,
  runnerIdsOfPolicy,
  type DesignRevisionTargetDto,
  type JobDto,
  type JobEventListDto,
  type JobHeldDto,
  type JobKind,
  type JobListDto,
  type ReviewTargetDto,
  type RunnerPolicyDto,
} from '@shared/contracts';
import {
  newUlid,
  problem,
  type ProblemExtensionValue,
  type WorkerContext,
  type WorkerHonoEnv,
} from '@worker/core';
import {
  AccountsRepo,
  JobsRepo,
  ProjectsRepo,
  RunnerRefusedKindsRepo,
  RunnersRepo,
  effectivePolicyOf,
  currentResolvedViewOf,
  roleEnqueueLimitsOf,
  type JobRecord,
  type NewAuditEvent,
  type ProjectRow,
} from '@worker/db';
import { dispatchActionsJob } from '../actions/dispatch';
import { heldOfJobs } from '../jobs/job-held';
import { chatDedupeKeyOf } from '../chat/chat-wake';
import { isJobRole } from '../auth/job-roles';
import { orchestratorDedupeKeyOf } from '@worker/orchestration';
import type { ApiGitHub } from '../github';
import { actionsOnSubscription, kindNotRun } from './dispatch-problems';
import { auditActorOf } from '../auth/scope';
import {
  policyActorOfContext,
  trackerAccess,
  trackerProjectOfContext,
} from '../auth/tracker-access.middleware';
import type { ApiEnv } from '../env';
import { jsonBody } from '../json-body';
import { canManageProject, trackerProjectOf } from '../projects/lookup';
import { trackerWriteRefusal } from '../tracker/context';
import { PAGE_MAX, SMALL_WRITE_MAX_BYTES, writeLimit } from '../tracker/http';
import { accountStopRefusal } from './accounts';

type Context = WorkerContext<ApiEnv>;

const P = '/api/v1/projects/:slug';
const PAGE_DEFAULT = 50;
const CURSOR = /^(0|[1-9][0-9]{0,15})$/;

function invalid(c: Context, type: string, field: string, detail: string): Response {
  const extensions: Record<string, ProblemExtensionValue> = { field };
  return problem(c, { type, title: 'Invalid request', status: 422, detail, extensions });
}

/**
 * 422 `access-source-hosted` (ADR 0009 d.3, #687): a placement that would let a hosted runner reach a project that
 * runs on a subscription. The team configuration's source is changed first, then the placement.
 */
export function accessSourceHosted(c: Context): Response {
  return invalid(
    c,
    'access-source-hosted',
    'policy',
    'A project on a subscription runs only on a self-hosted runner: switch its access source to an API key first',
  );
}

/**
 * What a `review` job reviews (#1102), from the payload the reviews route wrote (`{pr, head_sha, role, note?}`) and
 * nothing else; `undefined` on any other kind, or a payload that does not carry one.
 */
function reviewTargetOf(job: JobRecord): ReviewTargetDto | undefined {
  if (job.kind !== 'review') {
    return undefined;
  }
  const target = { pr: job.payload['pr'], head_sha: job.payload['head_sha'], role: job.payload['role'] };
  return isReviewTargetDto(target) ? target : undefined;
}

/** What a `design-revision` job applies (#1172), from the payload the revision route wrote; ids only. */
function designRevisionTargetOf(job: JobRecord): DesignRevisionTargetDto | undefined {
  if (job.kind !== 'design-revision') {
    return undefined;
  }
  const target = { revision: job.payload['revision'], round: job.payload['round'] };
  return isDesignRevisionTargetDto(target) ? target : undefined;
}

/**
 * What a reader may see of a job. `costVisible` (#1407): what the job cost is the account owner's (ADR 0013), judged
 * as `GET …/cost` judges it (`canManageProject`); a member, a job and a runner get `result.metrics` without
 * `JOB_COST_METRIC_KEYS`. `held` (#1326 §4.3) is the hold already judged for this reader (`heldOfJobs`), set on a
 * queued job only; absent where the caller judged none.
 */
export interface JobDtoView {
  readonly costVisible: boolean;
  readonly held?: JobHeldDto | null | undefined;
}

/** A runner is no account owner (#1407): it reports what a job cost and is never answered it. */
export const RUNNER_JOB_VIEW: JobDtoView = { costVisible: false };

/** The view of a job read through a project route: cost only for an owner of the project's account. */
export function jobDtoViewOf(c: WorkerContext<ApiEnv>, project: ProjectRow): JobDtoView {
  return { costVisible: canManageProject(c, project) };
}

/** `result` with the cost members of `metrics` removed; any other shape is answered unchanged. */
export function jobResultWithoutCost(
  result: Readonly<Record<string, unknown>> | null,
): Readonly<Record<string, unknown>> | null {
  const metrics = result?.['metrics'];
  if (result === null || typeof metrics !== 'object' || metrics === null || Array.isArray(metrics)) {
    return result;
  }
  const kept = Object.fromEntries(
    Object.entries(metrics).filter(([key]) => !JOB_COST_METRIC_KEYS.includes(key)),
  );
  return { ...result, metrics: kept };
}

/** The job as the API answers it, for the reader `view` describes. */
export function jobDtoOf(job: JobRecord, view: JobDtoView): JobDto {
  const items = job.payload['items'];
  const review = reviewTargetOf(job);
  const designRevision = designRevisionTargetOf(job);
  return {
    id: job.id,
    projectSlug: job.projectSlug,
    kind: job.kind,
    role: job.role,
    state: job.state,
    items: Array.isArray(items) ? items.filter((n): n is number => typeof n === 'number') : [],
    priority: job.priority,
    requestedBy: job.requestedBy,
    needsLocal: job.needsLocal,
    dispatch: job.dispatch,
    runnerId: job.runnerId,
    attempt: job.attempt,
    maxMinutes: job.maxMinutes,
    createdAt: job.createdAt,
    claimedAt: job.claimedAt,
    leaseUntil: job.leaseUntil,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    result: view.costVisible ? job.result : jobResultWithoutCost(job.result),
    ...(review === undefined ? {} : { review }),
    ...(designRevision === undefined ? {} : { designRevision }),
    // Absent until a runner reported one (#1320), so every DTO and fixture of a job without a report is unchanged.
    ...(job.watch === null ? {} : { watch: job.watch }),
    ...(view.held === undefined || job.state !== 'queued' ? {} : { held: view.held }),
  };
}

function limitOf(c: Context): number | Response {
  const limit = c.req.query('limit') ?? String(PAGE_DEFAULT);
  if (!/^[1-9][0-9]{0,2}$/.test(limit) || Number(limit) > PAGE_MAX) {
    return problem(c, {
      type: 'query-invalid',
      title: 'Invalid request',
      status: 400,
      detail: `limit is 1 to ${String(PAGE_MAX)}`,
    });
  }
  return Number(limit);
}

/**
 * Run now's dedupe key (ADR 0006: the overlap guard): every kind that runs as the orchestrator (`slot-*`, `burn`,
 * `kickoff`, a console run's `orchestrate` step) shares `<slug>:orchestrator`, so Run now and a console run never
 * overlap (ADR 0010 decision 3); `import` keeps its own, and `chat` shares the chat's wake key (#17, one PM turn at a
 * time); `review` and `task` take theirs from their own routes.
 */
export function dedupeKeyOf(slug: string, kind: JobKind): string | null {
  return roleOfJobKind(kind, null) === 'orchestrator'
    ? orchestratorDedupeKeyOf(slug)
    : kind === 'import'
      ? `${slug}:import`
      : kind === 'chat'
        ? chatDedupeKeyOf(slug)
        : null;
}

/** An audit row of a write on the queue; who acted comes from the identity, never from a body. */
export function jobAuditOf(
  c: Context,
  accountId: string,
  at: string,
  kind: NewAuditEvent['kind'],
  target: string,
  details: Readonly<Record<string, unknown>>,
): NewAuditEvent {
  const actor = auditActorOf(c.get('identity'));
  return {
    accountId,
    at,
    actorKind: actor.kind,
    actor: actor.actor,
    kind,
    target,
    details,
    ipCountry: c.req.header('CF-IPCountry') ?? null,
  };
}

/**
 * `POST|GET /api/v1/projects/:slug/jobs`, `GET …/jobs/:id`, `GET …/jobs/:id/events`, `GET|PUT …/runner-policy`
 * (#467, ADR 0008 row 2-A): the queue behind the route matrix (the owner enqueues; the owner, a member and the
 * project's own job read), D1 only. The list carries `runnerAvailability` (#775), so a member who cannot read
 * Settings › Runners sees whether a Run now would be taken. Run now carries no `Idempotency-Key`: the dedupe key
 * answers a repeat with 409 `job-exists` while the first is live. Placement (ADR 0008 decision 12) is written per project here and per account
 * in `account-runners.ts`; a policy naming another account's runner is 422 `runner-policy-invalid`.
 */
export function createJobRoutes(github: ApiGitHub): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>()
    .post('/:slug/jobs', trackerAccess(`POST ${P}/jobs`), writeLimit(SMALL_WRITE_MAX_BYTES), async (c) => {
      const row = trackerProjectOfContext(c);
      const input = checkCreateJobInput(await jsonBody(c));
      if (!input.ok) {
        return invalid(c, 'job-invalid', input.field, input.detail);
      }
      const { value } = input;
      // #775 (SECURITY Q8): a job is not a tracker write, so a project still on GitHub Issues takes the kinds that act
      // on GitHub through the plugin; the allow-list keeps a kind that writes the console tracker (or a new one) out.
      if (!isJobKindBeforeCutover(value.kind)) {
        // #811: the refusal names the kind, so the caller knows which Run now waits for the cut-over.
        const notCutOver = trackerWriteRefusal(c, trackerProjectOf(row), {
          detail: `${value.kind} jobs write the console tracker, so they run only once the project has moved to the console`,
          extensions: { kind: value.kind },
        });
        if (notCutOver !== null) {
          return notCutOver;
        }
      }
      const role = roleOfJobKind(value.kind, value.role);
      if (!isJobRole(role)) {
        return invalid(c, 'job-invalid', 'role', 'role must be a role the matrix knows');
      }
      // #684: the role's limits as configured now. A role switched off is refused here so the owner hears it at once;
      // the claim, the exchange and the dispatch judge it again in their writes, which is where it binds.
      const limits = roleEnqueueLimitsOf(
        await currentResolvedViewOf(c.env.DB, row.slug),
        role,
        value.maxMinutes,
      );
      if (!limits.enabled) {
        return problem(c, {
          type: 'role-disabled',
          title: 'Conflict',
          status: 409,
          detail: 'The team configuration has this role switched off',
          extensions: { role },
        });
      }
      const stopped = await accountStopRefusal(c, row.account_id);
      if (stopped !== null) {
        return stopped;
      }
      const now = new Date();
      const at = now.toISOString();
      if (await new RunnerRefusedKindsRepo(c.env.DB).isBlocked(row.slug, value.kind, at)) {
        return kindNotRun(c, value.kind);
      }
      const id = newUlid(now.getTime());
      const outcome = await new JobsRepo(c.env.DB).enqueue(
        {
          id,
          accountId: row.account_id,
          projectSlug: row.slug,
          kind: value.kind,
          role,
          payload: { items: value.items },
          priority: 1,
          requestedBy: 'owner',
          dedupeKey: dedupeKeyOf(row.slug, value.kind),
          needsLocal: value.needsLocal,
          maxMinutes: limits.maxMinutes,
          at,
        },
        jobAuditOf(c, row.account_id, at, 'job.dispatched', id, {
          kind: value.kind,
          role,
          items: value.items,
          slug: row.slug,
        }),
      );
      if (outcome === 'job-exists') {
        return problem(c, {
          type: 'job-exists',
          title: 'Conflict',
          status: 409,
          detail: 'A job of this kind is already queued or running for the project',
        });
      }
      if (outcome === 'access-source-hosted') {
        return actionsOnSubscription(c);
      }
      const jobs = new JobsRepo(c.env.DB);
      const queued = await jobs.findInProject(row.slug, id);
      // #670: an Actions job is dispatched now; a failed call leaves it `failed` with `dispatch-failed`. #725: the
      // answer is the job as the dispatch left it, read again only when the dispatch could not say.
      let job = queued;
      if (queued?.dispatch === 'actions') {
        const outcome = await dispatchActionsJob({ env: c.env, github, logger: c.get('logger') }, queued.id);
        job = (outcome.kind === 'skipped' ? null : outcome.job) ?? (await jobs.findInProject(row.slug, id));
      }
      return c.json(job === null ? null : jobDtoOf(job, jobDtoViewOf(c, row)), 201);
    })

    .get('/:slug/jobs', trackerAccess(`GET ${P}/jobs`), async (c) => {
      const row = trackerProjectOfContext(c);
      const limit = limitOf(c);
      if (limit instanceof Response) {
        return limit;
      }
      const state = c.req.query('state');
      const after = c.req.query('after');
      if ((state !== undefined && !isJobState(state)) || (after !== undefined && !isUlid(after))) {
        return problem(c, { type: 'query-invalid', title: 'Invalid request', status: 400 });
      }
      const rows = await new JobsRepo(c.env.DB).listForProject(row.slug, {
        ...(state === undefined ? {} : { state }),
        after: after ?? null,
        limit,
      });
      const page = rows.slice(0, limit);
      const runners = new RunnersRepo(c.env.DB);
      const at = new Date();
      const now = at.toISOString();
      const actor = policyActorOfContext(c);
      const isOwner = actor.kind === 'owner';
      const view = jobDtoViewOf(c, row);
      const [held, availability, refusedKinds] = await Promise.all([
        // #1326 §4.3: runner names and policy numbers stay with the account's owner (`heldForViewerOf`).
        heldOfJobs(c.env.DB, row.slug, page, isOwner, at),
        runners.availabilityDetailOf(row.slug, now),
        new RunnerRefusedKindsRepo(c.env.DB).blockedOf(row.slug, now),
      ]);
      const body: JobListDto = {
        jobs: page.map((job) => jobDtoOf(job, { ...view, held: held.get(job.id) })),
        nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
        runnerAvailability: availability.availability,
        // #1326 Q3: a member may hear until when, never why or by how much.
        ...(availability.availability === 'limited' ? { runnerLimitedUntil: availability.limitedUntil } : {}),
        // #775: judged per project, so an owner of one account who is a member of another sees the right Run now.
        canRunNow: isOwner,
        ...(refusedKinds.length === 0 ? {} : { refusedKinds }),
      };
      // #775 (SECURITY review of #804, condition 2): a member hears who may start jobs — the display names of this
      // project's account's owners, nothing else about them. A job and an owner never get the key.
      if (actor.kind === 'member') {
        const names = await new AccountsRepo(c.env.DB).ownerDisplayNamesOf(row.account_id);
        return c.json({ ...body, accountOwnerNames: [...names.values()] } satisfies JobListDto);
      }
      // SECURITY review of #804: the reason names a subscription and D3, so only the account's owner hears it.
      if (body.runnerAvailability === 'none' && isOwner) {
        const reason = await runners.unavailableReasonOf(row.slug, now);
        const creator =
          reason === 'other-owner-subscription'
            ? await new ProjectsRepo(c.env.DB).creatorOf(row.account_id, row.slug)
            : null;
        const creatorName =
          creator === null
            ? undefined
            : (await new AccountsRepo(c.env.DB).ownerDisplayNamesOf(row.account_id)).get(creator);
        return c.json({
          ...body,
          runnerUnavailableReason: reason,
          ...(creatorName === undefined ? {} : { projectCreatorName: creatorName }),
        } satisfies JobListDto);
      }
      return c.json(body);
    })

    .get('/:slug/jobs/:id', trackerAccess(`GET ${P}/jobs/:id`), async (c) => {
      const row = trackerProjectOfContext(c);
      const id = c.req.param('id');
      const job = isUlid(id) ? await new JobsRepo(c.env.DB).findInProject(row.slug, id) : null;
      return job === null
        ? problem(c, { type: 'job-not-found', title: 'Job not found', status: 404 })
        : c.json(jobDtoOf(job, jobDtoViewOf(c, row)));
    })

    .get('/:slug/jobs/:id/events', trackerAccess(`GET ${P}/jobs/:id/events`), async (c) => {
      const row = trackerProjectOfContext(c);
      const id = c.req.param('id');
      const repo = new JobsRepo(c.env.DB);
      const job = isUlid(id) ? await repo.findInProject(row.slug, id) : null;
      if (job === null) {
        return problem(c, { type: 'job-not-found', title: 'Job not found', status: 404 });
      }
      const limit = limitOf(c);
      if (limit instanceof Response) {
        return limit;
      }
      const after = c.req.query('after') ?? '0';
      if (!CURSOR.test(after)) {
        return problem(c, { type: 'query-invalid', title: 'Invalid request', status: 400 });
      }
      const rows = await repo.listEvents(job.id, Number(after), limit);
      const page = rows.slice(0, limit);
      const body: JobEventListDto = {
        events: page,
        nextCursor: rows.length > limit ? (page.at(-1)?.seq ?? null) : null,
      };
      return c.json(body);
    })

    .get('/:slug/runner-policy', trackerAccess(`GET ${P}/runner-policy`), async (c) => {
      const row = trackerProjectOfContext(c);
      const account = await new AccountsRepo(c.env.DB).findById(row.account_id);
      const body: RunnerPolicyDto = {
        policy: row.runner_policy === null ? null : effectivePolicyOf(row.runner_policy, null),
        effective: effectivePolicyOf(row.runner_policy, account?.defaultRunnerPolicy ?? null),
      };
      return c.json(body);
    })

    .put(
      '/:slug/runner-policy',
      trackerAccess(`PUT ${P}/runner-policy`),
      writeLimit(SMALL_WRITE_MAX_BYTES),
      async (c) => {
        const row = trackerProjectOfContext(c);
        const body = await jsonBody(c);
        const policy = body === null ? null : checkRunnerPolicy(body);
        if (policy !== null && !policy.ok) {
          return invalid(c, 'runner-policy-invalid', policy.field, policy.detail);
        }
        const value = policy === null ? null : policy.value;
        if (value !== null) {
          const live = await new RunnersRepo(c.env.DB).liveIdsOf(row.account_id);
          if (!runnerIdsOfPolicy(value).every((id) => live.includes(id))) {
            return invalid(
              c,
              'runner-policy-invalid',
              'runner',
              'The policy must name unrevoked runners of this account',
            );
          }
        }
        const at = new Date().toISOString();
        const written = await new AccountsRepo(c.env.DB).setProjectRunnerPolicy(
          row.slug,
          value === null ? null : JSON.stringify(value),
          jobAuditOf(c, row.account_id, at, 'runner.policy-changed', row.slug, {
            scope: 'project',
            policy: value,
          }),
        );
        if (written === 'access-source-hosted') {
          return accessSourceHosted(c);
        }
        const account = await new AccountsRepo(c.env.DB).findById(row.account_id);
        const dto: RunnerPolicyDto = {
          policy: value,
          effective: effectivePolicyOf(
            value === null ? null : JSON.stringify(value),
            account?.defaultRunnerPolicy ?? null,
          ),
        };
        return c.json(dto);
      },
    );
}
