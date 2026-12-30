import {
  GitHubClient,
  githubContentsPath,
  githubGraphql,
  githubPath,
  githubUnexpectedError,
  parseRepoName,
  type FetchLike,
  type GitHubPath,
  type InstallationTokenSource,
  type JsonGuard,
  type RepoName,
} from '@worker/github';
import { checkRunsPageOf, ciStateOf, isGitHubCheckRunsPage } from '@worker/read-models';
import {
  VcsError,
  vcsWriteForbidden,
  type BoundedList,
  type Branch,
  type ChangedFile,
  type CiCheckRun,
  type CiCheckSuite,
  type CiChecks,
  type CiCommitStatus,
  type CiState,
  type FileContent,
  type IssueComment,
  type IssueEvent,
  type IssueSummary,
  type MergeMethod,
  type Page,
  type PageOpts,
  type PullRequest,
  type PullRequestDetail,
  type PullRequestListState,
  type PullRequestReview,
  type PullRequestReviewEdit,
  type RepoRef,
  type Repository,
  type VcsAdapter,
  type VcsCapabilities,
} from '@worker/vcs';
import { orNull, translated } from './errors';
import {
  branchOf,
  changedFileOf,
  checkRunOf,
  checkSuiteOf,
  commitStatusOf,
  isBranchName,
  isCommitSha,
  isRecord,
  issueCommentOf,
  issueEventOf,
  issueSummaryOf,
  mergeBaseOf,
  pullRequestDetailOf,
  pullRequestOf,
  repositoryOf,
  reviewEditOf,
  reviewOf,
} from './records';
import { githubWebhooks } from './webhooks';

/** The contents API answers files up to 1 MB inline; larger ones come without content. */
export const CONTENTS_INLINE_MAX_BYTES = 1024 * 1024;
const DEFAULT_PER_PAGE = 30;
const MAX_PER_PAGE = 100;

/**
 * What the adapter reads through: the transport (the caller's `SubrequestBudget` counts it) and the app's
 * per-repository, read-only token minting (`GitHubAppAuth.tokenSourceFor`, ADR 0003 decision 6).
 */
export interface GitHubVcsConnection {
  readonly fetch: FetchLike;
  readonly auth: { tokenSourceFor(repo: RepoName): InstallationTokenSource };
}

/**
 * The reviews' edit marks (#1556), 100 a page, by repository name; `databaseId` lets the answer be checked against the
 * registered repository's id. No review text: a verdict is read from the REST body and counts only as it was posted.
 */
const REVIEW_EDITS_QUERY = githubGraphql`
query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    databaseId
    pullRequest(number: $number) {
      reviews(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          fullDatabaseId state submittedAt author { __typename login }
          lastEditedAt includesCreatedEdit userContentEdits { totalCount }
        }
      }
    }
  }
}
`;

/** GitHub's cursors are short opaque strings; anything else is not GitHub's answer. */
const CURSOR_MAX_LENGTH = 1024;

const CAPABILITIES: VcsCapabilities = Object.freeze({
  mergeMethods: Object.freeze(['merge', 'squash', 'rebase'] as const),
  draft: true,
  checkRuns: true,
  fileSizeLimit: CONTENTS_INLINE_MAX_BYTES,
});

function pageOf(opts: PageOpts | undefined): { page: number; perPage: number } {
  const page = opts?.page ?? 1;
  const perPage = opts?.perPage ?? DEFAULT_PER_PAGE;
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(perPage) ||
    perPage < 1 ||
    perPage > MAX_PER_PAGE
  ) {
    throw new RangeError('page is a positive integer and perPage 1..100');
  }
  return { page, perPage };
}

function assertNumber(number: number): void {
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new RangeError('a pull request number is a positive integer');
  }
}

/** A guard over GitHub's item that the mapper accepts; the mapper runs again on the narrowed value. */
function mappable<T>(map: (raw: unknown) => T | null): JsonGuard<unknown> {
  return (value: unknown): value is unknown => map(value) !== null;
}

