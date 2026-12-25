import { Hono } from 'hono';
import {
  checkAnalyticsItemsQuery,
  checkAnalyticsQuery,
  checkProjectCostQuery,
  type AnalyticsDto,
  type AnalyticsItemsDto,
  type AnalyticsQuery,
  type InputCheck,
} from '@shared/contracts';
import {
  analyticsOf,
  analyticsPeriodOf,
  analyticsRowsOf,
  deriveAnalytics,
  hasLoadRunner,
  memberRowsOf,
  memberViewOf,
  runCostOf,
  taskCostOf,
  type AnalyticsDerived,
  type AnalyticsPeriod,
  type AnalyticsScopeProject,
} from '@worker/analytics';
import { problem, sha256Hex, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import { AnalyticsRepo, TaskCostRepo, type ProjectRow } from '@worker/db';
import { readCacheKey, type ReadCacheKey } from '@worker/github';
import type { ApiEnv } from '../env';
import type { ApiGitHub } from '../github';
import { canManageProject, findProject, projectNotFound, scopedProjectsOf } from '../projects/lookup';

type Context = WorkerContext<ApiEnv>;

/** One scope × range × zone is computed once per 5 minutes; a webhook's epoch bump or a new day starts a new key. */
export const ANALYTICS_TTL_SECONDS = 300;

function invalid(c: Context, field: string, detail: string): Response {
  c.get('logger').info('analytics query refused', { field });
  return problem(c, {
    type: 'analytics-invalid',
    title: 'Invalid request',
    status: 422,
    detail,
    extensions: { field },
  });
}

interface ResolvedRead {
  readonly key: ReadCacheKey;
  readonly period: AnalyticsPeriod;
  /** Reads the facts (one D1 batch) and joins them. */
  readonly derive: () => Promise<AnalyticsDerived>;
  /** Money and runner names (#783 Q4): only for a caller who manages every project of the scope. */
  readonly costVisible: boolean;
}

/**
 * The scope's projects as the request may see them: one through `findProject` (another account's slug is the
 * same 404 as a missing one), or every project of `scopedProjectsOf`. Never a slug from the query past that.
 */
async function scopeOf(c: Context, query: AnalyticsQuery): Promise<ProjectRow[] | Response> {
  if (query.project === null) {
    return scopedProjectsOf(c);
  }
  const row = await findProject(c, query.project);
  return row === null ? projectNotFound(c) : [row];
}

/** Raised when `AnalyticsDto` gains a field: a console never gets an older shape out of the cache after a deploy. */
const DTO_SHAPE = 2;

/** The cache key of a read: the DTO's shape, every slug with its epoch, the `project` asked for, the range, the zone, the period's start. */
async function cacheTypeOf(
  rows: readonly ProjectRow[],
  query: AnalyticsQuery,
  from: number,
): Promise<string> {
  const scope = rows.map((row) => `${row.slug}@${String(row.cache_epoch)}`).sort();
  const digest = await sha256Hex(
    JSON.stringify([DTO_SHAPE, scope, query.project, query.range, query.timezone, from]),
  );
  return `analytics-${digest.slice(0, 32)}`;
}

async function readOf(
  c: Context,
  github: ApiGitHub,
  query: AnalyticsQuery,
): Promise<ResolvedRead | Response> {
  const rows = await scopeOf(c, query);
  if (rows instanceof Response) {
    return rows;
  }
  const repo = new AnalyticsRepo(c.env.DB);
  const now = new Date(github.now());
  const sprint = query.range === 'sprint' && rows[0] !== undefined ? await repo.sprintOf(rows[0].slug) : null;
  if (query.range === 'sprint' && sprint === null) {
    return invalid(c, 'range', 'The project has no sprint');
  }
  const period = analyticsPeriodOf({
    range: query.range,
    timezone: query.timezone,
    now,
    sprint: sprint === null ? null : { ...sprint, startedAt: sprint.createdAt },
  });
  const key = readCacheKey({
    environment: c.env.ENVIRONMENT,
    slug: 'analytics',
    epoch: 0,
    type: await cacheTypeOf(rows, query, period.from),
  });
  const derive = async (): Promise<AnalyticsDerived> => {
    const facts = await repo.factsOf(
      {
        slugs: rows.map((row) => row.slug),
        from: new Date(period.previousFrom).toISOString(),
        to: new Date(period.end).toISOString(),
      },
      now.toISOString(),
    );
    const projects = rows.map((row): AnalyticsScopeProject => ({
      slug: row.slug,
      name: row.display_name,
      tracker: row.tracker === 'console' ? 'console' : 'github',
      accessSource: facts.accessSources[row.slug] ?? 'subscription',
      keyPrefix: row.key_prefix,
    }));
    return deriveAnalytics({ facts, period, projects, scopeProject: query.project });
  };
  return { key, period, derive, costVisible: rows.every((row) => canManageProject(c, row)) };
}

function checkedOr<T>(c: Context, check: InputCheck<T>): T | Response {
  return check.ok ? check.value : invalid(c, check.field, check.detail);
}

/**
 * `GET /api/v1/analytics` and `GET /api/v1/analytics/items` (#783 S2, #1162): the analytics read model over one
 * project (`?project=`) or every project the caller sees, and the rows behind a number. Route-scope rule `projects`:
 * an account identity only, never a job or a runner. Members get the same numbers without money or runner names; the
 * Worker decides that, after the shared cache.
 */
export function createAnalyticsRoutes(github: ApiGitHub): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>()
    .get('/', async (c) => {
      const query = checkedOr(
        c,
        checkAnalyticsQuery((name) => c.req.query(name)),
      );
      if (query instanceof Response) {
        return query;
      }
      const read = await readOf(c, github, query);
      if (read instanceof Response) {
        return read;
      }
      // Only the finished DTO is cached (tens of KB): the facts behind it hold thousands of job rows per key.
      const full = await github.readCache.getOrFill<AnalyticsDto>(read.key, ANALYTICS_TTL_SECONDS, async () =>
        analyticsOf(await read.derive()),
      );
      const body: AnalyticsDto = read.costVisible ? full : memberViewOf(full);
      c.header('Cache-Control', 'no-store');
      return c.json(body);
    })
    .get('/items', async (c) => {
      const query = checkedOr(
        c,
        checkAnalyticsItemsQuery((name) => c.req.query(name)),
      );
      if (query instanceof Response) {
        return query;
      }
      const read = await readOf(c, github, query);
      if (read instanceof Response) {
        return read;
      }
      if (query.bucket !== null && query.bucket >= read.period.buckets.length) {
        return invalid(c, 'bucket', 'bucket must name a bucket of the range');
      }
      // Ordering PRs by cost tells what they cost: the list itself is the owner's.
      if (query.metric === 'cost' && !read.costVisible) {
        c.get('logger').warn('analytics read refused', {
          reason: 'account-owner-only',
          metric: query.metric,
        });
        return problem(c, {
          type: 'account-owner-only',
          title: 'Forbidden',
          status: 403,
          detail: 'Only an owner of the account sees what work cost',
        });
      }
      // A drill-down is one click on one number: read fresh rather than hold every row in the isolate.
      const derived = await read.derive();
      // Only a sprint the throughput chart shows has every done item in the read (#1228).
      if (
        query.sprint !== null &&
        !derived.inputs.facts.sprints.some(
          (sprint) => sprint.project === query.project && sprint.number === query.sprint,
        )
      ) {
        return invalid(c, 'sprint', 'sprint must name a sprint the analytics show');
      }
      // Runner keys are positional: only a strip the analytics show names a runner (#1242).
      if (query.slot !== null && !hasLoadRunner(derived, query.slot.runner)) {
        return invalid(c, 'runner', 'runner must name a load strip the analytics show');
      }
      const rows = analyticsRowsOf(derived, query);
      const body: AnalyticsItemsDto = read.costVisible ? rows : memberRowsOf(rows);
      c.header('Cache-Control', 'no-store');
      return c.json(body);
    });
}

