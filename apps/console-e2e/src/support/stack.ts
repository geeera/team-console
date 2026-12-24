import {
  expect,
  request as playwrightRequest,
  type APIRequestContext,
  type BrowserContext,
} from '@playwright/test';
import { isEnvironment, type Environment } from '@shared/contracts';
import type { StackResetOptions } from '../stack/local-stack';
import { fetchResendingIdleResets, resendingIdleResets } from './idle-reset';

/**
 * What a spec talks to. Locally (and in CI) every Playwright worker owns a `LocalStack`; with `BASE_URL` set the
 * suite runs against a deployed or Docker target instead, where only the specs that neither reset data nor need the
 * fake GitHub run (`requireLocalStack`).
 */
export interface Stack {
  readonly baseURL: string;
  /** The fake GitHub's origin; `null` when the target talks to the real GitHub. */
  readonly fakeURL: string | null;
  /** The fake push service's origin (#36, `apps/api/fake-push`); `null` when the target sends to real push services. */
  readonly fakePushURL: string | null;
  readonly isLocal: boolean;
  /** Fresh database and api isolate, with `options.sql` run on it before the api starts. Local stacks only. */
  reset(options?: StackResetOptions): Promise<void>;
  /** Every time a local server stopped serving on its own (a workerd crash, its process exiting); none for a target. */
  incidents(): readonly string[];
}

export interface FakeComment {
  readonly id: number;
  readonly repo: string;
  readonly issue: number;
  readonly body: string;
  readonly author: string;
}

interface FakeState {
  readonly comments: readonly FakeComment[];
}

function isFakeState(value: unknown): value is FakeState {
  return (
    typeof value === 'object' &&
    value !== null &&
    'comments' in value &&
    Array.isArray((value as { comments: unknown }).comments)
  );
}

function fakeOf(stack: Stack): string {
  if (stack.fakeURL === null) {
    throw new Error('This step needs the fake GitHub (a local stack)');
  }
  return stack.fakeURL;
}

/**
 * Drops the milestones a spec seeded on the fake GitHub (#382), so the repository's milestones come from the api's
 * mock again, dated relative to today: Sprint 01 is the current sprint, its demo a week away.
 */
export async function clearFakeMilestones(stack: Stack, repo: string): Promise<void> {
  const response = await fetchResendingIdleResets(
    `${fakeOf(stack)}/_fake/milestones?repo=${encodeURIComponent(repo)}`,
    { method: 'DELETE' },
  );
  if (!response.ok) {
    throw new Error(`fake GitHub milestones: ${response.status}`);
  }
}

/**
 * Drops the pull requests a spec seeded on the fake GitHub (#858), so the repository's pull requests come from the
 * api's mock again: what a later spec on the same worker expects.
 */
export async function clearFakePulls(stack: Stack, repo: string): Promise<void> {
  const response = await fetchResendingIdleResets(
    `${fakeOf(stack)}/_fake/pulls?repo=${encodeURIComponent(repo)}`,
    {
      method: 'DELETE',
    },
  );
  if (!response.ok) {
    throw new Error(`fake GitHub pulls: ${response.status}`);
  }
}

