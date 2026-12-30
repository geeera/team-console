import { env } from 'cloudflare:test';
import {
  JOB_READ_SETTLE_GRACE_SECONDS,
  JOB_READ_TOKENS_PER_HOUR,
  JOB_READ_UNKNOWN_TOKENS_MAX,
  OWNER_ACCOUNT_ID,
  isJobReadSettlementDto,
  isJobReadTokenDto,
  problemSlugOf,
  type JobReadTokenDto,
} from '@shared/contracts';
import { newUlid } from '@worker/core';
import type { FetchLike } from '@worker/github';
import { ApiGitHub } from '../github';
import { fetchApi } from '../testing/access-kit';
import { resumeAccounts } from '../testing/account-stop-kit';
import { INSTALLATION_ID, TOKEN_SENTINEL, json, localEnv, stubGitHub } from '../testing/github-kit';
import { enqueueJob, enrolRunner, runnerJwt, sendAsRunner, type TestRunner } from '../testing/runner-kit';
import { seedTrackerProject } from '../testing/tracker-kit';

// #1695: `POST /api/v1/runner/jobs/:id/read-token` and its settle, through the whole app on local D1 with a scripted
// GitHub.

const ON = { ALLOW_JOB_READ_TOKENS: 'true' } as const;

beforeAll(async () => {
  await env.DB.prepare(
    `INSERT INTO installations (account_id, provider, installation_id, account_login, linked_at)
     SELECT ?1, 'github', ?2, 'acme', '2026-11-01T00:00:00.000Z'
     WHERE NOT EXISTS (SELECT 1 FROM installations WHERE provider = 'github' AND installation_id = ?2 AND unlinked_at IS NULL)`,
  )
    .bind(OWNER_ACCOUNT_ID, String(INSTALLATION_ID))
    .run();
});

beforeEach(async () => {
  await resumeAccounts();
  await env.DB.batch([
    env.DB.prepare(`UPDATE installations SET suspended_at = NULL`),
    env.DB.prepare(`DELETE FROM operator_stops`),
    env.DB.prepare(
      `UPDATE jobs SET state = 'cancelled', finished_at = ?1, token_hash = NULL, lease_until = NULL
       WHERE state IN ('queued', 'claimed', 'running')`,
    ).bind(new Date().toISOString()),
  ]);
});

interface ScriptedGitHub {
  readonly github: ApiGitHub;
  readonly mints: unknown[];
  readonly revoked: string[];
  readonly calls: () => number;
}

/** `beforeMint` changes D1 while GitHub "mints". */
function scriptedGitHub(
  options: { readonly mint?: () => Response; readonly beforeMint?: () => Promise<unknown> } = {},
): ScriptedGitHub {
  const revoked: string[] = [];
  const mints: unknown[] = [];
  const stub = stubGitHub((call) => {
    if (call.method === 'DELETE' && call.url.pathname === '/installation/token') {
      revoked.push(call.headers.get('authorization') ?? '');
      return new Response(null, { status: 204 });
    }
    return json(404, { message: 'Not Found' });
  });
  let calls = 0;
  const fetch: FetchLike = async (input, init) => {
    calls += 1;
    if ((init.method ?? 'GET') === 'POST' && new URL(input).pathname.endsWith('/access_tokens')) {
      mints.push(JSON.parse(typeof init.body === 'string' ? init.body : '{}'));
      await options.beforeMint?.();
      if (options.mint !== undefined) {
        return options.mint();
      }
    }
    return stub.fetch(input, init);
  };
  return { github: new ApiGitHub({ fetch }), mints, revoked, calls: () => calls };
}

interface World {
  readonly slug: string;
  readonly repoId: number;
  readonly repo: string;
  readonly jobId: string;
  readonly runner: TestRunner;
}

