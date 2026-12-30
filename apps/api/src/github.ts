import { localFakeOriginOf, type Logger, type MappedError } from '@worker/core';
import { OwnerConnectionsRepo } from '@worker/db';
import {
  GitHubAppAuth,
  GitHubError,
  GitHubOAuth,
  MemoryReadCache,
  createMockGitHub,
  isGitHubLogin,
  isGitHubMockEnabled,
  type FetchLike,
  type MockGitHub,
  type ReadCache,
} from '@worker/github';
import type { ApiEnv } from './env';
import { OwnerConnection } from './owner/owner-connection';
import { loadOwnerKeys, ownerFlowMisconfigured } from './owner/owner-keys';

/** What a request needs to read GitHub: the app's token minting and the transport it goes through. */
export interface GitHubConnection {
  readonly auth: GitHubAppAuth;
  readonly fetch: FetchLike;
}

export interface ApiGitHubOptions {
  /** Test seam; the Worker uses the global `fetch`. */
  readonly fetch?: FetchLike;
  readonly readCache?: ReadCache;
  /** Milliseconds since the epoch; a seam for expiry and lease tests. */
  readonly now?: () => number;
  /** A seam for the refresh-lease waits. */
  readonly sleep?: (ms: number) => Promise<void>;
}

type SetupWrite = 'enabled' | 'disabled';

/** #759 kill switch: the `workflow-pr` mint runs only when `ALLOW_ACTIONS_SETUP_WRITE` is exactly `true`. */
export function setupWriteOf(env: Pick<ApiEnv, 'ALLOW_ACTIONS_SETUP_WRITE'>): SetupWrite {
  return env.ALLOW_ACTIONS_SETUP_WRITE === 'true' ? 'enabled' : 'disabled';
}

/**
 * #1371 switch: the `job-push` mint runs only when `ALLOW_JOB_PUSH_TOKENS` is exactly `true`; unset or anything else is
 * off. The route judges it too (`isJobPushAllowed`), with the operator's stop.
 */
export function jobPushOf(env: Pick<ApiEnv, 'ALLOW_JOB_PUSH_TOKENS'>): SetupWrite {
  return env.ALLOW_JOB_PUSH_TOKENS === 'true' ? 'enabled' : 'disabled';
}

/**
 * #1695 switch: the `job-read` mint runs only when `ALLOW_JOB_READ_TOKENS` is exactly `true`; unset or anything else is
 * off. The route judges it too (`isJobReadAllowed`), with the operator's stop.
 */
export function jobReadOf(env: Pick<ApiEnv, 'ALLOW_JOB_READ_TOKENS'>): SetupWrite {
  return env.ALLOW_JOB_READ_TOKENS === 'true' ? 'enabled' : 'disabled';
}

/** Every switch the app's auth object is made with; one that changes makes a new object. */
interface MintSwitches {
  readonly setupWrite: SetupWrite;
  readonly jobPush: SetupWrite;
  readonly jobRead: SetupWrite;
}

const switchesOf = (env: ApiEnv): MintSwitches => ({
  setupWrite: setupWriteOf(env),
  jobPush: jobPushOf(env),
  jobRead: jobReadOf(env),
});

const sameSwitches = (a: MintSwitches, b: MintSwitches): boolean =>
  a.setupWrite === b.setupWrite && a.jobPush === b.jobPush && a.jobRead === b.jobRead;

// The two hosts `GITHUB_FAKE_ORIGIN` stands in for; nothing else is ever rewritten.
const FAKEABLE_ORIGINS: ReadonlySet<string> = new Set(['https://github.com', 'https://api.github.com']);

/**
 * Local runs only (`ENVIRONMENT=local`, like `GITHUB_MOCK`): `GITHUB_FAKE_ORIGIN` sends github.com and
 * api.github.com requests to a fake GitHub on this machine, as `<fake>/<host><path>`, so the owner flow can be run
 * end to end without GitHub. Only a loopback origin is accepted; anywhere else the variable is ignored.
 */
