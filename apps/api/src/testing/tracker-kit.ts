import { env } from 'cloudflare:test';
import {
  isProblemDetails,
  isWorkableStatus,
  problemSlugOf,
  type AskDto,
  type CreateItemInput,
  type ItemDto,
  type ItemStatus,
} from '@shared/contracts';
import { CommentsRepo, ItemsRepo, TrackerProjectsRepo } from '@worker/db';
import {
  SERVICE_TOKEN_ID,
  accessEnv,
  createSigningKey,
  fetchApi,
  signAccessToken,
  stubJwksServer,
  uniqueTeamDomain,
} from './access-kit';
import { ApiGitHub } from '../github';
import { json, localEnv, stubGitHub, type GitHubCall, type StubGitHub } from './github-kit';
import { localJobHeader, type TestJob } from './local-job-kit';

/**
 * Test-only kit for the tracker routes (#410). Tracker rows are append-only and reference their project, so every
 * case seeds its own project instead of clearing tables. Requests go through the whole app with the local bypass
 * — the owner, or a job through the local stand-in token (#444) — so the auth seam, CSRF and the route matrix all
 * run.
 */

let counter = 0;

export interface SeededProject {
  readonly slug: string;
  readonly keyPrefix: string;
}

/** A registered project still on GitHub Issues. */
export async function seedGitHubProject(): Promise<string> {
  counter += 1;
  const slug = `t${String(counter)}-${crypto.randomUUID().slice(0, 6)}`;
  await env.DB.prepare(
    'INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at) VALUES (?1, ?2, ?3, 0, ?4)',
  )
    .bind(slug, `acme/${slug}`, slug, '2026-11-01T00:00:00Z')
    .run();
  return slug;
}

/** A project on the console's tracker, its builtin labels seeded, items numbered from `nextItemNumber`. */
export async function seedTrackerProject(nextItemNumber = 1): Promise<SeededProject> {
  const slug = await seedGitHubProject();
  // Three base-26 letters: a spec file may seed more than 26² projects (the #452 matrices do).
  const letter = (n: number): string => String.fromCharCode(65 + (Math.floor(n) % 26));
  const keyPrefix = `T${letter(counter)}${letter(counter / 26)}${letter(counter / 676)}`;
  await new TrackerProjectsRepo(env.DB).switchTracker(slug, {
    tracker: 'console',
    keyPrefix,
    nextItemNumber,
    at: '2026-11-01T00:00:00.000Z',
  });
  // The provider's id, as setup records it; the pr-link check (#529) reads the repository by it.
  await env.DB.prepare('UPDATE projects SET repo_id = ?2 WHERE slug = ?1')
    .bind(slug, REPO_ID_BASE + counter)
    .run();
  return { slug, keyPrefix };
}

const REPO_ID_BASE = 900_000;

/** A scripted pull request: its head branch, and (#1567) its state and head repository when not open and own. */
export interface ScriptedPull {
  readonly headRef: string;
  readonly state?: 'open' | 'closed' | 'merged';
  /** `owner/name` of the head's repository; the project's own by default. */
  readonly headRepository?: string;
}

/** The head branch GitHub has for pull request `number` (or the whole pull), `null` when it has no such pull request. */
export type PullRequestHeads = (number: number) => string | ScriptedPull | null;

/** A response that answers a GitHub call before the scripted world does, or `null` to fall through to it. */
export type ScriptedRead = (call: GitHubCall) => Response | null | Promise<Response | null>;

const REPOSITORY_PATH = /^\/repos\/([^/]+)\/([^/]+)$/;
const PULL_PATH = /^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)$/;

/**
 * A scripted GitHub for the pr-link check (#529): every registered repository under its recorded id, and the pull
 * requests `heads` names. `read` answers first when it returns a response (an outage, a rate limit).
 */
