import type { GateCiDto, GateDto, GateMissingCode } from '@shared/contracts';
import { sha256Hex } from '@worker/core';
import type { ProjectRow } from '@worker/db';
import {
  coded,
  githubGatePolicy,
  githubLinkedItems,
  judgeGitHubGate,
  needsReviewHistory,
  NOTHING_TO_SCREEN,
  refusedJudgement,
  screenReviews,
  summariseChecks,
  type GateCi,
  type GitHubLinkReads,
  type GitHubRead,
  type GitHubReviewFact,
  type JudgedGate,
  type LinkRecorder,
  type MissingReason,
  type ReviewHistory,
  type ReviewScreen,
} from '@worker/gate';
import { GitHubError, readCacheKey, type RepoName } from '@worker/github';
import { VcsError, type Page, type PageOpts, type PullRequestDetail, type RepoRef } from '@worker/vcs';
import { GitHubVcsAdapter, vcsErrorOf } from '@worker/vcs-github';
import type { ApiEnv } from '../env';
import type { ApiGitHub } from '../github';
import { SubrequestBudget } from '../read-models/subrequest-budget';
import { TEAM_CONFIG_IMPORT_MAX_BYTES, TEAM_CONFIG_IMPORT_PATH } from '../team-config/import-draft';
import { changedPathsOf } from './changed-files';
import { gateDtoOf, mergeableOf } from './gate-dto';
import { linkRecorderOf, linkRecordersOf } from './link-recorders';
import { lineOf } from './untrusted-text';

/**
 * Pages of 100 read of the reviews, of their edit history and of each CI list; more refuses (reviews), counts no
 * verdict (edit history) or is not passed (CI).
 */
export const GITHUB_GATE_PAGES = 3;
/** Pages of the PR's comments (the link records) and of its events (deleted comments); more fails closed. */
const LINK_THREAD_PAGES = 2;
/** Linked issues and issues named in the title or body that are read; more requires SECURITY. */
const LINK_LIMITS = { linkedIssues: 3, namedIssues: 3 } as const;
/** A page read may be this old; `?fresh=1` (the page's «Обновить») skips it, and a new head misses it. */
export const GATE_PAGE_TTL_SECONDS = 60;

/**
 * Subrequests of one GitHub-tracker judgement at most, cold isolate: token 2 + the repository by id 1 + the pull
 * request 1 + the console app's login 1 (once per isolate) + the base branch 1 + `project.yml` at its commit 1 + one
 * page of changed files 1 + reviews ≤ 3 + their edit history through GraphQL ≤ 3 (only when a counted login submitted
 * a review) + CI ≤ 3 × 3 (check runs, statuses, suites) + the PR's comments ≤ 2 and events ≤ 2 + per linked issue ≤ 3
 * its issue and events (6) + issues the text names ≤ 3 = 36. Within the Workers free plan's 50 with room for the
 * request's D1 queries and the uncounted retries `SubrequestBudget` names; a repository id backfill spends its own
 * budget before this one. Whatever the budget cannot read is a failed read: never a pass.
 */
export const GITHUB_GATE_BUDGET = 36;

export type GitHubGateOutcome =
  { readonly kind: 'judged'; readonly dto: GateDto } | { readonly kind: 'not-found' };

export interface GitHubGateRequest {
  readonly github: ApiGitHub;
  readonly env: ApiEnv;
  readonly project: ProjectRow;
  readonly repo: RepoName;
  readonly repoId: number;
  readonly number: number;
  /** Skip the page cache (the account's «Обновить»). */
  readonly fresh: boolean;
  readonly now: () => number;
}

/** A judgement that rests on a failed read: answered, never cached, so the next read tries again. */
class UncachedJudgement extends Error {
  constructor(readonly dto: GateDto) {
    super('a judgement on a failed read is not cached');
    this.name = 'UncachedJudgement';
  }
}

function ciDtoOf({ state, failing, pending }: GateCi): GateCiDto {
  if (state === 'pass') {
    return { state };
  }
  return {
    state: state === 'fail' || state === 'pending' ? state : 'unknown',
    ...(failing === undefined ? {} : { failing: failing.map(lineOf) }),
    ...(pending === undefined ? {} : { pending: pending.map(lineOf) }),
  };
}