function mapped<T>(raw: unknown, map: (raw: unknown) => T | null, status: number | null = 200): T {
  const value = map(raw);
  if (value === null) {
    throw githubUnexpectedError('GitHub returned an item of an unexpected shape', status);
  }
  return value;
}

function base64Bytes(content: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(content.replace(/\s/g, '')), (char) => char.charCodeAt(0));
  } catch (error: unknown) {
    if (error instanceof DOMException || error instanceof TypeError) {
      return null;
    }
    throw error;
  }
}

function utf8Of(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch (error: unknown) {
    if (error instanceof TypeError) {
      return null;
    }
    throw error;
  }
}

/**
 * The GitHub `VcsAdapter` (ADR 0006 decision 7, ADR 0008 row 3a) over `GitHubClient` and the app's read-only
 * installation tokens: one client per repository, paths built with `githubPath` from the validated `RepoRef`, and
 * list reads one page at a time (`page`/`per_page` queries we build, never a `Link` URL followed). Writes refuse
 * with 403 `vcs-write-forbidden` before any request until #309 3b.
 */
export class GitHubVcsAdapter implements VcsAdapter {
  readonly provider = 'github';
  readonly webhooks = githubWebhooks;
  private readonly clients = new Map<string, GitHubClient>();

  constructor(private readonly connection: GitHubVcsConnection) {}

  capabilities(): VcsCapabilities {
    return CAPABILITIES;
  }

  async repository(ref: RepoRef): Promise<Repository> {
    const repo = this.repoNameOf(ref);
    return translated(async () => {
      const raw = await this.client(repo).getJson(githubPath`/repos/${repo}`, isRecord);
      const repository = mapped(raw, repositoryOf);
      // A rename or a transfer leaves the name pointing at another repository: the registry's id decides.
      if (ref.externalId !== null && repository.externalId !== ref.externalId) {
        throw new VcsError('conflict', {
          type: 'vcs-repository-changed',
          title: 'The repository is not the registered one',
          status: 409,
          detail: 'The name now points at a repository with another id',
        });
      }
      return repository;
    });
  }

  readonly branches = {
    get: async (ref: RepoRef, name: string): Promise<Branch | null> => {
      const repo = this.repoNameOf(ref);
      if (!isBranchName(name)) {
        return null;
      }
      return translated(() =>
        orNull(async () =>
          mapped(
            await this.client(repo).getJson(githubPath`/repos/${repo}/branches/${name}`, isRecord),
            branchOf,
          ),
        ),
      );
    },
    list: async (ref: RepoRef, opts?: PageOpts): Promise<Page<Branch>> => {
      const repo = this.repoNameOf(ref);
      const { page, perPage } = pageOf(opts);
      return this.page(
        repo,
        githubPath`/repos/${repo}/branches?per_page=${perPage}&page=${page}`,
        page,
        branchOf,
      );
    },
  };