/** A live job of a connected project, held by its runner. */
async function seedJob(isolation: 'user' | 'container' = 'user'): Promise<World> {
  const { slug } = await seedTrackerProject();
  await env.DB.prepare(`UPDATE projects SET installation_id = ?2 WHERE slug = ?1`)
    .bind(slug, INSTALLATION_ID)
    .run();
  const row = await env.DB.prepare(`SELECT repo, repo_id FROM projects WHERE slug = ?1`)
    .bind(slug)
    .first<{ repo: string; repo_id: number }>();
  if (row === null) {
    throw new Error('seeded project missing');
  }
  const jobId = await enqueueJob(slug, { kind: 'slot-qa' });
  const runner = await enrolRunner(OWNER_ACCOUNT_ID, {
    allowedProjects: [slug],
    enrol: { isolation, capabilities: { local: true, maxConcurrency: 4 } },
  });
  const claimed = await sendAsRunner(runner, 'POST', '/api/v1/runner/jobs/claim', {});
  if (claimed.status !== 200) {
    throw new Error(`claiming answered ${String(claimed.status)}`);
  }
  return { slug, repoId: row.repo_id, repo: row.repo, jobId, runner };
}

async function ask(
  world: Pick<World, 'jobId' | 'runner'>,
  github: ScriptedGitHub = scriptedGitHub(),
  options: { bindings?: Record<string, string | undefined>; body?: string; logs?: string[] } = {},
): Promise<Response> {
  return fetchApi(`/api/v1/runner/jobs/${world.jobId}/read-token`, localEnv({ ...ON, ...options.bindings }), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${await runnerJwt(world.runner)}`,
      ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(options.body === undefined ? {} : { body: options.body }),
    github: github.github,
    ...(options.logs === undefined ? {} : { logSink: (line: string) => options.logs?.push(line) }),
  });
}

async function settle(
  world: Pick<World, 'jobId' | 'runner'>,
  tokenId: string,
  body: unknown,
): Promise<Response> {
  return fetchApi(`/api/v1/runner/jobs/${world.jobId}/read-token/${tokenId}/settle`, localEnv(), {
    method: 'POST',
    headers: { Authorization: `Bearer ${await runnerJwt(world.runner)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function tokenOf(response: Response): Promise<JobReadTokenDto> {
  const body: unknown = await response.json();
  if (response.status !== 201 || !isJobReadTokenDto(body)) {
    throw new Error(`asking answered ${String(response.status)}: ${JSON.stringify(body)}`);
  }
  return body;
}

async function problemOf(response: Response): Promise<[number, string | null]> {
  const body = (await response.json()) as { type?: string };
  return [response.status, problemSlugOf(body.type ?? '')];
}

async function rowsOf(jobId: string): Promise<{ status: string; failure: string | null }[]> {
  const { results } = await env.DB.prepare(
    `SELECT status, failure FROM job_read_tokens WHERE job_id = ?1 ORDER BY requested_at, id`,
  )
    .bind(jobId)
    .all<{ status: string; failure: string | null }>();
  return results;
}

const stopReads = (): Promise<unknown> =>
  env.DB.prepare(
    `INSERT INTO operator_stops (name, stopped_at, reason) VALUES ('job-read-token', '2026-12-29T10:00:00Z', 'drill')`,
  ).run();

/** An open stop of the account that left the job live: a real stop also cancels the account's jobs. */
const stopAccountOnly = (): Promise<unknown> =>
  env.DB.prepare(
    `INSERT INTO account_stops (id, account_id, stopped_at, stopped_by) VALUES (?1, ?2, ?3, 'owner-1')`,
  )
    .bind(newUlid(Date.now()), OWNER_ACCOUNT_ID, new Date().toISOString())
    .run();

describe('POST /runner/jobs/:id/read-token: the token', () => {
  it('reads the one repository of the job’s project, and is stored and logged nowhere', async () => {
    const world = await seedJob();
    const github = scriptedGitHub();
    const logs: string[] = [];
    const response = await ask(world, github, { logs });
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const token = await tokenOf(response);
    expect(token.repository).toEqual({ id: world.repoId, fullName: world.repo });
    expect(token.token.startsWith(TOKEN_SENTINEL)).toBe(true);
    expect(github.mints).toEqual([{ repository_ids: [world.repoId], permissions: { contents: 'read' } }]);

    expect((await settle(world, token.tokenId, { outcome: 'fetched', revoked: true })).status).toBe(201);
    for (const table of ['job_read_tokens', 'audit_events', 'job_events']) {
      const { results } = await env.DB.prepare(`SELECT * FROM ${table}`).all();
      expect(JSON.stringify(results)).not.toContain(TOKEN_SENTINEL);
    }
    expect(logs.join('\n')).not.toContain(TOKEN_SENTINEL);
    const { results } = await env.DB.prepare(
      `SELECT kind, actor, details FROM audit_events WHERE target = ?1 AND kind LIKE 'job.read-token-%' ORDER BY at, id`,
    )
      .bind(world.jobId)
      .all<{ kind: string; actor: string; details: string }>();
    expect(results.map((row) => [row.kind, row.actor])).toEqual([
      ['job.read-token-minted', world.runner.id],
      ['job.read-token-settled', world.runner.id],
    ]);
    expect(JSON.parse(results[0]?.details ?? '{}')).toMatchObject({
      grantId: token.tokenId,
      repositoryId: world.repoId,
    });
  });
});

describe('POST /runner/jobs/:id/read-token: refusals before GitHub is asked', () => {
  it.each([undefined, 'false', 'TRUE', '1'])('is off with the switch %s', async (value) => {
    const world = await seedJob();
    const github = scriptedGitHub();
    const response = await ask(world, github, { bindings: { ALLOW_JOB_READ_TOKENS: value } });
    expect(await problemOf(response)).toEqual([503, 'read-token-disabled']);
    expect(github.calls()).toBe(0);
    expect(await rowsOf(world.jobId)).toEqual([]);
  });

  it('is not switched on by the push tokens’ switch', async () => {
    const world = await seedJob();
    const response = await ask(world, scriptedGitHub(), {
      bindings: { ALLOW_JOB_READ_TOKENS: 'false', ALLOW_JOB_PUSH_TOKENS: 'true' },
    });
    expect(await problemOf(response)).toEqual([503, 'read-token-disabled']);
  });

  it.each([
    ['the operator’s stop', stopReads, 503, 'read-token-stopped'],
    ['the account’s stop', stopAccountOnly, 409, 'read-token-account-stopped'],
  ] as const)('answers %s', async (_case, stop, status, slug) => {
    const world = await seedJob();
    await stop();
    const github = scriptedGitHub();
    expect(await problemOf(await ask(world, github))).toEqual([status, slug]);
    expect(github.calls()).toBe(0);
  });

  it('refuses a body that names a repository', async () => {
    const world = await seedJob();
    const response = await ask(world, scriptedGitHub(), { body: JSON.stringify({ repository: 1 }) });
    expect(await problemOf(response)).toEqual([422, 'read-token-invalid']);
  });

  it('refuses a runner whose isolation is not user', async () => {
    expect(await problemOf(await ask(await seedJob('container')))).toEqual([403, 'read-token-isolation']);
  });

  it('answers another runner as for a job that does not exist, and a lapsed or ended job as such', async () => {
    const world = await seedJob();
    const other = await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [world.slug] });
    expect(await problemOf(await ask({ jobId: world.jobId, runner: other }))).toEqual([404, 'job-not-found']);
    await env.DB.prepare(`UPDATE jobs SET lease_until = '2026-01-01T00:00:00.000Z' WHERE id = ?1`)
      .bind(world.jobId)
      .run();
    expect(await problemOf(await ask(world))).toEqual([409, 'job-lease-expired']);
  });

  it('refuses a runner whose scope no longer holds the project', async () => {
    const world = await seedJob();
    await env.DB.prepare(`UPDATE runners SET allowed_projects = '[]' WHERE id = ?1`)
      .bind(world.runner.id)
      .run();
    const github = scriptedGitHub();
    expect((await ask(world, github)).status).toBeGreaterThanOrEqual(400);
    expect(github.calls()).toBe(0);
  });

  it.each([
    ['no installation', `UPDATE projects SET installation_id = NULL WHERE slug = ?1`],
    ['an installation of nobody', `UPDATE projects SET installation_id = 999 WHERE slug = ?1`],
  ])('refuses a project with %s', async (_case, change) => {
    const world = await seedJob();
    await env.DB.prepare(change).bind(world.slug).run();
    expect(await problemOf(await ask(world))).toEqual([409, 'read-token-repository']);
  });
});

describe('POST /runner/jobs/:id/read-token: how many', () => {
  it('names a live token to its own runner, and lets it settle a lost one and ask again', async () => {
    const world = await seedJob();
    const first = await tokenOf(await ask(world));
    const live = await ask(world);
    expect(live.status).toBe(409);
    expect(await live.json()).toMatchObject({ tokenId: first.tokenId, until: first.expiresAt });
    expect((await settle(world, first.tokenId, { outcome: 'unknown', revoked: false })).status).toBe(201);
    expect((await tokenOf(await ask(world))).tokenId).not.toBe(first.tokenId);
  });

  it('gives an attempt one token, and the next attempt its own', async () => {
    const world = await seedJob();
    const token = await tokenOf(await ask(world));
    await settle(world, token.tokenId, { outcome: 'fetched', revoked: true });
    expect(await problemOf(await ask(world))).toEqual([409, 'read-token-used']);
    await env.DB.prepare(`UPDATE jobs SET attempt = attempt + 1 WHERE id = ?1`).bind(world.jobId).run();
    await tokenOf(await ask(world));
  });

  it('waits for a lost token to expire once two of a job are lost', async () => {
    const world = await seedJob();
    let until = '';
    for (let lost = 0; lost < JOB_READ_UNKNOWN_TOKENS_MAX; lost += 1) {
      const token = await tokenOf(await ask(world));
      until ||= token.expiresAt;
      await settle(world, token.tokenId, { outcome: 'unknown', revoked: false });
    }
    const refused = await ask(world);
    expect(refused.status).toBe(409);
    const body = (await refused.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ until });
    expect(body).not.toHaveProperty('tokenId');
  });

  it('lets one of two concurrent requests through', async () => {
    const world = await seedJob();
    const github = scriptedGitHub();
    const answers = await Promise.all([ask(world, github), ask(world, github)]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409]);
    expect(github.mints).toHaveLength(1);
  });

  it('counts failed requests towards the hourly cap', async () => {
    const world = await seedJob();
    const failing = scriptedGitHub({ mint: () => json(500, { message: 'down' }) });
    for (let request = 0; request < JOB_READ_TOKENS_PER_HOUR; request += 1) {
      expect((await problemOf(await ask(world, failing)))[1]).toBe('read-token-github');
    }
    const refused = await ask(world);
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(await problemOf(refused)).toEqual([429, 'read-token-rate']);
  });
});

