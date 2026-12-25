import { isRepoFullName } from '@shared/contracts';
import {
  INTEGRATION_REFUSAL_MESSAGE,
  GitHubError,
  githubUnexpectedError,
  isGitHubRefusal,
  mapGitHubResponse,
  ownerNotConnectedError,
  permissionNotAcceptedError,
} from './errors';
import { githubPath, githubPathOf, type GitHubPath } from './github-path';
import type { GitHubGraphqlDocument, GitHubGraphqlVariables } from './graphql';
import type { InstallationListTokenSource, RequestTokenSource, TokenSource } from './token-source';
import { discardBody, githubRequest, onGitHubApi, readGitHubJson, type FetchLike } from './transport';

/** Narrows GitHub's JSON to what a read model uses; GitHub's raw types never leave the Worker. */
export type JsonGuard<T> = (value: unknown) => value is T;

export interface PaginateOptions {
  /** Upper bound on requests (subrequest budget); the default fits a project's open issues. */
  readonly maxPages?: number;
  /**
   * A `rel="next"` off api.github.com (or unparsable) is never followed. `end` (the default) treats it as the list's
   * end; `unexpected` makes it 502 `github-unexpected`, for a caller that reports whether there is more and must not
   * call a list whole when GitHub said otherwise (#481).
   */
  readonly unfollowableNext?: 'end' | 'unexpected';
}

/** A list read up to a page cap: the items, and whether the cap (not the list's end) stopped the read. */
export interface BoundedList<T> {
  readonly items: readonly T[];
  /** `false` when GitHub named another page that `maxPages` did not allow. */
  readonly complete: boolean;
}

/** The tail of a list: its last page, and whether that page is the whole list. */
export interface ListTail<T> {
  readonly items: readonly T[];
  readonly isWholeList: boolean;
}

/** One entry of `GET /installation/repositories`, as much of it as the console keeps. */
export interface InstallationRepository {
  readonly fullName: string;
  readonly private: boolean;
}

export interface InstallationRepositoriesOptions {
  /** Pages of 100; the caller sizes it to its subrequest budget. */
  readonly maxPages: number;
  /**
   * Called with every page as soon as it is read, so a caller that is stopped mid-list (a subrequest budget)
   * still holds the pages before it.
   */
  readonly onPage?: (page: readonly InstallationRepository[]) => void;
}

const DEFAULT_MAX_PAGES = 5;
/**
 * A GraphQL answer past this is not buffered: the read stops and fails as `github-unexpected`. A page of 100 pull
 * request reviews with their edit marks is a few tens of KB.
 */
export const GITHUB_GRAPHQL_MAX_BYTES = 1024 * 1024;
const INSTALLATION_REPOSITORIES_PATH = '/installation/repositories';
const INSTALLATION_PAGE_QUERY: ReadonlySet<string> = new Set(['per_page', 'page']);

/**
 * ADR 0003 decision 6 as amended by #194: the installation-wide `metadata` token reads more than names on every
 * installed repository, so the generic reads and writes refuse it before any request is sent. Reaching this is a
 * programming error (a 500), never a GitHub problem.
 */
function assertRequestSource(tokens: TokenSource): asserts tokens is RequestTokenSource {
  if (tokens.kind !== 'installation' && tokens.kind !== 'owner') {
    throw new Error(`GitHubClient refuses a ${tokens.kind} token source here`);
  }
}

