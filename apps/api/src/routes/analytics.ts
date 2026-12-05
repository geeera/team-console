import { Hono } from 'hono';
import {
  checkAnalyticsItemsQuery,
  checkAnalyticsQuery,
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
  memberRowsOf,
  memberViewOf,
  type AnalyticsDerived,
  type AnalyticsScopeProject,
} from '@worker/analytics';
import { problem, sha256Hex, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import { AnalyticsRepo, type AnalyticsFacts, type ProjectRow } from '@worker/db';
import { readCacheKey } from '@worker/github';
import type { ApiEnv } from '../env';
import type { ApiGitHub } from '../github';
import { canManageProject, findProject, projectNotFound, scopedProjectsOf } from '../projects/lookup';

type Context = WorkerContext<ApiEnv>;

/** The facts of one scope × range × zone are read once per 5 minutes; a webhook's epoch bump starts a new key. */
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
  readonly derived: AnalyticsDerived;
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

/** The cache key of a read: every slug with its epoch, the period's first instant, the range, the zone. */
async function cacheTypeOf(
  rows: readonly ProjectRow[],
  query: AnalyticsQuery,
  from: number,
): Promise<string> {
  const scope = rows.map((row) => `${row.slug}@${String(row.cache_epoch)}`).sort();
  const digest = await sha256Hex(JSON.stringify([scope, query.range, query.timezone, from]));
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
  const facts = await github.readCache.getOrFill<AnalyticsFacts>(key, ANALYTICS_TTL_SECONDS, () =>
    repo.factsOf(
      {
        slugs: rows.map((row) => row.slug),
        from: new Date(period.previousFrom).toISOString(),
        to: new Date(period.end).toISOString(),
      },
      now.toISOString(),
    ),
  );
  const projects = rows.map((row): AnalyticsScopeProject => ({
    slug: row.slug,
    name: row.display_name,
    tracker: row.tracker === 'console' ? 'console' : 'github',
    accessSource: facts.accessSources[row.slug] ?? 'subscription',
    keyPrefix: row.key_prefix,
  }));
  return {
    derived: deriveAnalytics({ facts, period, projects, scopeProject: query.project }),
    costVisible: rows.every((row) => canManageProject(c, row)),
  };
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
      const full = analyticsOf(read.derived);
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
      if (query.bucket !== null && query.bucket >= read.derived.inputs.period.buckets.length) {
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
      const rows = analyticsRowsOf(read.derived, query);
      const body: AnalyticsItemsDto = read.costVisible ? rows : memberRowsOf(rows);
      c.header('Cache-Control', 'no-store');
      return c.json(body);
    });
}