export function pullRequestsGitHub(
  heads: PullRequestHeads,
  read?: ScriptedRead,
): { readonly github: ApiGitHub; readonly stub: StubGitHub } {
  const stub = stubGitHub(async (call) => {
    const scripted = (await read?.(call)) ?? null;
    if (scripted !== null) {
      return scripted;
    }
    const repository = REPOSITORY_PATH.exec(call.url.pathname);
    if (repository !== null) {
      const fullName = `${repository[1] ?? ''}/${repository[2] ?? ''}`;
      const row = await env.DB.prepare('SELECT repo_id FROM projects WHERE repo = ?1')
        .bind(fullName)
        .first<{ repo_id: number | null }>();
      return row === null || row.repo_id === null
        ? json(404, { message: 'Not Found' })
        : json(200, { id: row.repo_id, full_name: fullName, default_branch: 'dev', private: true });
    }
    const pull = PULL_PATH.exec(call.url.pathname);
    const number = Number(pull?.[3]);
    const answer = pull === null ? null : heads(number);
    if (pull === null || answer === null) {
      return json(404, { message: 'Not Found' });
    }
    const head: ScriptedPull = typeof answer === 'string' ? { headRef: answer } : answer;
    const state = head.state ?? 'open';
    return json(200, {
      id: 50_000 + number,
      number,
      title: `PR ${String(number)}`,
      state: state === 'open' ? 'open' : 'closed',
      draft: false,
      head: {
        ref: head.headRef,
        sha: 'a'.repeat(40),
        repo: { full_name: head.headRepository ?? `${pull[1] ?? ''}/${pull[2] ?? ''}` },
      },
      base: { ref: 'dev' },
      user: { login: 'team-console-team' },
      merged_at: state === 'merged' ? '2026-11-12T09:00:00Z' : null,
      updated_at: '2026-11-12T10:00:00Z',
      html_url: `https://github.com/${pull[1] ?? ''}/${pull[2] ?? ''}/pull/${String(number)}`,
    });
  });
  return { github: new ApiGitHub({ fetch: stub.fetch }), stub };
}

/** The pull request reads a stub served, the repository reads and the token mint left out. */
export function pullRequestReads(stub: StubGitHub): GitHubCall[] {
  return stub.reads().filter((call) => PULL_PATH.test(call.url.pathname));
}

let keyCounter = 0;

export function newKey(): string {
  keyCounter += 1;
  return `key-${String(keyCounter)}-${crypto.randomUUID()}`;
}

export interface TrackerRequest {
  readonly key?: string | null;
  readonly ifMatch?: string;
  readonly headers?: Record<string, string>;
  /** Send as this job (the `local-job.` stand-in) instead of the owner; its project defaults to the path's. */
  readonly job?: TestJob;
  /** The GitHub the app reads through (`pullRequestsGitHub` for a pr link). */
  readonly github?: ApiGitHub;
  /** Switches the account stop route on (#1559). */
  readonly accountStop?: boolean;
}

