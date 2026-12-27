import { Hono } from 'hono';
import {
  REVIEW_INPUT_BODY_MAX_CODE_POINTS,
  REVIEW_INPUT_VERDICTS_MAX,
  VERDICT_BODY_MAX_BYTES,
  type ReviewInputChecksDto,
  type ReviewInputDto,
} from '@shared/contracts';
import { boundedPlainText, withoutInvisibles, withoutMarkdownSection } from '@shared/plain-text';
import { maskSecretsInText } from '@shared/redaction';
import { problem, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import { RateLimitsRepo, VerdictsRepo, rateWindowOf, retryAfterOf } from '@worker/db';
import { securityReasonsOf, summariseChecks } from '@worker/gate';
import { VcsError, isForkHead, type RepoRef, type VcsAdapter } from '@worker/vcs';
import { GitHubVcsAdapter } from '@worker/vcs-github';
import { trackerAccess, trackerProjectOfContext } from '../auth/tracker-access.middleware';
import { REVIEW_INPUT_REFUSED_DETAIL } from '../auth/tracker-matrix';
import type { ApiEnv } from '../env';
import { runningReviewOf } from '../gate/review-job';
import { linkedItemsOf, securityReadsOf } from '../gate/security-reads';
import type { ApiGitHub } from '../github';
import { repoOf, trackerProjectOf } from '../projects/lookup';
import type { OwnerConnectionSource } from '../projects/owner-connection';
import { repoIdOf } from '../read-models/repo-id';
import { SubrequestBudget } from '../read-models/subrequest-budget';
import { trackerWriteRefusal } from '../tracker/context';
import { FOR_THE_OWNER_HEADING } from './pr-summary';
import { pullRequestNumberOf } from './pull-requests';

type Context = WorkerContext<ApiEnv>;

/**
 * Subrequests of one read, cold isolate: token 2 + the repository by id 1 + the pull request 1 + `project.yml` on the
 * base branch 1 + one page of changed files 1 + one page each of check runs, statuses and suites 3. A repository id
 * backfill spends its own budget before this one.
 */
export const REVIEW_INPUT_BUDGET = 9;
/** Reads of one job per hour: a review needs one, and a few more after a refusal. */
export const REVIEW_INPUT_READS_PER_WINDOW = 20;
export const REVIEW_INPUT_WINDOW_SECONDS = 3600;
/** A title, a check's name or a path is one line. */
const LINE_MAX_CODE_POINTS = 500;

/** The author's text as a model may read it: secrets masked before the cut, so no cut hides half of one. */
function cleaned(text: string, max: number): { readonly text: string; readonly truncated: boolean } {
  return boundedPlainText(maskSecretsInText(text).text, max) ?? { text: '', truncated: false };
}

const lineOf = (text: string): string => cleaned(text.replace(/\s+/gu, ' '), LINE_MAX_CODE_POINTS).text;

const NO_CHECKS: ReviewInputChecksDto = { state: 'unknown', failing: [], pending: [], passing: [] };

async function checksOf(vcs: VcsAdapter, ref: RepoRef, headSha: string): Promise<ReviewInputChecksDto> {
  try {
    const checks = await vcs.ci.checks(ref, headSha, 1);
    const summary = summariseChecks(
      checks.runs.items,
      checks.statuses.items,
      checks.suites.items.map((suite) => ({
        id: suite.id,
        app: { slug: suite.appSlug },
        status: suite.status,
      })),
    );
    const isComplete = checks.runs.complete && checks.statuses.complete && checks.suites.complete;
    return {
      state:
        summary.state === 'fail' || (isComplete && (summary.state === 'pass' || summary.state === 'pending'))
          ? summary.state
          : 'unknown',
      failing: summary.failing.map(lineOf),
      pending: summary.pending.map(lineOf),
      passing: summary.passing.map(lineOf),
    };
  } catch (error: unknown) {
    if (!(error instanceof VcsError)) {
      throw error;
    }
    return NO_CHECKS;
  }
}

/**
 * `GET …/prs/:number/review-input` (#1567): what a running `review` job reads of its own pull request, so that it
 * needs no GitHub key; the code comes from its clone. Read live by repository id with the console's read-only
 * connection, never cached or stored.
 *
 * 1. 403 `review-input-refused` for any other actor, job, role or pull request, the same whether it exists or not.
 * 2. 409 `tracker-not-cut-over`; 429 `rate-limited`.
 * 3. 404 `pull-request-not-found`; 409 `pull-request-not-open`, `pull-request-fork`, `verdict-stale-head` (the head or
 *    the base is not the job's any more) — all before any of the pull request's text is answered.
 *
 * The answer holds this role's own earlier verdicts, never another role's, and no comment or review from GitHub.
 */
export function createReviewInputRoutes(
  github: ApiGitHub,
  owners: OwnerConnectionSource,
): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>().get(
    '/:slug/prs/:number/review-input',
    trackerAccess('GET /api/v1/projects/:slug/prs/:number/review-input'),
    async (c) => readReviewInput(c, github, owners),
  );
}