export function fakeGitHubFetch(env: ApiEnv, base: FetchLike): FetchLike {
  const fake = localFakeOriginOf(env, env.GITHUB_FAKE_ORIGIN);
  if (fake.kind === 'off') {
    return base;
  }
  if (fake.kind === 'invalid') {
    throw ownerFlowMisconfigured('GITHUB_FAKE_ORIGIN must be a loopback http(s) origin');
  }
  return async (input, init) => {
    const url = new URL(input);
    if (!FAKEABLE_ORIGINS.has(url.origin)) {
      throw new TypeError('the fake GitHub serves github.com and api.github.com only');
    }
    return base(`${fake.origin}/${url.host}${url.pathname}${url.search}`, init);
  };
}

const ISSUE_THREAD_PATH = /^\/repos\/[^/]+\/[^/]+\/issues\/(?:[0-9]+(?:\/comments)?|comments)$/;
const MILESTONES_PATH = /^\/repos\/[^/]+\/[^/]+\/milestones$/;
// #277: a seeded pull request list, so an e2e can move a design's head commit after the console loaded its list.
const PULLS_PATH = /^\/repos\/[^/]+\/[^/]+\/pulls$/;
// #1556 slice 2: one seeded pull request, its body included, so an e2e reads the author's text through the Worker.
const PULL_PATH = /^\/repos\/[^/]+\/[^/]+\/pulls\/[0-9]+$/;
// #1173: a commit an e2e job pushed — the fake serves only the files it changed, laid over the mock's snapshot.
const TREE_PATH = /^\/repos\/[^/]+\/[^/]+\/git\/trees\/[0-9a-f]{40}$/;
const BLOB_PATH = /^\/repos\/[^/]+\/[^/]+\/git\/blobs\/[0-9a-f]{40}$/;

interface TreeEntryJson {
  readonly path: string;
}

function isTreeJson(value: unknown): value is { readonly tree: readonly TreeEntryJson[] } {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as { tree?: unknown }).tree) &&
    (value as { tree: unknown[] }).tree.every(
      (entry) =>
        typeof entry === 'object' && entry !== null && typeof (entry as TreeEntryJson).path === 'string',
    )
  );
}