/** A request as the owner's console sends it: same-origin, JSON, a fresh `Idempotency-Key` on writes. */
export async function send(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
  options: TrackerRequest = {},
): Promise<Response> {
  const headers: Record<string, string> =
    method === 'GET' ? {} : { 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' };
  const key = options.key === undefined ? newKey() : options.key;
  if (method !== 'GET' && key !== null) {
    headers['Idempotency-Key'] = key;
  }
  if (options.ifMatch !== undefined) {
    headers['If-Match'] = options.ifMatch;
  }
  if (options.job !== undefined) {
    headers['Authorization'] = localJobHeader(options.job, path);
  }
  return fetchApi(path, localEnv(), {
    method,
    ...(options.github === undefined ? {} : { github: options.github }),
    ...(options.accountStop === undefined ? {} : { accountStop: options.accountStop }),
    headers: { ...headers, ...options.headers },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
}

export async function slugOf(response: Response): Promise<string | null> {
  const body: unknown = await response.clone().json();
  return isProblemDetails(body) ? problemSlugOf(body.type) : null;
}

/** The same request as the dev/stage CI service token: it passes Access, never the owner-only gate. */
export async function sendAsService(
  method: string,
  path: string,
  body?: unknown,
  options: Pick<TrackerRequest, 'accountStop'> = {},
): Promise<Response> {
  const jwks = stubJwksServer();
  const teamDomain = uniqueTeamDomain();
  const key = await createSigningKey();
  jwks.set(teamDomain, { keys: [key.publicJwk] });
  const token = await signAccessToken(key, teamDomain, {
    claims: { email: undefined, common_name: SERVICE_TOKEN_ID },
  });
  return fetchApi(path, accessEnv(teamDomain), {
    method,
    headers: {
      'Cf-Access-Jwt-Assertion': token,
      'Sec-Fetch-Site': 'same-origin',
      'Content-Type': 'application/json',
      'Idempotency-Key': newKey(),
    },
    ...(body === undefined || method === 'GET' ? {} : { body: JSON.stringify(body) }),
    ...(options.accountStop === undefined ? {} : { accountStop: options.accountStop }),
  });
}

/** The same request with no Access token at all: the auth seam answers before any route. */
export async function sendWithoutIdentity(method: string, path: string): Promise<Response> {
  return fetchApi(path, accessEnv(uniqueTeamDomain()), {
    method,
    headers: { 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' },
    ...(method === 'GET' ? {} : { body: '{}' }),
  });
}

export async function countRows(
  table:
    | 'items'
    | 'item_events'
    | 'item_labels'
    | 'comments'
    | 'sprints'
    | 'labels'
    | 'asks'
    | 'owner_decisions'
    | 'item_requests'
    | 'jobs'
    | 'team_config_revisions',
  slug: string,
): Promise<number> {
  const where: Record<typeof table, string> = {
    jobs: 'project_slug = ?1',
    team_config_revisions: 'project_slug = ?1',
    asks: 'project_slug = ?1',
    owner_decisions: 'project_slug = ?1',
    item_requests: 'project_slug = ?1',
    items: 'project_slug = ?1',
    sprints: 'project_slug = ?1',
    labels: 'project_slug = ?1',
    item_labels: 'project_slug = ?1',
    item_events: 'item_id IN (SELECT id FROM items WHERE project_slug = ?1)',
    comments: 'item_id IN (SELECT id FROM items WHERE project_slug = ?1)',
  };
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where[table]}`)
    .bind(slug)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/**
 * A pull request in D1's mirror (#463) as the hooks Worker writes it; head `a…a` on `feature/x` and `open` unless
 * told, its head repository unjudged (`head_fork` NULL) unless `headFork` says.
 */
export async function seedPullRequest(
  slug: string,
  number: number,
  options: {
    readonly headSha?: string;
    readonly state?: 'open' | 'closed' | 'merged';
    readonly headRef?: string;
    readonly headFork?: boolean;
  } = {},
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO pull_requests (project_slug, external_id, number, title, head_ref, head_sha, base_ref, state, url,
       updated_at, synced_at, head_fork)
     VALUES (?1, ?2, ?3, 'PR', ?8, ?4, 'dev', ?5, ?6, ?7, ?7, ?9)`,
  )
    .bind(
      slug,
      String(number),
      number,
      options.headSha ?? 'a'.repeat(40),
      options.state ?? 'open',
      `https://github.com/acme/${slug}/pull/${String(number)}`,
      '2026-11-09T00:00:00.000Z',
      options.headRef ?? 'feature/x',
      options.headFork === undefined ? null : options.headFork ? 1 : 0,
    )
    .run();
}

/**
 * Pull request `number` linked to the item `key` names, through `POST …/pr-links` as the orchestrator (#445), with
 * GitHub answering that pull request on `headRef`.
 */
export async function seedPrLink(
  project: SeededProject,
  key: string,
  number: number,
  headRef = `feature/${key.toLowerCase()}-work`,
): Promise<void> {
  const { github } = pullRequestsGitHub((pr) => (pr === number ? headRef : null));
  const response = await send(
    'POST',
    `/api/v1/projects/${project.slug}/items/${key}/pr-links`,
    { number, url: `https://github.com/acme/${project.slug}/pull/${String(number)}`, headRef },
    { job: jobActor('orchestrator'), github },
  );
  if (response.status !== 201 && response.status !== 200) {
    throw new Error(`seeding a pr link answered ${String(response.status)}`);
  }
}

/** A job of `role` for `send` (#434, #444): sent as the local stand-in token, so the real auth seam mints it. */
export function jobActor(role: string, jobId = 'job-test-1', items: readonly number[] = []): TestJob {
  return { role, jobId, items };
}

export const PM: TestJob = jobActor('pm');

/** An item created by the owner through the API; its key and the API path of the item. */
export async function seedItem(
  project: SeededProject,
  item: Partial<CreateItemInput> = {},
): Promise<{ key: string; path: string }> {
  const response = await send('POST', `/api/v1/projects/${project.slug}/items`, {
    title: 'Item',
    kind: 'question',
    ...item,
  });
  if (response.status !== 201) {
    throw new Error(`seeding an item answered ${String(response.status)}`);
  }
  const { key } = (await response.json()) as ItemDto;
  return { key, path: `/api/v1/projects/${project.slug}/items/${key}` };
}

/** How `seedWorkItems` seeds its items: `approved` and open, with no label and no pull request, by default. */
export interface WorkItemSeed {
  readonly status?: ItemStatus;
  /** Closed as not planned while keeping `status` (a closed `done` item needs no flag). */
  readonly closed?: boolean;
  /** Labels on each item; a builtin label such as `needs:owner` exists in every tracker project. */
  readonly labels?: readonly string[];
  /** Pull requests linked to each item, as `pr-linked` events. */
  readonly prs?: readonly number[];
}

/**
 * Items `numbers` of project `slug` written straight to D1 (#1567: a step's child needs its item), so a spec can mint
 * children without going through the owner's approval flow. Numbers are the caller's; they must not collide with
 * items the spec creates through the API.
 */
export async function seedWorkItems(
  slug: string,
  numbers: readonly number[],
  seed: WorkItemSeed = {},
): Promise<void> {
  const status = seed.status ?? 'approved';
  const at = '2026-11-01T00:00:00.000Z';
  const isDone = status === 'done';
  const closedReason = isDone ? 'done' : seed.closed === true ? 'not-planned' : null;
  // The schema sets an approval only as an item enters a workable status.
  const approvedAt = isWorkableStatus(status) ? at : null;
  const statements: D1PreparedStatement[] = [];
  for (const number of numbers) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO items (project_slug, number, kind, status, title, closed_at, closed_reason, approved_at,
           created_by_kind, created_by, created_at, updated_at)
         VALUES (?1, ?2, 'feature', ?3, 'Item', ?4, ?5, ?6, 'owner', 'owner', ?7, ?7)`,
      ).bind(slug, number, status, closedReason === null ? null : at, closedReason, approvedAt, at),
    );
    for (const label of seed.labels ?? []) {
      statements.push(
        env.DB.prepare(
          `INSERT INTO item_labels (item_id, project_slug, name)
           SELECT id, project_slug, ?3 FROM items WHERE project_slug = ?1 AND number = ?2`,
        ).bind(slug, number, label),
      );
    }
    for (const pr of seed.prs ?? []) {
      statements.push(
        env.DB.prepare(
          `INSERT INTO item_events (item_id, at, actor_kind, actor, job_id, kind, after)
           SELECT id, ?3, 'job', 'dev', 'job-test-1', 'pr-linked', ?4 FROM items WHERE project_slug = ?1 AND number = ?2`,
        ).bind(
          slug,
          number,
          at,
          JSON.stringify({
            number: pr,
            url: `https://github.com/acme/${slug}/pull/${String(pr)}`,
            headRef: 'f',
          }),
        ),
      );
    }
  }
  if (statements.length > 0) {
    await env.DB.batch(statements);
  }
}