/**
 * `GET /api/v1/projects/:slug/cost?item=N | sprint=N | run=<ulid>` (#1326 S2, #1562): what a task, the tasks now in a
 * sprint, or a run cost, and for the first two why (`detail`), through the one per-job figure (`JOB_COST_SQL`). The
 * project is reached through the request's scope (another account's slug is the same 404 as a missing one); the figure
 * is the account owner's (`canManageProject`, 403 `account-owner-only`, as `metric=cost` is); a job identity never
 * reaches it (`jobScopeMiddleware`).
 */
export function createProjectCostRoutes(): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>().get('/:slug/cost', async (c) => {
    const row = await findProject(c, c.req.param('slug'));
    if (row === null) {
      return projectNotFound(c);
    }
    if (!canManageProject(c, row)) {
      c.get('logger').warn('cost read refused', { reason: 'account-owner-only' });
      return problem(c, {
        type: 'account-owner-only',
        title: 'Forbidden',
        status: 403,
        detail: 'Only an owner of the account sees what work cost',
      });
    }
    const query = checkedOr(
      c,
      checkProjectCostQuery((name) => c.req.query(name)),
    );
    if (query instanceof Response) {
      return query;
    }
    c.header('Cache-Control', 'no-store');
    if (query.kind === 'run') {
      const facts = await new AnalyticsRepo(c.env.DB).runCostOf(row.slug, query.run);
      return c.json(runCostOf(facts.roles, facts.accessSource));
    }
    const facts = await new TaskCostRepo(c.env.DB).factsOf(
      row.slug,
      query.kind === 'item' ? { item: query.item } : { sprint: query.sprint },
    );
    return c.json(taskCostOf(facts, query.kind));
  });
}