/** The mock's tree with the fake commit's changed files in place of (or beside) the mock's entries. */
async function overlaidTree(mocked: Response, faked: Response): Promise<Response> {
  const base: unknown = await mocked.json();
  const overlay: unknown = await faked.json();
  if (!isTreeJson(base) || !isTreeJson(overlay)) {
    throw new TypeError('the mock or the fake GitHub answered a tree without a tree');
  }
  const changed = new Set(overlay.tree.map((entry) => entry.path));
  return new Response(
    JSON.stringify({
      ...base,
      tree: [...base.tree.filter((entry) => !changed.has(entry.path)), ...overlay.tree],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

/**
 * Local runs only, with both `GITHUB_MOCK` and `GITHUB_FAKE_ORIGIN` (#114): owner writes (labels, comments, and
 * milestones, #218) land on the fake GitHub, so the reads of an issue thread or a milestone list the fake serves
 * come from there too — after the mock has checked the installation token, as GitHub would. Anything the fake does
 * not serve keeps the mock's answer.
 */
export function localIssueThreads(env: ApiEnv, mockFetch: FetchLike, base: FetchLike): FetchLike {
  const configured = env.ENVIRONMENT === 'local' ? env.GITHUB_FAKE_ORIGIN?.trim() : undefined;
  if (configured === undefined || configured === '') {
    return mockFetch;
  }
  const fake = fakeGitHubFetch(env, base);
  return async (input, init) => {
    const mocked = await mockFetch(input, init);
    const path = new URL(input).pathname;
    const isGet = (init.method ?? 'GET') === 'GET';
    if (isGet && (TREE_PATH.test(path) || BLOB_PATH.test(path))) {
      return commitRead(path, input, init, mocked, mockFetch, fake);
    }
    if (isGet && PULL_PATH.test(path)) {
      return pullRead(input, init, mocked, mockFetch, fake);
    }
    const isServedByFake =
      ISSUE_THREAD_PATH.test(path) || MILESTONES_PATH.test(path) || PULLS_PATH.test(path);
    if ((init.method ?? 'GET') !== 'GET' || !isServedByFake || !mocked.ok) {
      return mocked;
    }
    const faked = await fake(input, { method: 'GET', headers: { Accept: 'application/json' } });
    if (faked.status === 404) {
      await faked.body?.cancel();
      return mocked;
    }
    await mocked.body?.cancel();
    return faked;
  };
}

/**
 * Whether the mock lets this token read the request's repository. Its 404 for a blob it lacks looks the same as its
 * 404 for another repository's token, so the repository itself is asked.
 */
async function tokenReadsRepository(
  input: string,
  init: RequestInit,
  mockFetch: FetchLike,
): Promise<boolean> {
  const url = new URL(input);
  const repository = `${url.origin}${url.pathname.split('/').slice(0, 4).join('/')}`;
  const answer = await mockFetch(repository, { ...init, method: 'GET' });
  await answer.body?.cancel();
  return answer.ok;
}

/**
 * One pull request on a local run with the fake (#1556 slice 2): the fake's seeded one wins, once the mock let the
 * token read the repository (its 404 for a pull request it lacks looks like its 404 for another repository's token);
 * a pull request the fake was not given keeps the mock's answer.
 */
async function pullRead(
  input: string,
  init: RequestInit,
  mocked: Response,
  mockFetch: FetchLike,
  fake: FetchLike,
): Promise<Response> {
  if (!mocked.ok && (mocked.status !== 404 || !(await tokenReadsRepository(input, init, mockFetch)))) {
    return mocked;
  }
  const faked = await fake(input, { method: 'GET', headers: { Accept: 'application/json' } });
  if (faked.status === 404) {
    await faked.body?.cancel();
    return mocked;
  }
  await mocked.body?.cancel();
  return faked;
}

/**
 * A tree or blob read on a local run with the fake (#1173): a commit the fake was given lays its files over the mock's
 * tree, and its blobs come from the fake; everything else keeps the mock's answer, a refused token and another
 * repository's token (#1273) included.
 */
async function commitRead(
  path: string,
  input: string,
  init: RequestInit,
  mocked: Response,
  mockFetch: FetchLike,
  fake: FetchLike,
): Promise<Response> {
  const isTree = TREE_PATH.test(path);
  if (isTree ? !mocked.ok : mocked.status !== 404) {
    return mocked;
  }
  if (!isTree && !(await tokenReadsRepository(input, init, mockFetch))) {
    return mocked;
  }
  const accept = new Headers(init.headers).get('Accept') ?? 'application/json';
  const faked = await fake(input, { method: 'GET', headers: { Accept: accept } });
  if (faked.status === 404) {
    await faked.body?.cancel();
    return mocked;
  }
  if (!isTree) {
    await mocked.body?.cancel();
    return faked;
  }
  return overlaidTree(mocked, faked);
}

/**
 * The api Worker's GitHub state for one isolate (created once in `createApiApp`): the app's installation-token
 * cache and the read cache. Mock mode (`GITHUB_MOCK=true`) is honoured only with `ENVIRONMENT=local`; on any
 * other environment the flag is ignored and the real app is used (#9 threat row 7).
 */
export class ApiGitHub {
  readonly readCache: ReadCache;
  private readonly fetcher: FetchLike;
  /** The clock of the owner flow (cookie age, expiries, `connected_at`): one source, so they agree. */
  readonly now: () => number;
  private readonly sleep: ((ms: number) => Promise<void>) | undefined;
  private real:
    | {
        readonly appId: string;
        readonly pem: string;
        readonly switches: MintSwitches;
        readonly auth: GitHubAppAuth;
      }
    | undefined;
  private mock: Promise<MockGitHub> | undefined;
  private mockAuth: { readonly switches: MintSwitches; readonly auth: GitHubAppAuth } | undefined;

  constructor(options: ApiGitHubOptions = {}) {
    // Wrapped: a Workers `fetch` stored on an object and called as its method throws "Illegal invocation".
    this.fetcher = options.fetch ?? (async (input, init) => fetch(input, init));
    this.readCache = options.readCache ?? new MemoryReadCache();
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep;
  }

  /** Waits `ms` (the sleep seam when a test set one). */
  async pause(ms: number): Promise<void> {
    if (this.sleep !== undefined) {
      await this.sleep(ms);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  /** The app's OAuth side (owner connection, #59); 503 `github-auth` when the client id or secret is missing. */
  oauth(env: ApiEnv): GitHubOAuth {
    const credentials = {
      clientId: env.GITHUB_APP_CLIENT_ID?.trim() ?? '',
      clientSecret: env.GITHUB_APP_CLIENT_SECRET?.trim() ?? '',
    };
    if (!GitHubOAuth.isConfigured(credentials)) {
      throw ownerFlowMisconfigured(
        'GITHUB_APP_CLIENT_ID and GITHUB_APP_CLIENT_SECRET must be set on this Worker',
      );
    }
    return new GitHubOAuth(credentials, { fetch: fakeGitHubFetch(env, this.fetcher), now: this.now });
  }

  /** The one login the owner connection accepts; 503 `github-auth` when it is not set. */
  ownerLogin(env: ApiEnv): string {
    const login = env.OWNER_GITHUB_LOGIN?.trim() ?? '';
    if (!isGitHubLogin(login)) {
      throw ownerFlowMisconfigured(
        "OWNER_GITHUB_LOGIN must be set to the owner's GitHub login on this Worker",
      );
    }
    return login;
  }

  /** The environment's owner connection, the `OwnerTokenSource` of owner writes (#10). One per request. */
  async ownerConnection(env: ApiEnv, logger: Logger): Promise<OwnerConnection> {
    const oauth = this.oauth(env);
    return new OwnerConnection({
      environment: env.ENVIRONMENT,
      repo: new OwnerConnectionsRepo(env.DB),
      keys: await loadOwnerKeys(env.TOKEN_ENCRYPTION_KEY, env.ENVIRONMENT),
      oauth,
      logger,
      now: this.now,
      ...(this.sleep === undefined ? {} : { sleep: this.sleep }),
    });
  }

  /**
   * The transport of owner writes (#10): api.github.com, or on a local run with `GITHUB_FAKE_ORIGIN` the fake GitHub
   * that also holds the owner's tokens. Never the mock of `GITHUB_MOCK`, which knows installation tokens only.
   */
  ownerFetch(env: ApiEnv): FetchLike {
    return fakeGitHubFetch(env, this.fetcher);
  }

  async connect(env: ApiEnv): Promise<GitHubConnection> {
    const switches = switchesOf(env);
    if (isGitHubMockEnabled(env)) {
      const mock = await this.mockConnection(switches);
      return { auth: mock.auth, fetch: localIssueThreads(env, mock.fetch, this.fetcher) };
    }
    // Missing or malformed values fail inside GitHubAppAuth as 503 github-auth, before any request is sent.
    const appId = env.GITHUB_APP_ID ?? '';
    const pem = env.GITHUB_APP_PRIVATE_KEY ?? '';
    let real = this.real;
    if (
      real === undefined ||
      real.appId !== appId ||
      real.pem !== pem ||
      !sameSwitches(real.switches, switches)
    ) {
      real = {
        appId,
        pem,
        switches,
        auth: new GitHubAppAuth({ appId, privateKeyPem: pem }, { fetch: this.fetcher, ...switches }),
      };
      this.real = real;
    }
    return { auth: real.auth, fetch: this.fetcher };
  }

  private async mockConnection(switches: MintSwitches): Promise<GitHubConnection> {
    this.mock ??= createMockGitHub();
    let mock: MockGitHub;
    try {
      mock = await this.mock;
    } catch (error: unknown) {
      this.mock = undefined;
      throw error;
    }
    let mockAuth = this.mockAuth;
    if (mockAuth === undefined || !sameSwitches(mockAuth.switches, switches)) {
      mockAuth = {
        switches,
        auth: new GitHubAppAuth(mock.credentials, { fetch: mock.fetch, ...switches }),
      };
      this.mockAuth = mockAuth;
    }
    return { auth: mockAuth.auth, fetch: mock.fetch };
  }
}

/** `createWorkerApp`'s `mapError`: a GitHub failure becomes its Problem Details; GitHub's status goes to the log. */
export function mapGitHubError(error: unknown): MappedError | undefined {
  if (!(error instanceof GitHubError)) {
    return undefined;
  }
  return { problem: error.problem, logFields: { githubStatus: error.githubStatus } };
}
