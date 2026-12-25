/**
 * Test and local-run only: a stateful stand-in for GitHub's side of the owner connection — the authorize step, the
 * token endpoint (code + PKCE, single-use rotating refresh tokens, errors in a 200's JSON `error`), `GET /user`,
 * grant and token revocation, and the owner's issue comments (#10: accepted only with a live owner access token). The api specs use it through `fetch`; `nx run api:fake-github` serves it as a local Worker.
 *
 * Issue threads (#114): an issue seeded with `seedIssue` is served like a public repository's — `GET` of the issue,
 * its comments and the repository need no token — and takes labels (`POST …/labels`, `DELETE …/labels/{name}`) and
 * comments from a live owner token, so the run log can be paused, resumed and read back in one place.
 *
 * Milestones (#218): a repository seeded with `seedMilestones` lists them like a public repository's
 * (`GET …/milestones?state=`, sorted by due date as GitHub does) and takes `POST …/milestones` and
 * `PATCH …/milestones/{number}` from a live owner token; a title already taken is GitHub's 422 `already_exists`.
 *
 * Grants (#86): like GitHub, one grant per user — a second authorize by the same user adds tokens to the live grant,
 * so a grant revoke ends the earlier pair too. `DELETE …/token` ends that access token only; its refresh token stays
 * redeemable, because GitHub's docs do not promise more and the console must not count on it. Redeeming a refresh
 * token ends it and the access token of its own pair only (#831).
 *
 * Not confirmed against real GitHub yet (#901): that last rule follows GitHub's documentation, which says only that
 * a refresh token is single-use. If GitHub also ended the other access tokens of the grant, the pair a reconnect has
 * just stored would get a 401 on first use and be refreshed. The owner checks this after the first real reconnect
 * (`docs/runbooks/deploy-and-rollback.md`, "Owner reconnect: check the fresh token on real GitHub"); record the
 * result and its date here, and change the rule if GitHub differs.
 */

import { base64Of, sha1Hex } from '../lib/encoding';

export interface FakeUser {
  readonly login: string;
  readonly id: number;
  /** The profile name `GET /user` answers (#775); absent like a profile without one. */
  readonly name?: string;
}

/** One-shot faults for the next matching request. */
export type FakeFault =
  | 'refresh-unavailable'
  | 'refresh-bad-refresh-token'
  | 'revoke-unavailable'
  | 'token-revoke-unavailable'
  | 'exchange-non-expiring'
  | 'user-unavailable'
  | 'authorize-denied'
  | 'comment-token-rejected'
  | 'comment-unavailable'
  | 'milestone-unavailable';

/** A comment the owner's token wrote (`POST /repos/{owner}/{repo}/issues/{n}/comments`). */
export interface FakeComment {
  readonly id: number;
  readonly repo: string;
  readonly issue: number;
  readonly body: string;
  readonly author: string;
}

export interface FakeGitHubOAuthOptions {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly accessLifetimeSeconds?: number;
  readonly refreshLifetimeSeconds?: number;
  /** Milliseconds since the epoch. */
  readonly now?: () => number;
  /** Delay of the refresh answer (concurrency tests). */
  readonly refreshDelayMs?: number;
  /** Put after `ghu_`/`ghr_` in every minted token, e.g. `TESTSENTINEL` for the sentinel checks. */
  readonly tokenTag?: string;
}

interface PendingCode {
  readonly user: FakeUser;
  readonly challenge: string;
  readonly redirectUri: string;
  readonly expiresAt: number;
}

interface IssuedToken {
  readonly grant: number;
  readonly expiresAt: number;
  used: boolean;
  /** Refresh tokens only: the access token issued with it, which its redemption ends. */
  readonly pairedAccessToken?: string;
}

export interface FakeCall {
  readonly method: string;
  readonly url: string;
}

/** An issue thread the fake serves (#114). */
export interface FakeIssueSeed {
  readonly repo: string;
  readonly number: number;
  readonly title: string;
  /** Who opened it; the run log trusts its author's entries. */
  readonly author: string;
  readonly labels?: readonly string[];
  /** `owner.login` / `owner.id` of `GET /repos/{repo}`. */
  readonly repoOwner?: FakeUser;
  /** The milestone's title (#219); none by default. */
  readonly milestone?: string | null;
  readonly state?: 'open' | 'closed';
  /** Served as a pull request (`pull_request` set). */
  readonly isPullRequest?: boolean;
}