describe('POST /runner/jobs/:id/read-token: what changes while GitHub mints', () => {
  it.each([
    [
      'the job ended',
      `UPDATE jobs SET state = 'cancelled', finished_at = '2026-12-29T10:00:00.000Z', token_hash = NULL, lease_until = NULL WHERE project_slug = ?1`,
      'job-ended',
    ],
    [
      'the installation was suspended',
      `UPDATE installations SET suspended_at = '2026-12-29T10:00:00.000Z'
       WHERE installation_id = (SELECT CAST(installation_id AS TEXT) FROM projects WHERE slug = ?1)`,
      'repository-changed',
    ],
    [
      'the installation was removed',
      `UPDATE projects SET installation_id = NULL WHERE slug = ?1`,
      'repository-changed',
    ],
  ])('revokes the token when %s', async (_case, change, failure) => {
    const world = await seedJob();
    const github = scriptedGitHub({ beforeMint: () => env.DB.prepare(change).bind(world.slug).run() });
    const response = await ask(world, github);
    expect(response.status).toBe(409);
    expect(await response.text()).not.toContain(TOKEN_SENTINEL);
    expect(github.revoked).toHaveLength(1);
    expect(await rowsOf(world.jobId)).toEqual([{ status: 'withheld', failure }]);
  });

  it.each([
    ['operator', stopReads, 503, 'read-token-stopped', 'stopped'],
    ['account', stopAccountOnly, 409, 'read-token-account-stopped', 'account-stopped'],
  ] as const)('revokes the token when the %s stop was set', async (_case, stop, status, slug, failure) => {
    const world = await seedJob();
    const github = scriptedGitHub({ beforeMint: stop });
    expect(await problemOf(await ask(world, github))).toEqual([status, slug]);
    expect(github.revoked).toHaveLength(1);
    expect(await rowsOf(world.jobId)).toEqual([{ status: 'withheld', failure }]);
  });

  it.each([
    [422, 409, 'read-token-permission-missing', 'permission-missing'],
    [404, 409, 'read-token-installation-missing', 'installation-missing'],
    [500, 502, 'read-token-github', null],
  ])('answers GitHub’s %i in the route’s own words', async (github, status, slug, failure) => {
    const world = await seedJob();
    const answer = await ask(world, scriptedGitHub({ mint: () => json(github, { message: 'GitHub text' }) }));
    expect(await problemOf(answer)).toEqual([status, slug]);
    const [row] = await rowsOf(world.jobId);
    expect(row?.status).toBe('withheld');
    if (failure !== null) {
      expect(row?.failure).toBe(failure);
    }
  });
});