/** Why a read failed, in the adapter's error kinds; anything that is not a read failure is a bug and rethrown. */
function failureOf(error: unknown): string {
  if (error instanceof VcsError) {
    return error.kind;
  }
  if (error instanceof GitHubError) {
    return vcsErrorOf(error).kind;
  }
  throw error;
}

async function allPages<T>(
  maxPages: number,
  read: (opts: PageOpts) => Promise<Page<T>>,
  what: string,
): Promise<GitHubRead<T[]>> {
  const items: T[] = [];
  let next: number | null = 1;
  while (next !== null) {
    if (next > maxPages) {
      return { ok: false, why: `more than ${String(maxPages * 100)} ${what}` };
    }
    const page: Page<T> = await read({ page: next, perPage: 100 });
    items.push(...page.items);
    next = page.nextPage;
  }
  return { ok: true, value: items };
}

/**
 * `GET …/prs/:number/gate` for a project still on GitHub Issues (#1556): the pull request read live by repository
 * id, then (cached 60 s per project, PR, head and base) the judgement of `@worker/gate` over `project.yml` at the base
 * commit, the reviews, the link records, the changed files and the head's CI. A VCS failure of the repository or the
 * pull request itself is the route's problem; every later failure is a reason in the answer, never a pass.
 */
export async function judgeGitHubPullRequest(request: GitHubGateRequest): Promise<GitHubGateOutcome> {
  const { github, env, project, repo, repoId, number } = request;
  const budget = new SubrequestBudget(GITHUB_GATE_BUDGET);
  const connection = await github.connect(env);
  const vcs = new GitHubVcsAdapter(await budget.connectionFor(connection, repo));
  const ref: RepoRef = { provider: 'github', owner: repo.owner, name: repo.name, externalId: String(repoId) };
  // The registered repository by id: a name that now answers another repository is refused before any read.
  await vcs.repository(ref);
  // Read live before the cache, so a push (a new head) or a retarget (another base) is never answered from it.
  const pull = await vcs.pullRequests.detail(ref, number);
  if (pull === null) {
    return { kind: 'not-found' };
  }
  // Hashed: a branch name holds characters a key part refuses.
  const base = await sha256Hex(pull.baseRef);
  const key = readCacheKey({
    environment: env.ENVIRONMENT,
    slug: project.slug,
    epoch: project.cache_epoch,
    type: `gate-${String(number)}-${pull.headSha}-${base}`,
  });
  const live = new LiveJudgement(vcs, ref, pull, repoId, request, async () => {
    if (!connection.auth.hasAppBotLogin()) {
      budget.spend(1);
    }
    return connection.auth.appBotLogin();
  });
  try {
    const dto = await github.readCache.getOrFill(
      key,
      GATE_PAGE_TTL_SECONDS,
      async () => {
        const judged = await live.judge();
        if (live.failed) {
          throw new UncachedJudgement(judged);
        }
        return judged;
      },
      { fresh: request.fresh },
    );
    return { kind: 'judged', dto };
  } catch (error: unknown) {
    if (error instanceof UncachedJudgement) {
      return { kind: 'judged', dto: error.dto };
    }
    throw error;
  }
}

/** One judgement's reads; `failed` once any of them did not answer. */
class LiveJudgement {
  failed = false;

  constructor(
    private readonly vcs: GitHubVcsAdapter,
    private readonly ref: RepoRef,
    private readonly pull: PullRequestDetail,
    private readonly repoId: number,
    private readonly request: GitHubGateRequest,
    private readonly consoleBot: () => Promise<string>,
  ) {}

  private failure(error: unknown): string {
    const why = failureOf(error);
    this.failed = true;
    return why;
  }

  private dto(judged: JudgedGate, ci: GateCiDto, baseSha: string | null): GateDto {
    return gateDtoOf(judged, {
      ci,
      base: this.pull.baseRef,
      headSha: this.pull.headSha,
      source: 'github',
      // A project still on GitHub Issues is always judged by the GitHub-era gate; the plugin never asks the console.
      gateSource: 'github',
      mergeable: mergeableOf(this.pull.mergeable),
      draft: this.pull.draft,
      baseSha,
      judgedAt: new Date(this.request.now()).toISOString(),
    });
  }