async function readReviewInput(
  c: Context,
  github: ApiGitHub,
  owners: OwnerConnectionSource,
): Promise<Response> {
  const number = pullRequestNumberOf(c);
  if (number instanceof Response) {
    return number;
  }
  const project = trackerProjectOfContext(c);
  const review = await runningReviewOf(c.env.DB, project.slug, c.get('identity'), number);
  if (review === null) {
    return problem(c, {
      type: 'review-input-refused',
      title: 'Forbidden',
      status: 403,
      detail: REVIEW_INPUT_REFUSED_DETAIL,
    });
  }
  const notCutOver = trackerWriteRefusal(c, trackerProjectOf(project), {
    detail: 'Reviews are read from the console once the project has moved to it',
  });
  if (notCutOver !== null) {
    return notCutOver;
  }
  const at = Date.now();
  const hit = await new RateLimitsRepo(c.env.DB).hit(
    `review-input:job:${review.jobId}`,
    rateWindowOf(at, REVIEW_INPUT_WINDOW_SECONDS),
    REVIEW_INPUT_READS_PER_WINDOW,
  );
  if (!hit.allowed) {
    return problem(c, {
      type: 'rate-limited',
      title: 'Too Many Requests',
      status: 429,
      detail: `At most ${String(REVIEW_INPUT_READS_PER_WINDOW)} reads per job and hour`,
      retryAfter: retryAfterOf(at, REVIEW_INPUT_WINDOW_SECONDS),
    });
  }

  const verdicts = new VerdictsRepo(c.env.DB);
  const mirrored = await verdicts.targetOf(project.slug, number);
  const repo = repoOf(c, project);
  if (repo instanceof Response) {
    return repo;
  }
  const repoId = await repoIdOf(c, github, owners, project, repo);
  if (repoId instanceof Response) {
    return repoId;
  }
  const budget = new SubrequestBudget(REVIEW_INPUT_BUDGET);
  const vcs = new GitHubVcsAdapter(await budget.connectionFor(await github.connect(c.env), repo));
  const ref: RepoRef = { provider: 'github', owner: repo.owner, name: repo.name, externalId: String(repoId) };
  // The registered repository by id: a name that now answers another repository is refused before the text is read.
  await vcs.repository(ref);
  const pull = await vcs.pullRequests.detail(ref, number);
  if (pull === null || mirrored === null) {
    return problem(c, {
      type: 'pull-request-not-found',
      title: 'Not found',
      status: 404,
      detail: 'No such pull request in this repository',
    });
  }
  const conflict = (type: string, detail: string): Response =>
    problem(c, { type, title: 'Conflict', status: 409, detail });
  if (pull.state !== 'open') {
    return conflict('pull-request-not-open', 'Only an open pull request is reviewed');
  }
  if (isForkHead(pull.headRepository, `${repo.owner}/${repo.name}`)) {
    return conflict('pull-request-fork', 'A head from a fork is never reviewed by the team');
  }
  if (pull.headSha !== review.target.head_sha || pull.baseRef !== review.baseRef) {
    return conflict(
      'verdict-stale-head',
      'The pull request moved past the head or base this job reviews; a new review is needed',
    );
  }

  const linked = await linkedItemsOf(c.env.DB, project, number);
  const reads = await securityReadsOf(vcs, ref, { number, baseRef: review.baseRef });
  const reasons = securityReasonsOf({
    paths: reads.paths,
    labels: linked.labels,
    unknownReasons: [...linked.reasons, ...reads.unknownReasons],
    baseProjectYml: reads.baseProjectYml,
  });
  const own = await verdicts.listOfRole(mirrored.id, review.target.role, REVIEW_INPUT_VERDICTS_MAX + 1);
  const text = cleaned(
    withoutMarkdownSection(pull.body, FOR_THE_OWNER_HEADING),
    REVIEW_INPUT_BODY_MAX_CODE_POINTS,
  );
  const body: ReviewInputDto = {
    number,
    role: review.target.role,
    title: lineOf(withoutInvisibles(pull.title)),
    body: text.text,
    body_truncated: text.truncated,
    base: pull.baseRef,
    branch: lineOf(pull.headRef),
    head_sha: pull.headSha,
    draft: pull.draft,
    checks: await checksOf(vcs, ref, pull.headSha),
    security_reasons: reasons.map((reason) => lineOf(reason.text)),
    items: linked.keys,
    previous_verdicts: own.slice(0, REVIEW_INPUT_VERDICTS_MAX).map((row) => ({
      verdict: row.verdict,
      head_sha: row.headSha,
      base: row.baseRef,
      body: cleaned(row.body, VERDICT_BODY_MAX_BYTES).text,
      created_at: row.createdAt,
    })),
    previous_verdicts_more: own.length > REVIEW_INPUT_VERDICTS_MAX,
  };
  c.header('Cache-Control', 'no-store');
  return c.json(body);
}
