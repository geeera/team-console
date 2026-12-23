import { Hono } from 'hono';
import {
  DEFAULT_FREEZE_DAYS,
  isTimezone,
  type InboxDto,
  type OverviewDto,
  type OverviewGoalDto,
  type OverviewMergedDto,
  type OverviewProjectDto,
} from '@shared/contracts';
import { mergedWindowOf } from '@worker/analytics';
import { problem, type Logger, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import { AnalyticsRepo, snoozeOf, type ProjectRow, type TrackerProject } from '@worker/db';
import { InvalidRepoNameError, parseRepoName } from '@worker/github';
import { buildOverviewRow, buildTrackerOverviewRow, sprintToday } from '@worker/read-models';
import type { ApiEnv } from '../env';
import type { ApiGitHub } from '../github';
import { scopedProjectsOf, trackerProjectOf } from '../projects/lookup';
import { projectProblemOf } from '../read-models/errors';
import { githubGoalLineOf } from '../read-models/goal-facts';
import { FAN_OUT_CONCURRENCY, mapInOrder, OVERVIEW_GITHUB_BUDGET } from '../read-models/fan-out';
import { ProjectReads } from '../read-models/project-reads';
import { SubrequestBudget } from '../read-models/subrequest-budget';
import { TrackerReads, readsRows } from '../read-models/tracker-reads';
import { consoleTeamReadOf, teamRunStateOf } from '../team/console-team-state';
import { trackerOverviewSprintOf, trackerSprintReadOf } from '../team/tracker-sprint';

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

/**
 * A project on the console tracker (#1545): every value from D1, the ones its board, Needs you and the Commands pane
 * read — the tracker's inbox, its current sprint with the board's counts, `team_state`, the run lock and the runners —
 * so the card and the hero say the state those screens say. No GitHub subrequest, so it spends none of the budget.
 */
async function consoleTrackerRowOf(
  context: RowContext,
  row: ProjectRow,
  tracker: TrackerProject,
): Promise<OverviewProjectDto> {
  const { c, github, logger } = context;
  const nowMs = github.now();
  const [inbox, sprint, team] = await Promise.all([
    TrackerReads.of(c.env.DB, tracker, logger).inbox(),
    // The overview shows no freeze, so the default stands in for project.yml's (a GitHub read this row never makes).
    trackerSprintReadOf(c.env.DB, row.slug, sprintToday(nowMs), DEFAULT_FREEZE_DAYS),
    consoleTeamReadOf(c.env.DB, row.slug, new Date(nowMs)),
  ]);
  return buildTrackerOverviewRow({
    slug: row.slug,
    name: row.display_name,
    team: teamRunStateOf(team.state.state),
    consoleTeam: team.consoleTeam,
    inbox,
    sprint: trackerOverviewSprintOf(sprint),
    snooze: snoozeOf(row, nowMs),
  });
}

async function overviewRowOf(context: RowContext, row: ProjectRow): Promise<OverviewProjectDto> {
  const { c, github, budget, logger } = context;
  const project = { slug: row.slug, name: row.display_name };
  const tracker = trackerProjectOf(row);
  if (readsRows(tracker) && tracker.tracker === 'console') {
    return consoleTrackerRowOf(context, row, tracker);
  }
  try {
    const repo = parseRepoName(row.repo);
    const connection = await budget.connectionFor(await github.connect(c.env), repo);
    const reads = new ProjectReads(github, c.env, row, repo, github.now, connection);
    // #1324 §9: the goal line counts the inbox's own open-issues read (one shared fill), so it costs no subrequest.
    const inboxAndGoal = async (): Promise<[InboxDto, OverviewGoalDto]> => {
      // A project in cutover reads its inbox from D1 as Needs you does (#1545 P2-1), so both agree on setup.
      if (readsRows(tracker)) {
        return [await TrackerReads.of(c.env.DB, tracker, logger).inbox(), null];
      }
      const [inbox, open] = await Promise.all([reads.inbox(), reads.goalOpenIssues()]);
      return [inbox, githubGoalLineOf(open)];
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
      mapInOrder(active, FAN_OUT_CONCURRENCY, (row) => overviewRowOf(context, row)),
      mergedOf(c.env.DB, active, timezone, now),
    ]);
    const body: OverviewDto = { projects, merged, checkedAt: new Date(github.now()).toISOString() };
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });
}
