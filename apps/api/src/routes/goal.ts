import { Hono } from 'hono';
import { DEFAULT_FREEZE_DAYS } from '@shared/contracts';
import type { WorkerHonoEnv } from '@worker/core';
import { GitHubError } from '@worker/github';
import { goalOf } from '@worker/read-models';
import { trackerAccess, trackerProjectOfContext } from '../auth/tracker-access.middleware';
import type { ApiEnv } from '../env';
import type { ApiGitHub } from '../github';
import { repoOf, trackerProjectOf } from '../projects/lookup';
import { githubGoalFactsOf, trackerGoalFactsOf } from '../read-models/goal-facts';
import { ProjectReads, freezeDaysOfFile } from '../read-models/project-reads';
import { SubrequestBudget } from '../read-models/subrequest-budget';
import { readsRows } from '../read-models/tracker-reads';

const P = '/api/v1/projects/:slug';

/**
 * GitHub subrequests one goal read may spend (#1324). Cold isolate and empty cache: token 2, milestones 1, open
 * issues ≤ 3, project.yml 1, sprint issues ≤ 3, blocker names ≤ `GOAL_BLOCKER_READS` (12) → ≤ 22. The margin covers
 * a re-mint after a 401; past the limit a source is `failed` and the screen says so, never a lower number.
 */
export const GOAL_GITHUB_BUDGET = 30;

/**
 * `GET …/goal` (#1324): «До цели», behind the matrix as the account's read (the owner and members get the same body;
 * no job reads it). A project on GitHub Issues reads its lists through the shared read cache under the request's own
 * subrequest budget; a project on the console tracker reads D1 and only project.yml's freeze days from GitHub. Never
 * cached as a whole: «Сейчас» must be live.
 */
export function createGoalRoutes(github: ApiGitHub): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>().get('/:slug/goal', trackerAccess(`GET ${P}/goal`), async (c) => {
    const row = trackerProjectOfContext(c);
    const project = trackerProjectOf(row);
    const repo = repoOf(c, row);
    if (repo instanceof Response) {
      return repo;
    }
    const logger = c.get('logger');
    const budget = new SubrequestBudget(GOAL_GITHUB_BUDGET);
    const nowMs = github.now();
    c.header('Cache-Control', 'no-store');
    if (readsRows(project) && project.keyPrefix !== null) {
      let freezeDays = DEFAULT_FREEZE_DAYS;
      try {
        const reads = new ProjectReads(
          github,
          c.env,
          row,
          repo,
          github.now,
          await budget.connectionFor(await github.connect(c.env), repo),
        );
        freezeDays = freezeDaysOfFile(await reads.projectYmlFile());
      } catch (error: unknown) {
        if (!(error instanceof GitHubError)) {
          throw error;
        }
        // The plugin's default stands in; the freeze is a hint for «Дальше», not a count.
        logger.warn('goal freeze days unread', { slug: project.slug, type: error.problem.type });
      }
      const keyPrefix = project.keyPrefix;
      return c.json(
        goalOf(await trackerGoalFactsOf(c.env.DB, { ...project, keyPrefix }, freezeDays, nowMs, logger)),
      );
    }
    const reads = new ProjectReads(
      github,
      c.env,
      row,
      repo,
      github.now,
      await budget.connectionFor(await github.connect(c.env), repo),
    );
    return c.json(goalOf(await githubGoalFactsOf(reads, c.env.DB, project, nowMs, logger)));
  });
}
