import { Hono } from 'hono';
import { PULL_REQUEST_SUMMARY_MAX_CODE_POINTS, type PullRequestSummaryDto } from '@shared/contracts';
import { boundedPlainText, markdownSectionOf } from '@shared/plain-text';
import { problem, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import type { RepoRef } from '@worker/vcs';
import { GitHubVcsAdapter } from '@worker/vcs-github';
import { trackerAccess, trackerProjectOfContext } from '../auth/tracker-access.middleware';
import type { ApiEnv } from '../env';
import type { ApiGitHub } from '../github';
import { repoOf } from '../projects/lookup';
import type { OwnerConnectionSource } from '../projects/owner-connection';
import { repoIdOf } from '../read-models/repo-id';
import { SubrequestBudget } from '../read-models/subrequest-budget';
import { pullRequestNumberOf } from './pull-requests';

type Context = WorkerContext<ApiEnv>;

/** The heading the plugin's PR template writes; matched as `markdownSectionOf` settles case and blanks. */
export const FOR_THE_OWNER_HEADING = 'For the owner';

/**
 * Subrequests of one read, cold isolate: token 2 + the repository by id 1 + the pull request 1. A repository id
 * backfill spends its own budget before this one.
 */
export const PR_SUMMARY_BUDGET = 4;

/** How the agents' attribution line starts; it ends the body, right under the owner's section in the plugin's template. */
const ATTRIBUTION_START = '🤖 Generated with';

/** The section up to the attribution line: that line and what follows it are the tool's, not the author's words. */
function withoutAttribution(section: string): string {
  const lines = section.split('\n');
  const end = lines.findIndex((line) => line.trimStart().startsWith(ATTRIBUTION_START));
  return end === -1 ? section : lines.slice(0, end).join('\n');
}

/** The author's words for the owner in a pull request body, cleaned and capped for display as plain text. */
export function forTheOwnerOf(body: string): Pick<PullRequestSummaryDto, 'text' | 'truncated'> {
  const section = markdownSectionOf(body, FOR_THE_OWNER_HEADING);
  const bounded =
    section === null
      ? null
      : boundedPlainText(withoutAttribution(section), PULL_REQUEST_SUMMARY_MAX_CODE_POINTS);
  return bounded === null ? { text: null, truncated: false } : bounded;
}

/**
 * `GET …/prs/:number/summary` (#1556 slice 2): what changes for the owner, in the PR author's words, for the PR page.
 * A route of its own rather than a field of `GET …/prs/:number`, which answers from D1 alone and is read by jobs: this
 * one reads the body live from GitHub by repository id on each call (the mirror keeps no body, nothing here is
 * cached or stored), and only the account's people read it (`ACCOUNT_READ`), never a job, so the text never reaches a
 * model. The gate, the merge, notifications and the log never read it (`pr-owner-summary-isolation.spec.ts`).
 */
export function createPullRequestSummaryRoutes(
  github: ApiGitHub,
  owners: OwnerConnectionSource,
): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>().get(
    '/:slug/prs/:number/summary',
    trackerAccess('GET /api/v1/projects/:slug/prs/:number/summary'),
    async (c) => readSummary(c, github, owners),
  );
}

async function readSummary(c: Context, github: ApiGitHub, owners: OwnerConnectionSource): Promise<Response> {
  const number = pullRequestNumberOf(c);
  if (number instanceof Response) {
    return number;
  }
  const project = trackerProjectOfContext(c);
  const repo = repoOf(c, project);
  if (repo instanceof Response) {
    return repo;
  }
  const repoId = await repoIdOf(c, github, owners, project, repo);
  if (repoId instanceof Response) {
    return repoId;
  }
  const budget = new SubrequestBudget(PR_SUMMARY_BUDGET);
  const vcs = new GitHubVcsAdapter(await budget.connectionFor(await github.connect(c.env), repo));
  const ref: RepoRef = { provider: 'github', owner: repo.owner, name: repo.name, externalId: String(repoId) };
  // The registered repository by id: a name that now answers another repository is refused before the body is read.
  await vcs.repository(ref);
  const pull = await vcs.pullRequests.detail(ref, number);
  if (pull === null) {
    return problem(c, {
      type: 'pull-request-not-found',
      title: 'Not found',
      status: 404,
      detail: 'GitHub has no such pull request in this repository',
    });
  }
  const body: PullRequestSummaryDto = { number, ...forTheOwnerOf(pull.body) };
  c.header('Cache-Control', 'no-store');
  return c.json(body);
}
