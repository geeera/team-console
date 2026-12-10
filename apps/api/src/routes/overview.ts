import { Hono } from 'hono';
import {
  isTimezone,
  type InboxDto,
  type OverviewDto,
  type OverviewGoalDto,
  type OverviewMergedDto,
  type OverviewProjectDto,
} from '@shared/contracts';
import { mergedWindowOf } from '@worker/analytics';
import { problem, type Logger, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import { AnalyticsRepo, snoozeOf, type ProjectRow } from '@worker/db';
import { InvalidRepoNameError, parseRepoName } from '@worker/github';
import { buildOverviewRow } from '@worker/read-models';
import type { ApiEnv } from '../env';
import type { ApiGitHub } from '../github';
import { scopedProjectsOf, trackerProjectOf } from '../projects/lookup';
import { projectProblemOf } from '../read-models/errors';
import { githubGoalLineOf } from '../read-models/goal-facts';
import { ProjectReads } from '../read-models/project-reads';
import { SubrequestBudget } from '../read-models/subrequest-budget';
import { readsRows } from '../read-models/tracker-reads';

/**
 * GitHub subrequests one overview request may spend. The Workers free plan allows 50 per request: this, plus the
 * registry query and the Access key set, leaves 4 for what the budget does not count (a "not installed" lookup's
 * `GET /app`, a token renewed after a 401).
 */
export const OVERVIEW_GITHUB_BUDGET = 44;
/** Projects read at once, in registry order, so the budget finishes the first ones rather than starting all. */
export const OVERVIEW_CONCURRENCY = 2;

async function mapInOrder<T, R>(
  items: readonly T[],
  concurrency: number,
  map: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next;
      next += 1;
      const item = items[index] as T;
      results[index] = await map(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

/** The first failure among settled reads, after all of them have stopped spending the budget. */
function valuesOrThrow<A, B, C>(
  settled: [PromiseSettledResult<A>, PromiseSettledResult<B>, PromiseSettledResult<C>],
): [A, B, C] {
  const [a, b, c] = settled;
  if (a.status === 'rejected') {
    throw a.reason;
  }
  if (b.status === 'rejected') {
    throw b.reason;
  }
  if (c.status === 'rejected') {
    throw c.reason;
  }
  return [a.value, b.value, c.value];
}

interface RowContext {
  readonly c: WorkerContext<ApiEnv>;
  readonly github: ApiGitHub;
  readonly budget: SubrequestBudget;
  readonly logger: Logger;
}

async function overviewRowOf(context: RowContext, row: ProjectRow): Promise<OverviewProjectDto> {
  const { c, github, budget, logger } = context;
  const project = { slug: row.slug, name: row.display_name };
  try {
    const repo = parseRepoName(row.repo);
    const connection = await budget.connectionFor(await github.connect(c.env), repo);
    const reads = new ProjectReads(github, c.env, row, repo, github.now, connection);
    // #1324 §9: the goal line counts the inbox's own open-issues read (one shared fill), so it costs no subrequest.
    const inboxAndGoal = async (): Promise<[InboxDto, OverviewGoalDto]> => {
      const [inbox, open] = await Promise.all([reads.inbox(), reads.goalOpenIssues()]);
      // The console tracker's items live in D1, not in these issues: no count rather than a wrong one.
      return [inbox, readsRows(trackerProjectOf(row)) ? null : githubGoalLineOf(open)];
    };
    const [[inbox, goal], sprint, teamRun] = valuesOrThrow(
      await Promise.allSettled([inboxAndGoal(), reads.currentSprint(), reads.teamRun()]),
    );
    return buildOverviewRow({
      ...project,
      team: teamRun.state,
      inbox,
      sprint,
      snooze: snoozeOf(row, github.now()),
      goal,
    });
  } catch (error: unknown) {
    if (error instanceof InvalidRepoNameError) {
      logger.error('registry row holds an invalid repository name', { slug: row.slug });
      return {
        kind: 'failed',
        ...project,
        problem: {
          type: 'project-invalid',
          title: 'The project has an invalid repository name',
          status: 500,
        },
      };
    }
    const problem = projectProblemOf(error);
    if (problem === undefined) {
      // Not a known failure (a bug): the request fails as a whole rather than hiding it.
      throw error;
    }
    logger.warn('overview project not read', { slug: row.slug, problem: problem.type });
    return { kind: 'failed', ...project, problem };
  }
}

/**
 * The hero's merged figures (#1299): one D1 batch over the analytics read model's own `7d` / `30d` periods, never the
 * full analytics read, so they cost the overview no GitHub subrequest and stay one answer for one moment.
 */
async function mergedOf(
  db: D1Database,
  rows: readonly ProjectRow[],
  timezone: string,
  now: Date,
): Promise<OverviewMergedDto | null> {
  const window = mergedWindowOf({ timezone, now });
  const iso = (instant: number): string => new Date(instant).toISOString();
  const counts = await new AnalyticsRepo(db).mergedCountsOf({
    slugs: rows.map((row) => row.slug),
    monthFrom: iso(window.monthFrom),
    todayFrom: iso(window.todayFrom),
    to: iso(window.end),
  });
  return counts.historyFrom === null ? null : { today: counts.today, month: counts.month };
}

/**
 * `GET /api/v1/overview` (#27): one row per active project of the request's scope (ADR 0008 decision 2, #466) — the
 * team running, paused or failing, the current sprint
 * with its demo day and done / total, what waits for the owner, the security setup — in one request.
 *
 * Every project is read through the same cached reads as "Needs you", the board and the team status (60 s; the team
 * state 30 s, one entry with the board's run state), so a warm overview costs no subrequest. A cold project costs at
 * most: token 2, inbox ≤ 4, current sprint ≤ 4, run log ≤ 3 (the issue, two pages of comments; project.yml is the inbox's read) — 8 for a usual
 * project, whose lists fit one page. The request never passes
 * `OVERVIEW_GITHUB_BUDGET`: a project the budget cannot finish is answered as its own `github-request-budget` row,
 * and what was read is cached, so the next request goes on from there. Any other failure is also confined to its
 * row — a rate limit included, since cached projects can still be shown. `merged` (#1299) counts the scope's merged PRs
 * today and over 30 days in `?tz=`, from D1 alone.
 */
export function createOverviewRoutes(github: ApiGitHub): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>().get('/', async (c) => {
    // As `/analytics`: an absent `tz` is UTC, an unknown one is refused rather than read as UTC.
    const timezone = c.req.query('tz') ?? 'UTC';
    if (!isTimezone(timezone)) {
      c.get('logger').info('overview query refused', { field: 'tz' });
      return problem(c, {
        type: 'overview-invalid',
        title: 'Invalid request',
        status: 422,
        detail: 'tz must be an IANA time zone such as Europe/Kyiv',
        extensions: { field: 'tz' },
      });
    }
    const active = await scopedProjectsOf(c);
    const context: RowContext = {
      c,
      github,
      budget: new SubrequestBudget(OVERVIEW_GITHUB_BUDGET),
      logger: c.get('logger'),
    };
    const now = new Date(github.now());
    const [projects, merged] = await Promise.all([
      mapInOrder(active, OVERVIEW_CONCURRENCY, (row) => overviewRowOf(context, row)),
      mergedOf(c.env.DB, active, timezone, now),
    ]);
    const body: OverviewDto = { projects, merged, checkedAt: new Date(github.now()).toISOString() };
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });
}