  private refused(code: GateMissingCode, reason: string, baseSha: string | null = null): GateDto {
    return this.dto(refusedJudgement(code, reason), { state: 'unknown' }, baseSha);
  }

  async judge(): Promise<GateDto> {
    const { pull, vcs, ref } = this;
    let consoleBot: string;
    try {
      consoleBot = await this.consoleBot();
    } catch (error: unknown) {
      return this.refused(
        'refused-github-unreadable',
        `the console app's own login could not be read (${this.failure(error)})`,
      );
    }
    let baseSha: string;
    try {
      const branch = await vcs.branches.get(ref, pull.baseRef);
      if (branch === null) {
        return this.refused('refused-github-unreadable', `the base branch ${pull.baseRef} does not exist`);
      }
      baseSha = branch.sha;
    } catch (error: unknown) {
      return this.refused(
        'refused-github-unreadable',
        `the base branch ${pull.baseRef} could not be read (${this.failure(error)})`,
      );
    }
    let config: string;
    try {
      // At the base branch's commit, never the head: a PR cannot change the policy, reviewers or tracker it is judged by.
      const file = await vcs.files.read(ref, TEAM_CONFIG_IMPORT_PATH, baseSha, TEAM_CONFIG_IMPORT_MAX_BYTES);
      if (file === 'too-large' || (file !== 'not-found' && file.text === null)) {
        return this.refused(
          'refused-config-unreadable',
          `project.yml at the base commit ${baseSha} cannot be read (${file === 'too-large' ? 'too large' : 'not UTF-8'})`,
          baseSha,
        );
      }
      config = file === 'not-found' ? '' : (file.text ?? '');
    } catch (error: unknown) {
      return this.refused(
        'refused-config-unreadable',
        `project.yml at the base commit ${baseSha} could not be read (${this.failure(error)})`,
        baseSha,
      );
    }
    const recorder = linkRecorderOf(linkRecordersOf(this.request.env.LINK_RECORDERS), this.repoId);
    const policy = githubGatePolicy(config, {
      author: pull.authorLogin,
      consoleBot,
      recorder: recorder.kind === 'known' ? recorder.login : null,
    });
    if (!policy.ok) {
      return this.dto(policy.judgement, { state: 'unknown' }, baseSha);
    }
    const [files, reviews, ci, linked] = await Promise.all([
      changedPathsOf(vcs, ref, pull.number),
      this.screenedReviews(policy.policy.logins),
      this.ci(),
      githubLinkedItems(
        {
          number: pull.number,
          title: pull.title,
          body: pull.body,
          headRef: pull.headRef,
          authorLogin: pull.authorLogin,
        },
        recorder,
        this.linkReads(),
        LINK_LIMITS,
      ),
    ]);
    if (files.failed) {
      this.failed = true;
    }
    const judged = judgeGitHubGate(policy.policy, {
      number: pull.number,
      base: pull.baseRef,
      headSha: pull.headSha,
      config,
      paths: files.paths,
      ...(files.unlistedFiles === undefined ? {} : { unlistedFiles: files.unlistedFiles }),
      labels: [...pull.labels, ...linked.labels],
      unknownReasons: [...linked.reasons, ...files.reasons],
      reviews: reviews.reviews,
      reviewScreen: reviews.screen,
      ci,
      blockers: this.blockers(),
    });
    return this.dto(judged, ciDtoOf(ci), baseSha);
  }

  /** What blocks besides CI and verdicts: not open, a draft, a conflict, a head outside the repository. */
  private blockers(): MissingReason[] {
    const { pull } = this;
    const blockers: MissingReason[] = [];
    if (pull.state !== 'open') {
      blockers.push(
        coded(pull.state === 'merged' ? 'pr-merged' : 'pr-closed', `pull request: ${pull.state}`),
      );
    }
    if (pull.draft) {
      blockers.push(coded('pr-draft', 'pull request: draft'));
    }
    if (pull.mergeable === false) {
      blockers.push(coded('pr-conflict', `pull request: conflicts with ${pull.baseRef}`));
    }
    // By id: a fork that took the repository's name is still a fork.
    if (pull.headRepositoryId !== String(this.repoId)) {
      blockers.push(coded('fork-head', 'fork head'));
    }
    return blockers;
  }