  readonly files = {
    read: async (
      ref: RepoRef,
      path: string,
      revision: string,
      max: number,
    ): Promise<FileContent | 'not-found' | 'too-large'> => {
      const repo = this.repoNameOf(ref);
      if (!isBranchName(revision)) {
        throw new RangeError('a revision is a branch, a tag or a commit');
      }
      if (!Number.isSafeInteger(max) || max < 0) {
        throw new RangeError('max is a non-negative integer');
      }
      // Built before the request: a traversal or an empty segment is the caller's bug, never a GitHub read.
      const contentsPath = githubContentsPath(repo, path, revision);
      const raw = await translated(() =>
        orNull(() => this.client(repo).getJson(contentsPath, isContentsAnswer)),
      );
      if (raw === null || Array.isArray(raw) || raw['type'] !== 'file') {
        return 'not-found';
      }
      const size = raw['size'];
      const sha = raw['sha'];
      if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0 || typeof sha !== 'string') {
        throw new VcsError('unavailable', {
          type: 'github-unexpected',
          title: 'Unexpected answer from GitHub',
          status: 502,
          detail: 'GitHub returned a file of an unexpected shape',
        });
      }
      if (size > Math.min(max, CONTENTS_INLINE_MAX_BYTES)) {
        return 'too-large';
      }
      const content = raw['content'];
      // A file GitHub did not inline (over its limit) has `encoding: none` and an empty content.
      if (raw['encoding'] !== 'base64' || typeof content !== 'string') {
        return 'too-large';
      }
      const bytes = base64Bytes(content);
      if (bytes === null || bytes.byteLength !== size) {
        throw new VcsError('unavailable', {
          type: 'github-unexpected',
          title: 'Unexpected answer from GitHub',
          status: 502,
          detail: 'GitHub returned file content that does not decode to its size',
        });
      }
      return { path, sha, size, bytes, text: utf8Of(bytes) };
    },
  };

  readonly pullRequests = {
    get: async (ref: RepoRef, number: number): Promise<PullRequest | null> => {
      const repo = this.repoNameOf(ref);
      assertNumber(number);
      return translated(() =>
        orNull(async () => {
          const raw = await this.client(repo).getJson(githubPath`/repos/${repo}/pulls/${number}`, isRecord);
          return mapped(raw, (value) => pullRequestOf(value, repo.fullName));
        }),
      );
    },
    detail: async (ref: RepoRef, number: number): Promise<PullRequestDetail | null> => {
      const repo = this.repoNameOf(ref);
      assertNumber(number);
      return translated(() =>
        orNull(async () => {
          const raw = await this.client(repo).getJson(githubPath`/repos/${repo}/pulls/${number}`, isRecord);
          return mapped(raw, (value) => pullRequestDetailOf(value, repo.fullName));
        }),
      );
    },
    reviews: async (ref: RepoRef, number: number, opts?: PageOpts): Promise<Page<PullRequestReview>> => {
      const repo = this.repoNameOf(ref);
      assertNumber(number);
      const { page, perPage } = pageOf(opts);
      return this.page(
        repo,
        githubPath`/repos/${repo}/pulls/${number}/reviews?per_page=${perPage}&page=${page}`,
        page,
        reviewOf,
      );
    },
    reviewEdits: async (
      ref: RepoRef,
      number: number,
      maxPages: number,
    ): Promise<BoundedList<PullRequestReviewEdit>> => {
      const repo = this.repoNameOf(ref);
      assertNumber(number);
      if (!Number.isSafeInteger(maxPages) || maxPages < 1) {
        throw new RangeError('maxPages is a positive integer');
      }
      return translated(async () => {
        const items: PullRequestReviewEdit[] = [];
        let after: string | null = null;
        for (let page = 1; page <= maxPages; page += 1) {
          const data: ReviewEditsData = await this.client(repo).graphql(
            REVIEW_EDITS_QUERY,
            { owner: repo.owner, name: repo.name, number, after },
            isReviewEditsData,
          );
          const repository = data.repository;
          if (repository === null) {
            throw githubUnexpectedError('GitHub returned no repository for the reviews');
          }
          // The same check as `repository()`: a name that now answers another repository is not read.
          if (ref.externalId !== null && String(repository.databaseId) !== ref.externalId) {
            throw new VcsError('conflict', {
              type: 'vcs-repository-changed',
              title: 'The repository is not the registered one',
              status: 409,
              detail: 'The name now points at a repository with another id',
            });
          }
          const reviews = repository.pullRequest?.reviews;
          if (reviews === undefined) {
            throw githubUnexpectedError('GitHub returned no pull request for the reviews');
          }
          items.push(...reviews.nodes.map((node) => mapped(node, reviewEditOf)));
          if (!reviews.pageInfo.hasNextPage) {
            return { items, complete: true };
          }
          after = reviews.pageInfo.endCursor;
          if (after === null) {
            throw githubUnexpectedError('GitHub named a next page of reviews without a cursor');
          }
        }
        return { items, complete: false };
      });
    },
    list: async (
      ref: RepoRef,
      filter: { readonly state: PullRequestListState; readonly base?: string },
      opts?: PageOpts,
    ): Promise<Page<PullRequest>> => {
      const repo = this.repoNameOf(ref);
      const { page, perPage } = pageOf(opts);
      if (filter.base !== undefined && !isBranchName(filter.base)) {
        throw new RangeError('base is a branch name');
      }
      const state = filter.state;
      const path =
        filter.base === undefined
          ? githubPath`/repos/${repo}/pulls?state=${state}&per_page=${perPage}&page=${page}`
          : githubPath`/repos/${repo}/pulls?state=${state}&base=${filter.base}&per_page=${perPage}&page=${page}`;
      return this.page(repo, path, page, (value) => pullRequestOf(value, repo.fullName));
    },
    files: async (ref: RepoRef, number: number, opts?: PageOpts): Promise<Page<ChangedFile>> => {
      const repo = this.repoNameOf(ref);
      assertNumber(number);
      const { page, perPage } = pageOf(opts);
      return this.page(
        repo,
        githubPath`/repos/${repo}/pulls/${number}/files?per_page=${perPage}&page=${page}`,
        page,
        changedFileOf,
      );
    },
    mergeBase: async (ref: RepoRef, baseRef: string, headSha: string): Promise<string | null> => {
      const repo = this.repoNameOf(ref);
      if (!isBranchName(baseRef) || !isCommitSha(headSha)) {
        throw new RangeError('a merge base is of a branch and a commit sha');
      }
      return translated(() =>
        orNull(async () => {
          // Only the first page carries the changed files with their patches, and none of them is needed.
          const raw = await this.client(repo).getJson(
            githubPath`/repos/${repo}/compare/${baseRef}...${headSha}?per_page=${1}&page=${2}`,
            isRecord,
          );
          return mapped(raw, mergeBaseOf);
        }),
      );
    },
    // Unused params kept on the stubs below (not `()`) so this object's inferred type still matches
    // VcsAdapter's full method signatures — callers can be typechecked against the real interface, not a
    // narrower one `implements` happens to allow structurally.
    create: async (
      _ref: RepoRef,
      _input: {
        readonly head: string;
        readonly base: string;
        readonly title: string;
        readonly body: string;
        readonly draft?: boolean;
      },
    ): Promise<PullRequest> => {
      throw vcsWriteForbidden('pullRequests.create');
    },
    updateBranch: async (_ref: RepoRef, _number: number): Promise<void> => {
      throw vcsWriteForbidden('pullRequests.updateBranch');
    },
    comment: async (_ref: RepoRef, _number: number, _body: string): Promise<void> => {
      throw vcsWriteForbidden('pullRequests.comment');
    },
    merge: async (
      _ref: RepoRef,
      _number: number,
      _input: { readonly method: MergeMethod; readonly expectedHeadSha: string; readonly title?: string },
    ): Promise<never> => {
      throw vcsWriteForbidden('pullRequests.merge');
    },
  };

  readonly issues = {
    get: async (ref: RepoRef, number: number): Promise<IssueSummary | null> => {
      const repo = this.repoNameOf(ref);
      assertNumber(number);
      return translated(() =>
        orNull(async () =>
          mapped(
            await this.client(repo).getJson(githubPath`/repos/${repo}/issues/${number}`, isRecord),
            issueSummaryOf,
          ),
        ),
      );
    },
    comments: async (ref: RepoRef, number: number, opts?: PageOpts): Promise<Page<IssueComment>> => {
      const repo = this.repoNameOf(ref);
      assertNumber(number);
      const { page, perPage } = pageOf(opts);
      return this.page(
        repo,
        githubPath`/repos/${repo}/issues/${number}/comments?per_page=${perPage}&page=${page}`,
        page,
        issueCommentOf,
      );
    },
    events: async (ref: RepoRef, number: number, opts?: PageOpts): Promise<Page<IssueEvent>> => {
      const repo = this.repoNameOf(ref);
      assertNumber(number);
      const { page, perPage } = pageOf(opts);
      return this.page(
        repo,
        githubPath`/repos/${repo}/issues/${number}/events?per_page=${perPage}&page=${page}`,
        page,
        issueEventOf,
      );
    },
  };

  readonly ci = {
    /** The head's latest check runs (#131's one read), summarised by `ciStateOf` of `@worker/read-models`. */
    status: async (ref: RepoRef, sha: string): Promise<CiState> => {
      const repo = this.repoNameOf(ref);
      if (!isCommitSha(sha)) {
        throw new RangeError('a commit sha is 40 lower-case hex');
      }
      return translated(async () => {
        const raw = await this.client(repo).getJson(
          githubPath`/repos/${repo}/commits/${sha}/check-runs?filter=latest&per_page=${100}`,
          isGitHubCheckRunsPage,
        );
        return ciStateOf(checkRunsPageOf(raw));
      });
    },
    /**
     * Check runs (`filter=latest`), commit statuses and check suites of `sha` (#1556), each up to `maxPages` pages of
     * 100 asked for by number. Runs and suites come wrapped with GitHub's `total_count`, which says whether more
     * exist; statuses are a plain list whose `Link` says it.
     */
    checks: async (ref: RepoRef, sha: string, maxPages: number): Promise<CiChecks> => {
      const repo = this.repoNameOf(ref);
      if (!isCommitSha(sha)) {
        throw new RangeError('a commit sha is 40 lower-case hex');
      }
      if (!Number.isSafeInteger(maxPages) || maxPages < 1) {
        throw new RangeError('maxPages is a positive integer');
      }
      const runs = await this.countedPages(
        repo,
        (page) =>
          githubPath`/repos/${repo}/commits/${sha}/check-runs?filter=latest&per_page=${MAX_PER_PAGE}&page=${page}`,
        'check_runs',
        maxPages,
        checkRunOf,
      );
      const statuses: BoundedList<CiCommitStatus> = await this.pages(maxPages, async (page) =>
        this.page(
          repo,
          githubPath`/repos/${repo}/commits/${sha}/statuses?per_page=${MAX_PER_PAGE}&page=${page}`,
          page,
          commitStatusOf,
        ),
      );
      const suites = await this.countedPages(
        repo,
        (page) =>
          githubPath`/repos/${repo}/commits/${sha}/check-suites?per_page=${MAX_PER_PAGE}&page=${page}`,
        'check_suites',
        maxPages,
        checkSuiteOf,
      );
      return { runs, statuses, suites };
    },
  };

  readonly credentials = {
    gitToken: async (_ref: RepoRef, _scope: 'read' | 'write', _ttlSeconds: number): Promise<never> => {
      throw vcsWriteForbidden('credentials.gitToken');
    },
  };

  /** Pages 1…`maxPages` of a list read by `read`, stopping at its last page. */
  private async pages<T>(
    maxPages: number,
    read: (page: number) => Promise<Page<T>>,
  ): Promise<BoundedList<T>> {
    const items: T[] = [];
    let next: number | null = 1;
    while (next !== null && next <= maxPages) {
      const page: Page<T> = await read(next);
      items.push(...page.items);
      next = page.nextPage;
    }
    return { items, complete: next === null };
  }

  /** A wrapped list (`{total_count, <key>: [...]}`), pages read until the count is reached or `maxPages` is spent. */
  private async countedPages<T>(
    repo: RepoName,
    pathOf: (page: number) => GitHubPath,
    key: 'check_runs' | 'check_suites',
    maxPages: number,
    map: (raw: unknown) => T | null,
  ): Promise<BoundedList<T>> {
    return translated(async () => {
      const items: T[] = [];
      let total = 0;
      for (let page = 1; page <= maxPages; page += 1) {
        const raw = await this.client(repo).getJson(pathOf(page), (value) => isCountedPage(value, key));
        const rows = raw[key] as unknown[];
        total = raw['total_count'] as number;
        items.push(...rows.map((row) => mapped(row, map)));
        if (items.length >= total || rows.length < MAX_PER_PAGE) {
          break;
        }
      }
      return { items, complete: items.length >= total };
    });
  }

  private repoNameOf(ref: RepoRef): RepoName {
    if (ref.provider !== 'github') {
      throw new TypeError('the GitHub adapter reads GitHub repositories only');
    }
    return parseRepoName(`${ref.owner}/${ref.name}`);
  }

  private client(repo: RepoName): GitHubClient {
    const key = repo.fullName.toLowerCase();
    let client = this.clients.get(key);
    if (client === undefined) {
      client = new GitHubClient(this.connection.fetch, this.connection.auth.tokenSourceFor(repo));
      this.clients.set(key, client);
    }
    return client;
  }

  /**
   * One page of a list; GitHub's `Link: rel="next"` says only whether there is another, it is never followed. A next
   * link off api.github.com is `github-unexpected`, never "the last page": a caller deciding that a row it no longer
   * sees is closed must not decide it on a list GitHub said goes on (#481).
   */
  private async page<T>(
    repo: RepoName,
    path: GitHubPath,
    page: number,
    map: (raw: unknown) => T | null,
  ): Promise<Page<T>> {
    return translated(async () => {
      const read = await this.client(repo).paginateBounded(path, mappable(map), {
        maxPages: 1,
        unfollowableNext: 'unexpected',
      });
      return { items: read.items.map((raw) => mapped(raw, map)), nextPage: read.complete ? null : page + 1 };
    });
  }
}