/** A JSON POST to one of the fake GitHub's `/_fake/*` seeding endpoints; throws unless it answers 2xx. */
export async function fakePost(stack: Stack, path: string, body: unknown): Promise<void> {
  const response = await fetchResendingIdleResets(`${fakeOf(stack)}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`fake GitHub ${path}: ${response.status} ${await response.text()}`);
  }
}

/** The team's run log issue (`project.yml` `run_log_issue`) the fake GitHub serves on the fixture repository. */
export const RUN_LOG_ISSUE = 22;

export interface FakeRunLogOptions {
  /** Who opened the thread: the owner (default) or the team's bot, which changes how a pause counts (#141). */
  readonly author?: string;
  /** Labels besides `team:run-log`, e.g. `team:paused`. */
  readonly labels?: readonly string[];
}

/**
 * Opens (or resets) the run log thread on `geeera/team-console` in the fake GitHub, so the Commands panel and the
 * board read it and an owner's pause lands on it as on GitHub. Owner-opened and running unless told otherwise.
 */
export async function seedFakeRunLog(stack: Stack, options: FakeRunLogOptions = {}): Promise<void> {
  await fakePost(stack, '/_fake/issue', {
    repo: 'geeera/team-console',
    number: RUN_LOG_ISSUE,
    title: 'Team run log',
    author: options.author ?? 'geeera',
    labels: ['team:run-log', ...(options.labels ?? [])],
    repoOwner: { login: 'geeera', id: 100001 },
  });
}

/** Comments the fake GitHub has received, optionally on one issue. */
export async function fakeComments(stack: Stack, issue?: number): Promise<FakeComment[]> {
  const response = await fetch(`${fakeOf(stack)}/_fake/state`);
  if (!response.ok) {
    throw new Error(`fake GitHub state: ${response.status}`);
  }
  const state: unknown = await response.json();
  if (!isFakeState(state)) {
    throw new Error('fake GitHub state has no comments list');
  }
  return state.comments.filter((comment) => issue === undefined || comment.issue === issue);
}

/**
 * The browser leaves for https://github.com exactly as in production (CSP and all); only the answer comes from the
 * fake GitHub, whose authorize page approves at once and redirects back to the api's callback.
 */
export async function routeGitHubToFake(context: BrowserContext, stack: Stack): Promise<void> {
  const fake = fakeOf(stack);
  await context.route(/^https:\/\/github\.com\//, async (route) => {
    const url = new URL(route.request().url());
    const target = `${fake}/github.com${url.pathname}${url.search}`;
    // A page that moves on at once rather than a 302: WebKit refuses redirects from route.fulfill().
    await route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: `<!doctype html><title>github.com</title><meta http-equiv="refresh" content="0;url=${target.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}">`,
    });
  });
}

/**
 * An API client that passes the Worker's CSRF check the way the browser does, with `headers` on every request (a
 * session cookie, `support/session-owners.ts`). On the local stack it resends a request
 * workerd's 5 s idle close failed before the Worker read it (#957, `support/idle-reset.ts`); a target never closes so soon.
 */
export async function apiClient(
  stack: Stack,
  headers: Readonly<Record<string, string>> = {},
): Promise<APIRequestContext> {
  const api = await playwrightRequest.newContext({
    baseURL: stack.baseURL,
    extraHTTPHeaders: { ...headers, 'Sec-Fetch-Site': 'same-origin' },
  });
  return stack.isLocal ? resendingIdleResets(api) : api;
}

/** The project's team configuration moves to an API key (ADR 0009 d.3: only such a project may go to Actions). */
export async function useApiKey(api: APIRequestContext, slug: string): Promise<void> {
  const response = await api.put(`/api/v1/projects/${slug}/team-config`, {
    data: { config: { schema: 'team-config/v1', access: { source: 'api_key' } } },
    headers: { 'If-Match': '"0"' },
  });
  expect(response.status(), await response.text()).toBe(200);
}

/** Which environment the target says it is (`local` for the local stack and the Docker image, `stage` for stage). */
export async function environmentOf(request: APIRequestContext): Promise<Environment> {
  const response = await request.get('/api/v1/healthz');
  expect(response.status()).toBe(200);
  const body = (await response.json()) as { environment?: unknown };
  if (!isEnvironment(body.environment)) {
    throw new Error(`healthz names no environment: ${JSON.stringify(body)}`);
  }
  return body.environment;
}

/** The owner's OAuth round trip over HTTP as whoever the fake GitHub signs in; the callback's Settings landing. */
export async function ownerCallbackLanding(api: APIRequestContext, stack: Stack): Promise<string> {
  const fake = fakeOf(stack);
  const start = await api.post('/api/v1/github/connect', { data: {} });
  if (start.status() !== 200) {
    throw new Error(`connect: ${start.status()} ${await start.text()}`);
  }
  // A `__Host-…; Secure` cookie is not kept on plain http, so it travels to the callback by hand.
  const attemptCookie = (start.headers()['set-cookie'] ?? '').split(';')[0] ?? '';
  const body: unknown = await start.json();
  const authorizeUrl =
    typeof body === 'object' && body !== null && 'authorizeUrl' in body ? String(body.authorizeUrl) : '';
  const authorize = await api.get(authorizeUrl.replace('https://github.com', `${fake}/github.com`), {
    maxRedirects: 0,
  });
  const callback = authorize.headers()['location'];
  if (callback === undefined) {
    throw new Error(`fake authorize gave no redirect: ${authorize.status()}`);
  }
  const done = await api.get(callback, { maxRedirects: 0, headers: { Cookie: attemptCookie } });
  if (done.status() !== 302) {
    throw new Error(`connect callback answered ${done.status()}`);
  }
  return done.headers()['location'] ?? '';
}

/** The owner's OAuth round trip over HTTP, for specs whose subject is not the connect flow itself. */
export async function connectOwner(api: APIRequestContext, stack: Stack): Promise<void> {
  const landing = await ownerCallbackLanding(api, stack);
  if (!landing.includes('github=connected')) {
    throw new Error(`connect callback landed on ${landing}`);
  }
}

export async function addProject(api: APIRequestContext, repo: string): Promise<void> {
  const response = await api.post('/api/v1/projects', { data: { repo } });
  if (response.status() !== 201) {
    throw new Error(`add ${repo}: ${response.status()} ${await response.text()}`);
  }
}

export async function archiveProject(api: APIRequestContext, slug: string): Promise<void> {
  const response = await api.post(`/api/v1/projects/${slug}/archive`, { data: {} });
  if (!response.ok()) {
    throw new Error(`archive ${slug}: ${response.status()} ${await response.text()}`);
  }
}

/** A fresh database with the owner connected and the given repositories registered. */
export async function seed(
  stack: Stack,
  repos: readonly string[],
  options?: StackResetOptions,
): Promise<void> {
  await stack.reset(options);
  const api = await apiClient(stack);
  try {
    await connectOwner(api, stack);
    for (const repo of repos) {
      await addProject(api, repo);
    }
  } finally {
    await api.dispose();
  }
}

/**
 * The api Worker's Cron handler, run once as if it fired at `at` (Miniflare's `/cdn-cgi/local/scheduled`, the local
 * stack's api only): the sweeps that wait for time to pass, such as the notice digest of a closed hour (#793).
 */
export async function runCron(stack: Stack, at: Date): Promise<void> {
  if (!stack.isLocal) {
    throw new Error('Only the local stack runs the Cron on demand');
  }
  const response = await fetchResendingIdleResets(
    `${stack.baseURL}/cdn-cgi/local/scheduled?time=${String(at.getTime())}`,
  );
  if (!response.ok) {
    throw new Error(`scheduled run: ${response.status} ${await response.text()}`);
  }
}