  /**
   * The reviews, then (only when a counted login submitted one) their edit history, read second so an edit made in
   * between shows. A history that could not be read in full counts no verdict and makes the judgement uncached.
   */
  private async screenedReviews(
    logins: readonly string[],
  ): Promise<{ readonly reviews: GitHubRead<GitHubReviewFact[]>; readonly screen: ReviewScreen }> {
    const reviews = await this.reviews();
    if (!reviews.ok || !needsReviewHistory(reviews.value, logins)) {
      return { reviews, screen: NOTHING_TO_SCREEN };
    }
    return { reviews, screen: screenReviews(reviews.value, await this.reviewHistory(), logins) };
  }

  private async reviewHistory(): Promise<ReviewHistory> {
    try {
      const read = await this.vcs.pullRequests.reviewEdits(this.ref, this.pull.number, GITHUB_GATE_PAGES);
      if (!read.complete) {
        this.failed = true;
        return { ok: false, why: `more than ${String(GITHUB_GATE_PAGES * 100)} reviews` };
      }
      return { ok: true, value: read.items };
    } catch (error: unknown) {
      return { ok: false, why: this.failure(error) };
    }
  }

  private async reviews(): Promise<GitHubRead<GitHubReviewFact[]>> {
    try {
      const read = await allPages(
        GITHUB_GATE_PAGES,
        async (opts) => this.vcs.pullRequests.reviews(this.ref, this.pull.number, opts),
        'reviews',
      );
      return read.ok
        ? {
            ok: true,
            value: read.value.map((review) => ({
              id: review.id,
              body: review.body,
              commit_id: review.commitId,
              submitted_at: review.submittedAt,
              state: review.state,
              user: { login: review.login, type: review.userType },
            })),
          }
        : read;
    } catch (error: unknown) {
      return { ok: false, why: this.failure(error) };
    }
  }

  /** The head's CI; a list longer than the pages read, or a failed read, is `unknown`, never passed. */
  private async ci(): Promise<GateCi> {
    try {
      const checks = await this.vcs.ci.checks(this.ref, this.pull.headSha, GITHUB_GATE_PAGES);
      if (!checks.runs.complete || !checks.statuses.complete || !checks.suites.complete) {
        return { state: 'unknown' };
      }
      return summariseChecks(
        checks.runs.items,
        checks.statuses.items,
        checks.suites.items.map((suite) => ({
          id: suite.id,
          app: { slug: suite.appSlug },
          status: suite.status,
        })),
      );
    } catch (error: unknown) {
      this.failure(error);
      return { state: 'unknown' };
    }
  }

  private linkReads(): GitHubLinkReads {
    const guarded = async <T>(read: () => Promise<GitHubRead<T>>): Promise<GitHubRead<T>> => {
      try {
        return await read();
      } catch (error: unknown) {
        return { ok: false, why: this.failure(error) };
      }
    };
    return {
      comments: async (number) =>
        guarded(async () => {
          const read = await allPages(
            LINK_THREAD_PAGES,
            async (opts) => this.vcs.issues.comments(this.ref, number, opts),
            'comments',
          );
          return read.ok
            ? {
                ok: true,
                value: read.value.map((comment) => ({
                  id: comment.id,
                  body: comment.body,
                  created_at: comment.createdAt,
                  updated_at: comment.updatedAt,
                  user: { login: comment.login, type: comment.userType },
                })),
              }
            : read;
        }),
      events: async (number) =>
        guarded(async () => {
          // The PR's own events may run long; a linked issue's label history gets one page.
          const pages = number === this.pull.number ? LINK_THREAD_PAGES : 1;
          const read = await allPages(
            pages,
            async (opts) => this.vcs.issues.events(this.ref, number, opts),
            'events',
          );
          return read.ok
            ? {
                ok: true,
                value: read.value.map((event) => ({
                  event: event.event,
                  label: event.labelName === null ? null : { name: event.labelName },
                })),
              }
            : read;
        }),
      issue: async (number) =>
        guarded(async () => {
          const issue = await this.vcs.issues.get(this.ref, number);
          if (issue === null) {
            return { ok: false, why: 'not-found' };
          }
          const labels = issue.labels.map((name) => ({ name }));
          return { ok: true, value: issue.isPullRequest ? { labels, pull_request: true } : { labels } };
        }),
    };
  }
}