function assertListSource(tokens: TokenSource): asserts tokens is InstallationListTokenSource {
  if (tokens.kind !== 'installation-list') {
    throw new Error(`listInstallationRepositories refuses a ${tokens.kind} token source`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInstallationRepositoryItem(
  value: unknown,
): value is { id: number; full_name: string; private: boolean } {
  return (
    isRecord(value) &&
    Number.isSafeInteger(value['id']) &&
    isRepoFullName(value['full_name']) &&
    typeof value['private'] === 'boolean'
  );
}

function isInstallationRepositoriesPage(value: unknown): value is { repositories: unknown[] } {
  return isRecord(value) && Array.isArray(value['repositories']);
}

/**
 * The next page of the installation's repository list, or `null` at the end. Following `Link` is allowed onto
 * api.github.com and `/installation/repositories` with only its paging query: a link to any other path — say a
 * `/repos/...` read — is `github-unexpected`, so the metadata token can never be steered at another endpoint.
 */
function nextInstallationPageOf(response: Response): GitHubPath | null {
  const next = relLinkOf(response.headers.get('link'), 'next');
  if (next === null) {
    return null;
  }
  const url = next.url;
  const isSameList =
    url !== null &&
    url.pathname === INSTALLATION_REPOSITORIES_PATH &&
    [...url.searchParams.keys()].every((key) => INSTALLATION_PAGE_QUERY.has(key));
  if (!isSameList) {
    throw githubUnexpectedError('GitHub named a next page off the installation list', response.status);
  }
  return githubPathOf(url);
}

export interface BytesOptions {
  /** The media type to ask for, e.g. `application/vnd.github.raw+json` for a blob's bytes. */
  readonly accept: string;
  /** Bodies past this are not buffered: the read stops and reports `too-large`. */
  readonly maxBytes: number;
}

export type BytesResult =
  { readonly kind: 'bytes'; readonly bytes: Uint8Array } | { readonly kind: 'too-large' };

/** Reads at most `maxBytes` of the body; one byte more cancels the stream and reports `too-large`. */
async function readBytesUpTo(response: Response, maxBytes: number): Promise<BytesResult> {
  const reader = response.body?.getReader();
  if (reader === undefined) {
    return { kind: 'bytes', bytes: new Uint8Array(0) };
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return { kind: 'too-large' };
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { kind: 'bytes', bytes };
}

/** GET with one retry after a 401 on a cached token; non-2xx → `GitHubError`. */
async function authorizedGet(
  fetcher: FetchLike,
  tokens: TokenSource,
  path: GitHubPath,
  accept?: string,
): Promise<Response> {
  return authorizedRead(tokens, (bearer) =>
    githubRequest(fetcher, { method: 'GET', path, bearer, ...(accept === undefined ? {} : { accept }) }),
  );
}

/**
 * A read (a GET, or a GraphQL query, which writes nothing) with one retry after a 401 on a cached token; non-2xx →
 * `GitHubError`.
 */
async function authorizedRead(
  tokens: TokenSource,
  request: (bearer: string) => Promise<Response>,
): Promise<Response> {
  let token = await tokens.getToken();
  let response = await request(token);
  if (response.status === 401) {
    // A cached token revoked or expired early (key rotation, reinstall): evict it and retry once.
    await discardBody(response);
    tokens.invalidate(token);
    token = await tokens.getToken();
    response = await request(token);
  }
  if (!response.ok) {
    throw await failureOf(response);
  }
  return response;
}

// GitHub's refusal body is a short JSON object; anything longer is not the one `isIntegrationRefusal` looks for.
const REFUSAL_BODY_MAX_BYTES = 4096;

function isIntegrationRefusal(bytes: Uint8Array): boolean {
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    // Not JSON: not GitHub's refusal, so the status alone decides.
    return false;
  }
  return isRecord(body) && body['message'] === INTEGRATION_REFUSAL_MESSAGE;
}

/**
 * A non-2xx answer as `mapGitHubResponse` maps it, except a 403 whose body says the app lacks the permission
 * (#792): that is 409 `github-permission-not-accepted`, not 503 `github-auth`. Only that 403's body is read, at
 * most `REFUSAL_BODY_MAX_BYTES` of it, and it never reaches the problem.
 */
async function failureOf(response: Response): Promise<GitHubError> {
  const mapped = mapGitHubResponse(response);
  if (!isGitHubRefusal(mapped, 403)) {
    await discardBody(response);
    return mapped;
  }
  let read: BytesResult;
  try {
    read = await readBytesUpTo(response, REFUSAL_BODY_MAX_BYTES);
  } catch {
    // A body cut off mid-stream says nothing more than the status: keep the status's mapping.
    return mapped;
  }
  return read.kind === 'bytes' && isIntegrationRefusal(read.bytes) ? permissionNotAcceptedError(403) : mapped;
}

async function parseBody<T>(response: Response, guard: JsonGuard<T>): Promise<T> {
  const body = await readGitHubJson(response);
  if (!guard(body)) {
    throw githubUnexpectedError('GitHub returned a body of an unexpected shape', response.status);
  }
  return body;
}

/**
 * The target of the `rel` link, or `null` when the header names none. `url` is `null` for a target off
 * api.github.com (or unparsable), which is never followed: the token would go with it.
 */
function relLinkOf(link: string | null, rel: 'next' | 'last'): { readonly url: URL | null } | null {
  if (link === null) {
    return null;
  }
  for (const part of link.split(',')) {
    const match = /^\s*<([^>]+)>\s*;\s*rel="([a-z]+)"\s*$/.exec(part);
    if (match?.[1] !== undefined && match[2] === rel) {
      return { url: onGitHubApi(match[1]) };
    }
  }
  return null;
}

/**
 * Typed reads from api.github.com (ADR 0001 decision 6, ADR 0003 decision 6). Constructed per request with
 * a `RequestTokenSource`, never a token string. There is no generic "call any path" route on top of it: every
 * caller builds its path with `githubPath` from a validated `RepoName` (#9 threat row 2). The installation-wide
 * list token never reaches these methods: only `listInstallationRepositories` takes it (ADR 0003 decision 6).
 */
export class GitHubClient {
  constructor(
    private readonly fetcher: FetchLike,
    private readonly tokens: RequestTokenSource,
  ) {}

  /**
   * `GET /installation/repositories?per_page=100`, `Link` followed up to `maxPages`, with the installation-wide
   * `metadata` token (#194) — the one request that token is ever used for. The path is fixed here; no caller can
   * hand it another one, and a per-repository or owner source is refused before any request is sent.
   */
  static async listInstallationRepositories(
    fetcher: FetchLike,
    tokens: InstallationListTokenSource,
    options: InstallationRepositoriesOptions,
  ): Promise<BoundedList<InstallationRepository>> {
    assertListSource(tokens);
    const items: InstallationRepository[] = [];
    let next: GitHubPath | null = githubPath`/installation/repositories?per_page=${100}`;
    for (let page = 0; next !== null && page < options.maxPages; page += 1) {
      const response = await authorizedGet(fetcher, tokens, next);
      const following = nextInstallationPageOf(response);
      const body = await parseBody(response, isInstallationRepositoriesPage);
      const read = body.repositories.map((item) => {
        if (!isInstallationRepositoryItem(item)) {
          throw githubUnexpectedError('GitHub returned a repository of an unexpected shape', response.status);
        }
        return { fullName: item.full_name, private: item.private };
      });
      items.push(...read);
      options.onPage?.(read);
      next = following;
    }
    return { items, complete: next === null };
  }

  /** GET one resource; non-2xx → `GitHubError`, a body the guard rejects → 502 `github-unexpected`. */
  async getJson<T>(path: GitHubPath, guard: JsonGuard<T>): Promise<T> {
    const response = await this.get(path);
    return parseBody(response, guard);
  }

  /**
   * GET one resource's raw bytes (#277: a design image through `GET /repos/{owner}/{repo}/git/blobs/{sha}` with
   * `accept: application/vnd.github.raw+json`). The body is read up to `maxBytes`; one byte more and the read is
   * cut short and reported as `too-large` without buffering the rest, whatever `Content-Length` said.
   */
  async getBytes(path: GitHubPath, options: BytesOptions): Promise<BytesResult> {
    assertRequestSource(this.tokens);
    const response = await authorizedGet(this.fetcher, this.tokens, path, options.accept);
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > options.maxBytes) {
      await discardBody(response);
      return { kind: 'too-large' };
    }
    return readBytesUpTo(response, options.maxBytes);
  }

  /** GET a list, following `Link: rel="next"` up to `maxPages`; each item must pass the guard. */
  async paginate<T>(path: GitHubPath, itemGuard: JsonGuard<T>, options: PaginateOptions = {}): Promise<T[]> {
    return [...(await this.paginateBounded(path, itemGuard, options)).items];
  }

  /** `paginate`, saying whether `maxPages` cut the list short (`complete: false`) instead of dropping that fact. */
  async paginateBounded<T>(
    path: GitHubPath,
    itemGuard: JsonGuard<T>,
    options: PaginateOptions = {},
  ): Promise<BoundedList<T>> {
    const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES;
    const items: T[] = [];
    let next: GitHubPath | null = path;
    for (let page = 0; next !== null && page < maxPages; page += 1) {
      const response = await this.get(next);
      const link = relLinkOf(response.headers.get('link'), 'next');
      if (link !== null && link.url === null && options.unfollowableNext === 'unexpected') {
        await discardBody(response);
        throw githubUnexpectedError('GitHub named a next page that cannot be followed', response.status);
      }
      items.push(...(await this.parseList(response, itemGuard)));
      const nextUrl = link?.url ?? null;
      next = nextUrl === null ? null : githubPathOf(nextUrl);
    }
    return { items, complete: next === null };
  }

  /**
   * GET the last page of a chronological list (oldest first, as GitHub sends issue events): the first page and,
   * when its `Link` names a `rel="last"` page, that page — at most two requests whatever the list's length. A last
   * link that cannot be followed is `github-unexpected`, never a silently older tail: a caller deciding on the
   * newest entries must not decide on stale ones. `isSameList` must accept the last link's URL as a page of the
   * list that was asked for (GitHub may spell it differently, e.g. `/repositories/{id}/…`); anything else is
   * `github-unexpected` too, so a link can never swap in another list's tail.
   */
  async lastPage<T>(
    path: GitHubPath,
    itemGuard: JsonGuard<T>,
    isSameList: (url: URL) => boolean,
  ): Promise<ListTail<T>> {
    const first = await this.get(path);
    const last = relLinkOf(first.headers.get('link'), 'last');
    if (last === null) {
      return { items: await this.parseList(first, itemGuard), isWholeList: true };
    }
    await discardBody(first);
    if (last.url === null) {
      throw githubUnexpectedError('GitHub named a last page that cannot be followed', first.status);
    }
    if (!isSameList(last.url)) {
      throw githubUnexpectedError('GitHub named a last page of another list', first.status);
    }
    const tail = await this.get(githubPathOf(last.url));
    return { items: await this.parseList(tail, itemGuard), isWholeList: false };
  }

  /**
   * POST one resource — an owner write (#10) — and narrow GitHub's answer with the guard. Never retried after a
   * timeout, a network failure or a 5xx: GitHub may have written it, and a retry could post twice. A 401 is the one
   * retry: GitHub refused the token before writing anything, so the source refreshes once (#59) and the request is
   * sent again; a second 401 on the owner's token is 403 `github-owner-not-connected`, never a fallback token.
   */
  async postJson<T>(path: GitHubPath, body: unknown, guard: JsonGuard<T>): Promise<T> {
    const response = await this.write('POST', path, body);
    return parseBody(response, guard);
  }

  /** PATCH one resource (#218: a milestone's due date), with `postJson`'s rules: one refresh on 401, never retried. */
  async patchJson<T>(path: GitHubPath, body: unknown, guard: JsonGuard<T>): Promise<T> {
    const response = await this.write('PATCH', path, body);
    return parseBody(response, guard);
  }

  /**
   * DELETE one resource (#114: a label off the run log), with `postJson`'s rules: one refresh on 401, never retried
   * after a timeout or a 5xx. A 404 is `github-not-found`; the caller decides whether "already gone" is fine.
   */
  async delete(path: GitHubPath): Promise<void> {
    await discardBody(await this.write('DELETE', path, undefined));
  }

  private async write(
    method: 'POST' | 'PATCH' | 'DELETE',
    path: GitHubPath,
    body: unknown,
  ): Promise<Response> {
    assertRequestSource(this.tokens);
    const request = (bearer: string) =>
      githubRequest(this.fetcher, { method, path, bearer, ...(body === undefined ? {} : { body }) });
    let token = await this.tokens.getToken();
    let response = await request(token);
    if (response.status === 401) {
      await discardBody(response);
      this.tokens.invalidate(token);
      token = await this.tokens.getToken();
      response = await request(token);
      if (response.status === 401 && this.tokens.kind === 'owner') {
        await discardBody(response);
        throw ownerNotConnectedError();
      }
    }
    if (!response.ok) {
      throw await failureOf(response);
    }
    return response;
  }

  /**
   * One GraphQL query (`POST /graphql`) with the request's token: a fixed document (`githubGraphql`) and its variables,
   * never a string built from values. It writes nothing, so a 401 refreshes the token once and asks again, as a GET
   * does. Non-2xx → `GitHubError`; an answer over `GITHUB_GRAPHQL_MAX_BYTES`, not JSON, carrying `errors` (GitHub
   * answers 200 with them), or whose `data` the guard rejects → 502 `github-unexpected`. GitHub's error texts are
   * never quoted.
   */
  async graphql<T>(
    document: GitHubGraphqlDocument,
    variables: GitHubGraphqlVariables,
    guard: JsonGuard<T>,
  ): Promise<T> {
    assertRequestSource(this.tokens);
    const path = githubPath`/graphql`;
    const body = { query: document, variables };
    const response = await authorizedRead(this.tokens, (bearer) =>
      githubRequest(this.fetcher, { method: 'POST', path, bearer, body }),
    );
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > GITHUB_GRAPHQL_MAX_BYTES) {
      await discardBody(response);
      throw githubUnexpectedError('GitHub returned a GraphQL answer over the size limit', response.status);
    }
    let read: BytesResult;
    try {
      read = await readBytesUpTo(response, GITHUB_GRAPHQL_MAX_BYTES);
    } catch {
      // A body cut off mid-stream (the deadline, a dropped connection): no answer, like a body that is not JSON.
      throw githubUnexpectedError('GitHub returned a GraphQL answer that could not be read', response.status);
    }
    if (read.kind === 'too-large') {
      throw githubUnexpectedError('GitHub returned a GraphQL answer over the size limit', response.status);
    }
    let answer: unknown;
    try {
      answer = JSON.parse(new TextDecoder().decode(read.bytes)) as unknown;
    } catch {
      // The parser's message may quote the body: the status and a fixed text say enough.
      throw githubUnexpectedError('GitHub returned a body that is not JSON', response.status);
    }
    if (!isRecord(answer)) {
      throw githubUnexpectedError('GitHub returned a GraphQL answer of an unexpected shape', response.status);
    }
    const errors = answer['errors'];
    if (errors !== undefined && errors !== null && !(Array.isArray(errors) && errors.length === 0)) {
      // A 200 with `errors` is a failed query, even when part of `data` came back.
      throw githubUnexpectedError('GitHub answered the GraphQL query with errors', response.status);
    }
    const data = answer['data'];
    if (!guard(data)) {
      throw githubUnexpectedError('GitHub returned GraphQL data of an unexpected shape', response.status);
    }
    return data;
  }

  private async get(path: GitHubPath): Promise<Response> {
    assertRequestSource(this.tokens);
    return authorizedGet(this.fetcher, this.tokens, path);
  }

  private async parseList<T>(response: Response, itemGuard: JsonGuard<T>): Promise<T[]> {
    const body = await parseBody(response, (value): value is unknown[] => Array.isArray(value));
    return body.map((item) => {
      if (!itemGuard(item)) {
        throw githubUnexpectedError('GitHub returned an item of an unexpected shape', response.status);
      }
      return item;
    });
  }
}