interface FakeThreadComment {
  readonly id: number;
  readonly body: string;
  readonly author: string;
  /** `user.id`: the numeric id the decision import trusts (#1327 S4); absent for a seed that names none. */
  readonly authorId?: number;
  readonly authorType: 'User' | 'Bot';
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** A comment put straight into a seeded thread (a team entry written earlier, an edited one). */
export interface FakeThreadCommentSeed {
  readonly body: string;
  readonly author: string;
  /** `user.id` (#1327 S4): the owner's id makes the comment the owner's; a login alone proves nothing. */
  readonly authorId?: number;
  /** `user.type`; `User` by default, `Bot` for an app's `…[bot]` login (#219). */
  readonly authorType?: 'User' | 'Bot';
  /** Milliseconds since the epoch. */
  readonly createdAt: number;
  /** Defaults to `createdAt`; a later value makes the comment edited. */
  readonly updatedAt?: number;
}

/** A milestone the fake serves (#218); `number` is assigned in seed order when left out. */
export interface FakeMilestoneSeed {
  readonly number?: number;
  readonly title: string;
  readonly state?: 'open' | 'closed';
  /** As GitHub stores it, e.g. `2026-10-14T12:00:00Z`; `null` without a due date. */
  readonly dueOn: string | null;
}

export interface FakeMilestone {
  readonly number: number;
  title: string;
  state: 'open' | 'closed';
  dueOn: string | null;
}

/** A milestone write as it arrived, the raw JSON body included (byte-for-byte assertions). */
export interface FakeMilestoneWrite {
  readonly method: 'POST' | 'PATCH';
  readonly repo: string;
  /** The milestone a PATCH addressed; `null` for a POST. */
  readonly number: number | null;
  readonly body: string;
  readonly author: string;
}

interface FakeIssue {
  readonly seed: FakeIssueSeed;
  readonly labels: string[];
  readonly comments: FakeThreadComment[];
  milestone: string | null;
  state: 'open' | 'closed';
}

const CODE_LIFETIME_MS = 10 * 60 * 1000;
const COMMENTS_PATH = /^\/repos\/([^/]+)\/([^/]+)\/issues\/([0-9]+)\/comments$/;
const ISSUE_PATH = /^\/repos\/([^/]+)\/([^/]+)\/issues\/([0-9]+)$/;
const REPO_COMMENTS_PATH = /^\/repos\/([^/]+)\/([^/]+)\/issues\/comments$/;
const LABELS_PATH = /^\/repos\/([^/]+)\/([^/]+)\/issues\/([0-9]+)\/labels(?:\/([^/]+))?$/;
const REPO_PATH = /^\/repos\/([^/]+)\/([^/]+)$/;
const MILESTONES_PATH = /^\/repos\/([^/]+)\/([^/]+)\/milestones(?:\/([0-9]+))?$/;
const PULLS_PATH = /^\/repos\/([^/]+)\/([^/]+)\/pulls$/;
const PULL_PATH = /^\/repos\/([^/]+)\/([^/]+)\/pulls\/([0-9]+)$/;
const TREE_PATH = /^\/repos\/([^/]+)\/([^/]+)\/git\/trees\/([0-9a-f]{40})$/;
const BLOB_PATH = /^\/repos\/([^/]+)\/([^/]+)\/git\/blobs\/([0-9a-f]{40})$/;

/** One file a seeded commit changed: its blob sha (unique to the commit and path) and its bytes. */
interface FakeCommitFile {
  readonly path: string;
  readonly sha: string;
  readonly bytes: Uint8Array;
}

/** GitHub's second-precision timestamps. */
function githubTime(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 19)}Z`;
}

function random(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
}

async function challengeOf(verifier: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  let binary = '';
  for (const byte of digest) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

export class FakeGitHubOAuth {
  readonly calls: FakeCall[] = [];
  readonly comments: FakeComment[] = [];
  private threadComments = 0;
  /** The account that approves on the authorize page. */
  user: FakeUser = { login: 'geeera', id: 1001 };
  private readonly faults = new Set<FakeFault>();
  private readonly codes = new Map<string, PendingCode>();
  private readonly accessTokens = new Map<string, IssuedToken>();
  private readonly refreshTokens = new Map<string, IssuedToken>();
  private readonly grants = new Map<number, { readonly user: FakeUser; active: boolean }>();
  private nextGrant = 1;
  private readonly now: () => number;
  private readonly issues = new Map<string, FakeIssue>();
  private readonly milestones = new Map<string, FakeMilestone[]>();
  private readonly pulls = new Map<string, readonly Readonly<Record<string, unknown>>[]>();
  /** Seeded commits by `repo@sha`: only the files they changed (#1173). */
  private readonly commits = new Map<string, readonly FakeCommitFile[]>();
  readonly milestoneWrites: FakeMilestoneWrite[] = [];

  constructor(private readonly options: FakeGitHubOAuthOptions) {
    this.now = options.now ?? (() => Date.now());
  }

  /** `fetch` for the Worker: the real github.com / api.github.com URLs. */
  readonly fetch = async (input: string, init: RequestInit): Promise<Response> =>
    this.handle(new Request(input, init));

  fail(fault: FakeFault): void {
    this.faults.add(fault);
  }

  refreshCalls(): number {
    return this.calls.filter(
      (call) => call.method === 'POST' && call.url.endsWith('/login/oauth/access_token'),
    ).length;
  }

  activeGrants(): number {
    return [...this.grants.values()].filter((grant) => grant.active).length;
  }

  /** The owner pressing "Authorize" on GitHub's page: validates the request and returns the `code`. */
  authorize(authorizeUrl: string, user: FakeUser = this.user): string {
    const url = new URL(authorizeUrl);
    const params = url.searchParams;
    if (
      url.origin !== 'https://github.com' ||
      url.pathname !== '/login/oauth/authorize' ||
      params.get('client_id') !== this.options.clientId ||
      params.get('code_challenge_method') !== 'S256' ||
      (params.get('code_challenge') ?? '') === '' ||
      (params.get('redirect_uri') ?? '') === ''
    ) {
      throw new Error('the fake GitHub refused the authorize request');
    }
    const code = random(10);
    this.codes.set(code, {
      user,
      challenge: params.get('code_challenge') ?? '',
      redirectUri: params.get('redirect_uri') ?? '',
      expiresAt: this.now() + CODE_LIFETIME_MS,
    });
    return code;
  }

  /** Serves an issue thread (#114); seeding it again resets its labels and comments. */
  seedIssue(seed: FakeIssueSeed): void {
    this.issues.set(`${seed.repo.toLowerCase()}#${seed.number}`, {
      seed,
      labels: [...(seed.labels ?? [])],
      comments: [],
      milestone: seed.milestone ?? null,
      state: seed.state ?? 'open',
    });
  }

  /** Moves a seeded issue to another milestone or closes it, as the PM would meanwhile (#219). */
  updateIssue(
    repo: string,
    number: number,
    change: { readonly milestone?: string | null; readonly state?: 'open' | 'closed' },
  ): void {
    const issue = this.issues.get(`${repo.toLowerCase()}#${number}`);
    if (issue === undefined) {
      throw new Error(`the fake GitHub serves no issue ${repo}#${number}`);
    }
    if (change.milestone !== undefined) {
      issue.milestone = change.milestone;
    }
    if (change.state !== undefined) {
      issue.state = change.state;
    }
  }

  /** Appends a comment to a seeded thread, as if written at `createdAt`. */
  addComment(repo: string, number: number, seed: FakeThreadCommentSeed): number {
    const issue = this.issues.get(`${repo.toLowerCase()}#${number}`);
    if (issue === undefined) {
      throw new Error(`the fake GitHub serves no issue ${repo}#${number}`);
    }
    // Unique across threads, as GitHub's comment ids are: the repository-wide list pages by them.
    this.threadComments += 1;
    const id = 6_000_000 + this.threadComments;
    issue.comments.push({
      id,
      body: seed.body,
      author: seed.author,
      ...(seed.authorId === undefined ? {} : { authorId: seed.authorId }),
      authorType: seed.authorType ?? 'User',
      createdAt: githubTime(seed.createdAt),
      updatedAt: githubTime(seed.updatedAt ?? seed.createdAt),
    });
    return id;
  }

  /** Serves `seeds` as the repository's milestones (#218); seeding again replaces them. */
  seedMilestones(repo: string, seeds: readonly FakeMilestoneSeed[]): void {
    let next = 1;
    const list = seeds.map((seed): FakeMilestone => {
      const number = seed.number ?? next;
      next = Math.max(next, number) + 1;
      return { number, title: seed.title, state: seed.state ?? 'open', dueOn: seed.dueOn };
    });
    this.milestones.set(repo.toLowerCase(), list);
  }

  /**
   * Forgets the repository's seeded milestones (#382): its milestone reads answer 404 again, so the api's mock
   * serves its own (dated relative to today) — what a spec leaves behind for the next one.
   */
  clearMilestones(repo: string): void {
    this.milestones.delete(repo.toLowerCase());
  }

  /**
   * Serves `pulls` as the repository's open pull requests, as GitHub's JSON (#277: an e2e moves a design's head
   * commit after the console loaded its list); seeding again replaces them. A repository never seeded answers 404,
   * so the api's mock keeps its own list.
   */
  seedPulls(repo: string, pulls: readonly Readonly<Record<string, unknown>>[]): void {
    this.pulls.set(repo.toLowerCase(), pulls);
  }

  /**
   * Forgets the repository's seeded pull requests (#858): its pulls read answers 404 again, so the api's mock serves
   * its default list. An empty seed would not do: it answers `[]` and hides the mock's pull request.
   */
  clearPulls(repo: string): void {
    this.pulls.delete(repo.toLowerCase());
  }

  /**
   * Forgets every seeded issue thread of the repository (#1327 S4): its issue and comment reads answer 404 again, so
   * the api's mock serves them, and the repository-wide comment list holds only what a spec seeds next.
   */
  clearIssues(repo: string): void {
    const prefix = `${repo.toLowerCase()}#`;
    for (const key of [...this.issues.keys()]) {
      if (key.startsWith(prefix)) {
        this.issues.delete(key);
      }
    }
  }

  /**
   * A commit that changed `files` (path → text) on top of the api's mock snapshot (#1173: the designer's job pushes a
   * new `design.json` to the design PR). `GET …/git/trees/{sha}` answers the changed files only, which the local api
   * lays over the mock's tree; `GET …/git/blobs/{sha}` serves their bytes. Seeding the same sha again replaces it.
   */
  async seedCommit(repo: string, sha: string, files: Readonly<Record<string, string>>): Promise<void> {
    if (!/^[0-9a-f]{40}$/.test(sha)) {
      throw new Error(`a commit sha is 40 hex characters: ${sha}`);
    }
    const key = `${repo.toLowerCase()}@${sha}`;
    this.commits.set(
      key,
      await Promise.all(
        Object.entries(files).map(async ([path, text]) => ({
          path,
          sha: await sha1Hex(`blob:${key}:${path}`),
          bytes: new TextEncoder().encode(text),
        })),
      ),
    );
  }

  private commitTree(repo: string, sha: string): Response {
    const files = this.commits.get(`${repo.toLowerCase()}@${sha}`);
    if (files === undefined) {
      return json(404, { message: 'Not Found' });
    }
    return json(200, {
      sha,
      tree: files.map((file) => ({
        path: file.path,
        mode: '100644',
        type: 'blob',
        sha: file.sha,
        size: file.bytes.byteLength,
      })),
      truncated: false,
    });
  }

  private commitBlob(repo: string, sha: string, accept: string): Response {
    const prefix = `${repo.toLowerCase()}@`;
    const found = [...this.commits.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .flatMap(([, files]) => files)
      .find((file) => file.sha === sha);
    if (found === undefined) {
      return json(404, { message: 'Not Found' });
    }
    if (accept.includes('raw')) {
      return new Response(found.bytes, {
        status: 200,
        headers: { 'Content-Type': 'application/vnd.github.raw' },
      });
    }
    return json(200, {
      sha,
      size: found.bytes.byteLength,
      encoding: 'base64',
      content: base64Of(found.bytes),
    });
  }

  /** The repository's milestones as they are now, for assertions; empty when none were seeded. */
  milestonesOf(repo: string): readonly FakeMilestone[] {
    return this.milestones.get(repo.toLowerCase()) ?? [];
  }

  /** The labels of a seeded issue, for assertions. */
  labelsOf(repo: string, number: number): readonly string[] {
    return this.issues.get(`${repo.toLowerCase()}#${number}`)?.labels ?? [];
  }

  /** Issues a pair without the web flow (to seed a connection in tests). */
  issuePair(user: FakeUser = this.user): { accessToken: string; refreshToken: string } {
    return this.mint(this.grantFor(user));
  }

  /** Whether GitHub would accept this access token now (a live token of a live grant). */
  isAccessTokenLive(accessToken: string): boolean {
    const token = this.accessTokens.get(accessToken);
    return (
      token !== undefined && token.expiresAt > this.now() && this.grants.get(token.grant)?.active === true
    );
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    this.calls.push({ method: request.method, url: `${url.origin}${url.pathname}` });
    if (
      url.origin === 'https://github.com' &&
      request.method === 'GET' &&
      url.pathname === '/login/oauth/authorize'
    ) {
      return this.authorizePage(url);
    }
    if (
      url.origin === 'https://github.com' &&
      request.method === 'POST' &&
      url.pathname === '/login/oauth/access_token'
    ) {
      return this.tokenEndpoint(new URLSearchParams(await request.text()));
    }
    if (url.origin === 'https://api.github.com' && request.method === 'GET' && url.pathname === '/user') {
      return this.userEndpoint(request);
    }
    const comments = COMMENTS_PATH.exec(url.pathname);
    if (url.origin === 'https://api.github.com' && request.method === 'POST' && comments !== null) {
      return this.commentEndpoint(request, `${comments[1] ?? ''}/${comments[2] ?? ''}`, Number(comments[3]));
    }
    const milestones = MILESTONES_PATH.exec(url.pathname);
    if (url.origin === 'https://api.github.com' && milestones !== null) {
      return this.milestonesEndpoint(
        request,
        url,
        `${milestones[1] ?? ''}/${milestones[2] ?? ''}`,
        milestones[3] === undefined ? null : Number(milestones[3]),
      );
    }
    const tree = TREE_PATH.exec(url.pathname);
    if (url.origin === 'https://api.github.com' && request.method === 'GET' && tree !== null) {
      return this.commitTree(`${tree[1] ?? ''}/${tree[2] ?? ''}`, tree[3] ?? '');
    }
    const blob = BLOB_PATH.exec(url.pathname);
    if (url.origin === 'https://api.github.com' && request.method === 'GET' && blob !== null) {
      return this.commitBlob(
        `${blob[1] ?? ''}/${blob[2] ?? ''}`,
        blob[3] ?? '',
        request.headers.get('Accept') ?? '',
      );
    }
    const pulls = PULLS_PATH.exec(url.pathname);
    if (url.origin === 'https://api.github.com' && request.method === 'GET' && pulls !== null) {
      const seeded = this.pulls.get(`${pulls[1] ?? ''}/${pulls[2] ?? ''}`.toLowerCase());
      if (seeded === undefined) {
        return json(404, { message: 'Not Found' });
      }
      const state = url.searchParams.get('state') ?? 'open';
      return json(
        200,
        seeded.filter((pull) => state === 'all' || (pull['state'] ?? 'open') === state),
      );
    }
    const pull = PULL_PATH.exec(url.pathname);
    if (url.origin === 'https://api.github.com' && request.method === 'GET' && pull !== null) {
      // #1556 slice 2: one of the seeded pull requests, body and all, by its number.
      const found = this.pulls
        .get(`${pull[1] ?? ''}/${pull[2] ?? ''}`.toLowerCase())
        ?.find((item) => String(item['number']) === pull[3]);
      return found === undefined ? json(404, { message: 'Not Found' }) : json(200, found);
    }
    if (url.origin === 'https://api.github.com') {
      const thread = await this.threadEndpoint(request, url);
      if (thread !== null) {
        return thread;
      }
    }
    const revoke = /^\/applications\/([^/]+)\/(grant|token)$/.exec(url.pathname);
    if (url.origin === 'https://api.github.com' && request.method === 'DELETE' && revoke !== null) {
      return this.revokeEndpoint(
        request,
        decodeURIComponent(revoke[1] ?? ''),
        revoke[2] === 'grant' ? 'grant' : 'token',
      );
    }
    return json(404, { message: 'Not Found' });
  }

  private takeFault(fault: FakeFault): boolean {
    return this.faults.delete(fault);
  }

  /** The browser at GitHub: approves as `user` and redirects back, like the owner pressing Authorize. */
  private authorizePage(url: URL): Response {
    const redirect = new URL(url.searchParams.get('redirect_uri') ?? 'about:blank');
    redirect.searchParams.set('state', url.searchParams.get('state') ?? '');
    if (this.takeFault('authorize-denied')) {
      redirect.searchParams.set('error', 'access_denied');
    } else {
      redirect.searchParams.set('code', this.authorize(url.href));
    }
    return new Response(null, { status: 302, headers: { Location: redirect.href } });
  }

  private async tokenEndpoint(form: URLSearchParams): Promise<Response> {
    if (
      form.get('client_id') !== this.options.clientId ||
      form.get('client_secret') !== this.options.clientSecret
    ) {
      return json(200, { error: 'incorrect_client_credentials' });
    }
    if (form.get('grant_type') === 'refresh_token') {
      if (this.options.refreshDelayMs !== undefined) {
        await new Promise((resolve) => setTimeout(resolve, this.options.refreshDelayMs));
      }
      if (this.takeFault('refresh-unavailable')) {
        return json(502, { message: 'unavailable' });
      }
      const refresh = this.refreshTokens.get(form.get('refresh_token') ?? '');
      if (
        this.takeFault('refresh-bad-refresh-token') ||
        refresh === undefined ||
        refresh.used ||
        refresh.expiresAt <= this.now() ||
        this.grants.get(refresh.grant)?.active !== true
      ) {
        return json(200, {
          error: 'bad_refresh_token',
          error_description: 'The refresh token passed is incorrect or expired.',
        });
      }
      refresh.used = true;
      // GitHub: a refresh ends the old access token of its own chain; other pairs of the grant stay live.
      if (refresh.pairedAccessToken !== undefined) {
        this.accessTokens.delete(refresh.pairedAccessToken);
      }
      return json(200, this.pairBody(this.mint(refresh.grant)));
    }
    const pending = this.codes.get(form.get('code') ?? '');
    this.codes.delete(form.get('code') ?? '');
    if (
      pending === undefined ||
      pending.expiresAt <= this.now() ||
      pending.redirectUri !== form.get('redirect_uri') ||
      pending.challenge !== (await challengeOf(form.get('code_verifier') ?? ''))
    ) {
      return json(200, { error: 'bad_verification_code' });
    }
    const pair = this.mint(this.grantFor(pending.user));
    if (this.takeFault('exchange-non-expiring')) {
      return json(200, { access_token: pair.accessToken, token_type: 'bearer', scope: '' });
    }
    return json(200, this.pairBody(pair));
  }

  private issueOf(
    owner: string | undefined,
    name: string | undefined,
    number: string | undefined,
  ): FakeIssue | undefined {
    return this.issues.get(`${`${owner ?? ''}/${name ?? ''}`.toLowerCase()}#${Number(number)}`);
  }

  /** Reads and label writes of seeded issue threads; `null` when the path is not one of them. */
  private async threadEndpoint(request: Request, url: URL): Promise<Response | null> {
    const method = request.method;
    const issuePath = ISSUE_PATH.exec(url.pathname);
    if (method === 'GET' && issuePath !== null) {
      const issue = this.issueOf(issuePath[1], issuePath[2], issuePath[3]);
      return issue === undefined ? json(404, { message: 'Not Found' }) : json(200, this.issueJson(issue));
    }
    const repoComments = REPO_COMMENTS_PATH.exec(url.pathname);
    if (method === 'GET' && repoComments !== null) {
      return this.repoCommentsJson(`${repoComments[1] ?? ''}/${repoComments[2] ?? ''}`, url);
    }
    const commentsPath = COMMENTS_PATH.exec(url.pathname);
    if (method === 'GET' && commentsPath !== null) {
      const issue = this.issueOf(commentsPath[1], commentsPath[2], commentsPath[3]);
      if (issue === undefined) {
        return json(404, { message: 'Not Found' });
      }
      const perPage = Math.min(Math.max(Number(url.searchParams.get('per_page') ?? 30) || 30, 1), 100);
      const page = Math.max(Number(url.searchParams.get('page') ?? 1) || 1, 1);
      const items = issue.comments
        .slice((page - 1) * perPage, page * perPage)
        .map((c) => this.commentJson(issue, c));
      const headers: Record<string, string> = {};
      if (page * perPage < issue.comments.length) {
        const next = new URL(url.href);
        next.searchParams.set('page', String(page + 1));
        next.searchParams.set('per_page', String(perPage));
        headers['Link'] = `<${next.href}>; rel="next"`;
      }
      return new Response(JSON.stringify(items), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ...headers },
      });
    }
    const labelsPath = LABELS_PATH.exec(url.pathname);
    if ((method === 'POST' || method === 'DELETE') && labelsPath !== null) {
      const issue = this.issueOf(labelsPath[1], labelsPath[2], labelsPath[3]);
      if (issue === undefined) {
        return json(404, { message: 'Not Found' });
      }
      if (this.grantOfBearer(request) === undefined) {
        return json(401, { message: 'Bad credentials' });
      }
      if (method === 'POST') {
        const body = (await request.json()) as { labels?: unknown };
        const names = Array.isArray(body.labels)
          ? body.labels.filter((x): x is string => typeof x === 'string')
          : [];
        for (const name of names) {
          if (!issue.labels.includes(name)) {
            issue.labels.push(name);
          }
        }
        return json(
          200,
          issue.labels.map((name) => ({ name })),
        );
      }
      const name = decodeURIComponent(labelsPath[4] ?? '');
      const at = issue.labels.indexOf(name);
      if (at < 0) {
        return json(404, { message: 'Label does not exist' });
      }
      issue.labels.splice(at, 1);
      return json(
        200,
        issue.labels.map((label) => ({ name: label })),
      );
    }
    const repoPath = REPO_PATH.exec(url.pathname);
    if (method === 'GET' && repoPath !== null) {
      const fullName = `${repoPath[1] ?? ''}/${repoPath[2] ?? ''}`;
      const seeded = [...this.issues.values()].find(
        (issue) =>
          issue.seed.repo.toLowerCase() === fullName.toLowerCase() && issue.seed.repoOwner !== undefined,
      );
      return seeded?.seed.repoOwner === undefined
        ? json(404, { message: 'Not Found' })
        : json(200, {
            full_name: seeded.seed.repo,
            private: false,
            default_branch: 'dev',
            owner: { login: seeded.seed.repoOwner.login, id: seeded.seed.repoOwner.id, type: 'User' },
          });
    }
    return null;
  }

  /** Milestone reads (no token, like a public repository) and owner writes; 404 for a repository never seeded. */
  private async milestonesEndpoint(
    request: Request,
    url: URL,
    repo: string,
    number: number | null,
  ): Promise<Response> {
    const list = this.milestones.get(repo.toLowerCase());
    if (list === undefined) {
      return json(404, { message: 'Not Found' });
    }
    const method = request.method;
    if (method === 'GET' && number === null) {
      const state = url.searchParams.get('state') ?? 'open';
      // GitHub's default order: by due date, ascending; milestones without one last.
      const items = list
        .filter((milestone) => state === 'all' || milestone.state === state)
        .sort((a, b) => (a.dueOn ?? '\uffff').localeCompare(b.dueOn ?? '\uffff'))
        .map((milestone) => this.milestoneJson(repo, milestone));
      return json(200, items);
    }
    if (method === 'GET') {
      const found = list.find((milestone) => milestone.number === number);
      return found === undefined
        ? json(404, { message: 'Not Found' })
        : json(200, this.milestoneJson(repo, found));
    }
    if ((method === 'POST' && number === null) || (method === 'PATCH' && number !== null)) {
      const grant = this.grantOfBearer(request);
      if (grant === undefined) {
        return json(401, { message: 'Bad credentials' });
      }
      if (this.takeFault('milestone-unavailable')) {
        return json(502, { message: 'unavailable' });
      }
      const raw = await request.text();
      this.milestoneWrites.push({ method, repo, number, body: raw, author: grant.user.login });
      let body: { title?: unknown; due_on?: unknown; state?: unknown };
      try {
        body = JSON.parse(raw) as typeof body;
      } catch {
        return json(400, { message: 'Problems parsing JSON' });
      }
      const dueOn = typeof body.due_on === 'string' ? body.due_on : undefined;
      if (method === 'POST') {
        if (typeof body.title !== 'string' || body.title === '') {
          return json(422, { message: 'Validation Failed' });
        }
        const title = body.title;
        if (list.some((milestone) => milestone.title === title)) {
          return json(422, {
            message: 'Validation Failed',
            errors: [{ resource: 'Milestone', code: 'already_exists', field: 'title' }],
          });
        }
        const created: FakeMilestone = {
          number: list.reduce((max, milestone) => Math.max(max, milestone.number), 0) + 1,
          title,
          state: 'open',
          dueOn: dueOn ?? null,
        };
        list.push(created);
        return json(201, this.milestoneJson(repo, created));
      }
      const found = list.find((milestone) => milestone.number === number);
      if (found === undefined) {
        return json(404, { message: 'Not Found' });
      }
      if (dueOn !== undefined) {
        found.dueOn = dueOn;
      }
      if (typeof body.title === 'string') {
        found.title = body.title;
      }
      if (body.state === 'open' || body.state === 'closed') {
        found.state = body.state;
      }
      return json(200, this.milestoneJson(repo, found));
    }
    return json(404, { message: 'Not Found' });
  }

  private milestoneJson(repo: string, milestone: FakeMilestone): Record<string, unknown> {
    return {
      number: milestone.number,
      title: milestone.title,
      state: milestone.state,
      due_on: milestone.dueOn,
      html_url: `https://github.com/${repo}/milestone/${milestone.number}`,
    };
  }

  private issueJson(issue: FakeIssue): Record<string, unknown> {
    const { repo, number, title, author } = issue.seed;
    return {
      number,
      title,
      state: issue.state,
      body: '',
      milestone: issue.milestone === null ? null : { title: issue.milestone },
      ...(issue.seed.isPullRequest === true
        ? { pull_request: { url: `https://api.github.com/repos/${repo}/pulls/${number}` } }
        : {}),
      labels: issue.labels.map((name) => ({ name })),
      user: { login: author, type: 'User' },
      author_association: 'OWNER',
      html_url: `https://github.com/${repo}/issues/${number}`,
      comments: issue.comments.length,
    };
  }

  /**
   * `GET /repos/{repo}/issues/comments` (#1327 S4): every seeded thread's comments, issues and pull requests alike,
   * oldest first (`sort=created&direction=asc`), `since` on `updated_at`, paged with a `Link: rel="next"`; 404 for a
   * repository with no seeded thread, so the api's mock answers instead.
   */
  private repoCommentsJson(repo: string, url: URL): Response {
    const threads = [...this.issues.values()].filter(
      (issue) => issue.seed.repo.toLowerCase() === repo.toLowerCase(),
    );
    if (threads.length === 0) {
      return json(404, { message: 'Not Found' });
    }
    const since = url.searchParams.get('since');
    const all = threads
      .flatMap((issue) => issue.comments.map((comment) => ({ issue, comment })))
      .filter(({ comment }) => since === null || comment.updatedAt >= since)
      .sort((a, b) => a.comment.createdAt.localeCompare(b.comment.createdAt) || a.comment.id - b.comment.id);
    const perPage = Math.min(Math.max(Number(url.searchParams.get('per_page') ?? 30) || 30, 1), 100);
    const page = Math.max(Number(url.searchParams.get('page') ?? 1) || 1, 1);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (page * perPage < all.length) {
      const next = new URL(url.href);
      next.searchParams.set('page', String(page + 1));
      next.searchParams.set('per_page', String(perPage));
      headers['Link'] = `<${next.href}>; rel="next"`;
    }
    const items = all
      .slice((page - 1) * perPage, page * perPage)
      .map(({ issue, comment }) => this.commentJson(issue, comment));
    return new Response(JSON.stringify(items), { status: 200, headers });
  }

  private commentJson(issue: FakeIssue, comment: FakeThreadComment): Record<string, unknown> {
    return {
      id: comment.id,
      body: comment.body,
      user: {
        login: comment.author,
        ...(comment.authorId === undefined ? {} : { id: comment.authorId }),
        type: comment.authorType,
      },
      author_association: comment.authorType === 'Bot' ? 'NONE' : 'OWNER',
      created_at: comment.createdAt,
      updated_at: comment.updatedAt,
      issue_url: `https://api.github.com/repos/${issue.seed.repo}/issues/${String(issue.seed.number)}`,
      html_url: `https://github.com/${issue.seed.repo}/issues/${issue.seed.number}#issuecomment-${comment.id}`,
    };
  }

  private userEndpoint(request: Request): Response {
    if (this.takeFault('user-unavailable')) {
      return json(503, { message: 'unavailable' });
    }
    const grant = this.grantOfBearer(request);
    return grant === undefined
      ? json(401, { message: 'Bad credentials' })
      : json(200, { ...grant.user, type: 'User' });
  }

  private async revokeEndpoint(
    request: Request,
    clientId: string,
    scope: 'grant' | 'token',
  ): Promise<Response> {
    const expected = `Basic ${btoa(`${this.options.clientId}:${this.options.clientSecret}`)}`;
    if (clientId !== this.options.clientId || request.headers.get('authorization') !== expected) {
      return json(401, { message: 'Bad credentials' });
    }
    if (this.takeFault(scope === 'grant' ? 'revoke-unavailable' : 'token-revoke-unavailable')) {
      return json(502, { message: 'unavailable' });
    }
    const body = (await request.json()) as { access_token?: unknown };
    const accessToken = typeof body.access_token === 'string' ? body.access_token : '';
    const token = this.accessTokens.get(accessToken);
    const grant = token === undefined ? undefined : this.grants.get(token.grant);
    if (token === undefined || grant === undefined || !grant.active) {
      return json(404, { message: 'Not Found' });
    }
    if (scope === 'grant') {
      grant.active = false;
    } else {
      this.accessTokens.delete(accessToken);
    }
    return new Response(null, { status: 204 });
  }

  /** The user's live grant, or a new one: GitHub keeps one authorization per user and app. */
  private grantFor(user: FakeUser): number {
    for (const [id, grant] of this.grants) {
      if (grant.active && grant.user.id === user.id) {
        // A renamed account keeps its grant; `/user` answers the current login.
        this.grants.set(id, { user, active: true });
        return id;
      }
    }
    const id = this.nextGrant++;
    this.grants.set(id, { user, active: true });
    return id;
  }

  private async commentEndpoint(request: Request, repo: string, issue: number): Promise<Response> {
    const grant = this.grantOfBearer(request);
    if (grant === undefined || this.takeFault('comment-token-rejected')) {
      return json(401, { message: 'Bad credentials' });
    }
    if (this.takeFault('comment-unavailable')) {
      return json(502, { message: 'unavailable' });
    }
    const body = (await request.json()) as { body?: unknown };
    if (typeof body.body !== 'string' || body.body === '') {
      return json(422, { message: 'Validation Failed' });
    }
    const comment: FakeComment = {
      id: 5_000_000 + this.comments.length + 1,
      repo,
      issue,
      body: body.body,
      author: grant.user.login,
    };
    this.comments.push(comment);
    const thread = this.issues.get(`${repo.toLowerCase()}#${issue}`);
    const at = githubTime(this.now());
    thread?.comments.push({
      id: comment.id,
      body: comment.body,
      author: comment.author,
      authorId: grant.user.id,
      authorType: 'User',
      createdAt: at,
      updatedAt: at,
    });
    return json(201, {
      id: comment.id,
      html_url: `https://github.com/${repo}/issues/${issue}#issuecomment-${comment.id}`,
      body: comment.body,
      user: { login: grant.user.login, id: grant.user.id },
      created_at: at,
    });
  }

  private grantOfBearer(request: Request): { user: FakeUser } | undefined {
    const bearer = /^(?:Bearer|token) (\S+)$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
    const token = this.accessTokens.get(bearer);
    const grant = token === undefined ? undefined : this.grants.get(token.grant);
    return token !== undefined && token.expiresAt > this.now() && grant?.active === true ? grant : undefined;
  }

  private mint(grant: number): { accessToken: string; refreshToken: string } {
    // Assembled at run time: real token shapes for the sentinel checks, no token-shaped literal in the repository.
    const tag = this.options.tokenTag ?? '';
    const accessToken = ['ghu', `${tag}${random(18)}`].join('_');
    const refreshToken = ['ghr', `${tag}${random(30)}`].join('_');
    const now = this.now();
    this.accessTokens.set(accessToken, { grant, expiresAt: now + this.accessLifetime() * 1000, used: false });
    this.refreshTokens.set(refreshToken, {
      grant,
      expiresAt: now + this.refreshLifetime() * 1000,
      used: false,
      pairedAccessToken: accessToken,
    });
    return { accessToken, refreshToken };
  }

  private pairBody(pair: { accessToken: string; refreshToken: string }): Record<string, unknown> {
    return {
      access_token: pair.accessToken,
      expires_in: this.accessLifetime(),
      refresh_token: pair.refreshToken,
      refresh_token_expires_in: this.refreshLifetime(),
      token_type: 'bearer',
      scope: '',
    };
  }

  private accessLifetime(): number {
    return this.options.accessLifetimeSeconds ?? 8 * 60 * 60;
  }

  private refreshLifetime(): number {
    return this.options.refreshLifetimeSeconds ?? 184 * 24 * 60 * 60;
  }
}