/** An ask written by the PM job through the API (#434). */
export async function seedAsk(
  itemPath: string,
  ask: { category?: string; ask?: string; commands?: string[]; recommended?: string | null } = {},
): Promise<AskDto> {
  const response = await send(
    'POST',
    `${itemPath}/asks`,
    { category: 'scope', ask: 'Ship it now?', commands: ['approve', 'reject'], ...ask },
    { job: PM },
  );
  if (response.status !== 201) {
    throw new Error(`seeding an ask answered ${String(response.status)}`);
  }
  return (await response.json()) as AskDto;
}

/** A GitHub-era open ask as the import writer (Phase 1b) will store it: `source = 'import'`. */
export async function seedImportedAsk(slug: string, itemNumber: number): Promise<number> {
  const row = await env.DB.prepare(
    `INSERT INTO asks (project_slug, item_id, category, ask, commands, created_at, source)
     SELECT ?1, id, 'scope', 'Imported question?', '["approve","reject"]', '2026-11-01T00:00:00.000Z', 'import'
     FROM items WHERE project_slug = ?1 AND number = ?2 RETURNING id`,
  )
    .bind(slug, itemNumber)
    .first<{ id: number }>();
  if (row === null) {
    throw new Error('seeding an imported ask found no item');
  }
  return row.id;
}

/** A team decision (`comments.kind = 'decision'`, formerly `backlog decide`) on the item, by a job. */
export async function seedTeamDecision(slug: string, itemNumber: number): Promise<number> {
  const item = await new ItemsRepo(env.DB).findByNumber(slug, itemNumber);
  if (item === null) {
    throw new Error('seeding a team decision found no item');
  }
  return new CommentsRepo(env.DB).create(
    item.id,
    { kind: 'decision', body: 'We ship without the export' },
    { kind: 'job', name: 'architect', jobId: 'job-test-2' },
    '2026-11-01T00:00:00.000Z',
  );
}