describe('POST /runner/jobs/:id/read-token/:tokenId/settle', () => {
  it('takes one report, replays it, and refuses another', async () => {
    const world = await seedJob();
    const { tokenId } = await tokenOf(await ask(world));
    const first = await settle(world, tokenId, { outcome: 'failed', revoked: true });
    expect(first.status).toBe(201);
    expect(isJobReadSettlementDto(await first.json())).toBe(true);
    expect((await settle(world, tokenId, { outcome: 'failed', revoked: true })).status).toBe(200);
    expect(await problemOf(await settle(world, tokenId, { outcome: 'fetched', revoked: true }))).toEqual([
      409,
      'read-token-settled',
    ]);
  });

  it('takes the report after the job ended', async () => {
    const world = await seedJob();
    const { tokenId } = await tokenOf(await ask(world));
    await env.DB.prepare(
      `UPDATE jobs SET state = 'cancelled', finished_at = ?2, token_hash = NULL, lease_until = NULL WHERE id = ?1`,
    )
      .bind(world.jobId, new Date().toISOString())
      .run();
    expect((await settle(world, tokenId, { outcome: 'fetched', revoked: true })).status).toBe(201);
  });

  it('refuses the report of a token never handed out, and one that comes long after the expiry', async () => {
    const world = await seedJob();
    await ask(world, scriptedGitHub({ mint: () => json(500, { message: 'down' }) }));
    const row = await env.DB.prepare(`SELECT id FROM job_read_tokens WHERE job_id = ?1`)
      .bind(world.jobId)
      .first<{ id: string }>();
    const report = { outcome: 'fetched', revoked: true };
    expect(await problemOf(await settle(world, row?.id ?? '', report))).toEqual([
      409,
      'read-token-not-issued',
    ]);

    const expired = new Date(Date.now() - (JOB_READ_SETTLE_GRACE_SECONDS + 5) * 1000).toISOString();
    const old = scriptedGitHub({
      mint: () =>
        json(201, {
          token: `${TOKEN_SENTINEL}old`,
          expires_at: expired,
          permissions: { contents: 'read', metadata: 'read' },
          repository_selection: 'selected',
          repositories: [{ id: world.repoId, full_name: world.repo }],
        }),
    });
    const { tokenId } = await tokenOf(await ask(world, old));
    expect(await problemOf(await settle(world, tokenId, report))).toEqual([409, 'read-token-settle-late']);
  });

  it('answers another runner and an unknown id as one 404, and an odd report as invalid', async () => {
    const world = await seedJob();
    const { tokenId } = await tokenOf(await ask(world));
    const other = await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [world.slug] });
    const report = { outcome: 'fetched', revoked: true };
    for (const answer of [
      await settle({ jobId: world.jobId, runner: other }, tokenId, report),
      await settle(world, newUlid(Date.now()), report),
      await settle(world, 'x', report),
    ]) {
      expect(await problemOf(answer)).toEqual([404, 'read-token-not-found']);
    }
    expect(await problemOf(await settle(world, tokenId, { outcome: 'pushed', revoked: true }))).toEqual([
      422,
      'read-token-settle-invalid',
    ]);
  });
});