function isCountedPage(value: unknown, key: string): value is Readonly<Record<string, unknown>> {
  if (!isRecord(value)) {
    return false;
  }
  const total = value['total_count'];
  return typeof total === 'number' && Number.isSafeInteger(total) && total >= 0 && Array.isArray(value[key]);
}

interface ReviewEditsData {
  readonly repository: {
    readonly databaseId: number;
    readonly pullRequest: {
      readonly reviews: {
        readonly pageInfo: { readonly hasNextPage: boolean; readonly endCursor: string | null };
        readonly nodes: readonly unknown[];
      };
    } | null;
  } | null;
}

function isPageInfo(value: unknown): value is { hasNextPage: boolean; endCursor: string | null } {
  if (!isRecord(value) || typeof value['hasNextPage'] !== 'boolean') {
    return false;
  }
  const cursor = value['endCursor'];
  return (
    cursor === null || (typeof cursor === 'string' && cursor.length > 0 && cursor.length <= CURSOR_MAX_LENGTH)
  );
}

/** GraphQL's answer to `REVIEW_EDITS_QUERY`; each node is narrowed by `reviewEditOf`. */
function isReviewEditsData(value: unknown): value is ReviewEditsData {
  if (!isRecord(value)) {
    return false;
  }
  const repository = value['repository'];
  if (repository === null) {
    return true;
  }
  if (!isRecord(repository) || !Number.isSafeInteger(repository['databaseId'])) {
    return false;
  }
  const pull = repository['pullRequest'];
  if (pull === null) {
    return true;
  }
  if (!isRecord(pull) || !isRecord(pull['reviews'])) {
    return false;
  }
  const reviews = pull['reviews'];
  return (
    isPageInfo(reviews['pageInfo']) &&
    Array.isArray(reviews['nodes']) &&
    reviews['nodes'].length <= MAX_PER_PAGE
  );
}

function isContentsAnswer(value: unknown): value is Readonly<Record<string, unknown>> | unknown[] {
  return Array.isArray(value) || isRecord(value);
}
