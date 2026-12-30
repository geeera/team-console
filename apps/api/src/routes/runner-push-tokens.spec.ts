import { env } from 'cloudflare:test';
import {
  JOB_PUSH_TOKENS_PER_HOUR,
  JOB_PUSH_UNKNOWN_TOKENS_MAX,
  OWNER_ACCOUNT_ID,
  isJobPushSettlementDto,
  isJobPushTokenDto,
  problemSlugOf,
  type JobPushTokenDto,
} from '@shared/contracts';
import { newUlid } from '@worker/core';
import type { FetchLike } from '@worker/github';
import { ApiGitHub } from '../github';
import { fetchApi } from '../testing/access-kit';
import { resumeAccounts, stopAccount } from '../testing/account-stop-kit';
import { INSTALLATION_ID, TOKEN_SENTINEL, json, localEnv, stubGitHub } from '../testing/github-kit';
import { claim, finish, runningStep } from '../testing/orchestration-kit';
import { enrolRunner, runnerJwt, seedClaimedJob, type TestRunner } from '../testing/runner-kit';
import { seedItem, seedTrackerProject, send } from '../testing/tracker-kit';

// #1371 token slice 1: `POST /api/v1/runner/jobs/:id/vcs-token` and its settle, through the whole app on local D1 with
// a scripted GitHub. Every case drives a real console run: the owner starts it, a runner claims the step, the step
// mints the item's `task` child and a runner claims that child.

const P = '/api/v1/projects';
const SHA = 'e'.repeat(40);
const ON = { ALLOW_JOB_PUSH_TOKENS: 'true' } as const;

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
  // Each case starts with no stop and no live job of an earlier case holding the account's concurrency.
  await resumeAccounts();
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM operator_stops`),
    env.DB.prepare(
      `UPDATE jobs SET state = 'cancelled', finished_at = ?1, token_hash = NULL, lease_until = NULL
       WHERE state IN ('queued', 'claimed', 'running')`,
    ).bind(new Date().toISOString()),
  ]);
});

interface ScriptedGitHub {
  readonly github: ApiGitHub;
  readonly mints: { readonly path: string; readonly body: unknown }[];
  readonly revoked: string[];
  /** Every GitHub call, the mint and revoke included. */
  readonly calls: () => number;
}

/**
 * A GitHub whose mint answers like the real one (`stubGitHub`) unless `mint` scripts it; `beforeMint` runs before the
 * answer, to change D1 while GitHub "mints". Revokes are recorded by their bearer.
 */
function scriptedGitHub(
  options: {
    readonly mint?: () => Response | Promise<Response>;
    readonly beforeMint?: () => Promise<void>;
    /** The status GitHub answers a revoke with (204 by default). */
    readonly revokeStatus?: number;
  } = {},
): ScriptedGitHub {
  const revoked: string[] = [];
  const mints: { path: string; body: unknown }[] = [];
  const stub = stubGitHub((call) => {
    if (call.method === 'DELETE' && call.url.pathname === '/installation/token') {
      revoked.push(call.headers.get('authorization') ?? '');
      return options.revokeStatus === undefined || options.revokeStatus === 204
        ? new Response(null, { status: 204 })
        : json(options.revokeStatus, { message: 'refused' });
    }
    return json(404, { message: 'Not Found' });
  });
  let calls = 0;
  const fetch: FetchLike = async (input, init) => {
    calls += 1;
    const url = new URL(input);
    if ((init.method ?? 'GET') === 'POST' && url.pathname.endsWith('/access_tokens')) {
      mints.push({ path: url.pathname, body: JSON.parse(typeof init.body === 'string' ? init.body : '{}') });
      await options.beforeMint?.();
      if (options.mint !== undefined) {
        return options.mint();
      }
    }
    return stub.fetch(input, init);
  };
  return { github: new ApiGitHub({ fetch }), mints, revoked, calls: () => calls };
}

/** An open stop of the owner's account (#1559) that left the job live: a real stop also cancels the account's jobs. */
async function openStop(): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO account_stops (id, account_id, stopped_at, stopped_by) VALUES (?1, ?2, ?3, 'owner-1')`,
  )
    .bind(newUlid(Date.now()), OWNER_ACCOUNT_ID, new Date().toISOString())
    .run();
}

interface TaskWorld {
  readonly slug: string;
  readonly runner: TestRunner;
  readonly jobId: string;
  readonly item: number;
  readonly repoId: number;
  readonly repo: string;
}

/** A console run's `task` child for one approved item, claimed by a runner of the project. */
async function seedTask(
  options: {
    readonly base?: string;
    readonly branchPrefix?: string;
    readonly isolation?: 'container' | 'user';
  } = {},
): Promise<TaskWorld> {
  const project = await seedTrackerProject();
  await env.DB.prepare(`UPDATE projects SET installation_id = ?2 WHERE slug = ?1`)
    .bind(project.slug, INSTALLATION_ID)
    .run();
  const row = await env.DB.prepare(`SELECT repo, repo_id FROM projects WHERE slug = ?1`)
    .bind(project.slug)
    .first<{ repo: string; repo_id: number }>();
  if (row === null) {
    throw new Error('seeded project missing');
  }
  const { key } = await seedItem(project, { title: 'Push me', kind: 'feature', status: 'approved' });
  const item = Number(key.split('-').at(-1));
  const step = await runningStep(project.slug);
  const made = await step.children({
    role: 'dev',
    items: [item],
    base: options.base ?? 'dev',
    branchPrefix: options.branchPrefix ?? 'feature',
    pr: null,
  });
  if (made.status !== 201) {
    throw new Error(`minting the child answered ${String(made.status)}: ${await made.text()}`);
  }
  const runner =
    options.isolation === undefined
      ? step.runner
      : await enrolRunner(OWNER_ACCOUNT_ID, {
          allowedProjects: [project.slug],
          enrol: { isolation: options.isolation, capabilities: { local: true, maxConcurrency: 4 } },
        });
  const claimed = await claim(runner);
  if (claimed.job.kind !== 'task') {
    throw new Error(`claimed a ${claimed.job.kind} job, not the task`);
  }
  return { slug: project.slug, runner, jobId: claimed.job.id, item, repoId: row.repo_id, repo: row.repo };
}

async function askToken(
  runner: Pick<TestRunner, 'id' | 'privateKey'>,
  jobId: string,
  github: ScriptedGitHub,
  options: { bindings?: Record<string, string | undefined>; body?: string; logs?: string[] } = {},
): Promise<Response> {
  return fetchApi(`/api/v1/runner/jobs/${jobId}/vcs-token`, localEnv({ ...ON, ...options.bindings }), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${await runnerJwt(runner)}`,
      ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(options.body === undefined ? {} : { body: options.body }),
    github: github.github,
    ...(options.logs === undefined ? {} : { logSink: (line: string) => options.logs?.push(line) }),
  });
}

/** The route's own line for a request that got no token: what the runbook sends an operator to. */
function refusalLogs(lines: readonly string[]): unknown[] {
  return lines
    .filter((line) => line.includes('job push token refused'))
    .map((line) => JSON.parse(line) as unknown);
}

async function settle(
  runner: Pick<TestRunner, 'id' | 'privateKey'>,
  jobId: string,
  tokenId: string,
  body: unknown,
  logs?: string[],
): Promise<Response> {
  return fetchApi(`/api/v1/runner/jobs/${jobId}/vcs-token/${tokenId}/settle`, localEnv(), {
    method: 'POST',
    headers: { Authorization: `Bearer ${await runnerJwt(runner)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    ...(logs === undefined ? {} : { logSink: (line: string) => logs.push(line) }),
  });
}

async function tokenOf(response: Response): Promise<JobPushTokenDto> {
  const body: unknown = await response.json();
  if (response.status !== 201 || !isJobPushTokenDto(body)) {
    throw new Error(`asking for a token answered ${String(response.status)}: ${JSON.stringify(body)}`);
  }
  return body;
}

async function slugOfProblem(response: Response): Promise<string | null> {
  const body = (await response.json()) as { type?: string };
  return problemSlugOf(body.type ?? '');
}

/** The details of the job's `job.push-token-withheld` audit rows, oldest first. */
async function withheldAudits(jobId: string): Promise<Record<string, unknown>[]> {
  const { results } = await env.DB.prepare(
    `SELECT details FROM audit_events WHERE kind = 'job.push-token-withheld' AND target = ?1 ORDER BY at, id`,
  )
    .bind(jobId)
    .all<{ details: string }>();
  return results.map((row) => JSON.parse(row.details) as Record<string, unknown>);
}

async function tokenRows(jobId: string): Promise<{ status: string; failure: string | null }[]> {
  const { results } = await env.DB.prepare(
    `SELECT status, failure FROM job_push_tokens WHERE job_id = ?1 ORDER BY requested_at, id`,
  )
    .bind(jobId)
    .all<{ status: string; failure: string | null }>();
  return results;
}

describe('POST /runner/jobs/:id/vcs-token: the token', () => {
  it('hands the runner a one-repository Contents-write token for the console-decided branch, never stored', async () => {
    const world = await seedTask();
    const github = scriptedGitHub();
    const logs: string[] = [];
    const response = await askToken(world.runner, world.jobId, github, { logs });
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const token = await tokenOf(response);
    expect(token).toMatchObject({
      repository: { id: world.repoId, fullName: world.repo },
      branch: `feature/${String(world.item)}-job-${world.jobId.toLowerCase()}`,
      expectedHead: 'absent',
    });
    expect(token.token.startsWith(TOKEN_SENTINEL)).toBe(true);
    expect(github.mints).toEqual([
      {
        path: `/app/installations/${String(INSTALLATION_ID)}/access_tokens`,
        body: { repository_ids: [world.repoId], permissions: { contents: 'write' } },
      },
    ]);

    const settled = await settle(
      world.runner,
      world.jobId,
      token.tokenId,
      { outcome: 'pushed', sha: SHA, revoked: true },
      logs,
    );
    expect([settled.status, settled.status === 201 ? null : await settled.text()]).toEqual([201, null]);

    // The token is in the answer and nowhere the console writes: rows, audit, job events, logs.
    const dumps = await Promise.all(
      ['job_push_tokens', 'job_push_branches', 'audit_events', 'job_events'].map(async (table) =>
        JSON.stringify((await env.DB.prepare(`SELECT * FROM ${table}`).all()).results),
      ),
    );
    for (const dump of dumps) {
      expect(dump).not.toContain(TOKEN_SENTINEL);
    }
    expect(logs.join('\n')).not.toContain(TOKEN_SENTINEL);
    const minted = await env.DB.prepare(
      `SELECT actor_kind, actor, details FROM audit_events WHERE kind = 'job.push-token-minted' AND target = ?1`,
    )
      .bind(world.jobId)
      .first<{ actor_kind: string; actor: string; details: string }>();
    expect(minted).toMatchObject({ actor_kind: 'runner', actor: world.runner.id });
    expect(JSON.parse(minted?.details ?? '{}')).toMatchObject({
      grantId: token.tokenId,
      repositoryId: world.repoId,
      installationId: INSTALLATION_ID,
      branch: token.branch,
      expectedHead: 'absent',
    });
    const settledAudit = await env.DB.prepare(
      `SELECT details FROM audit_events WHERE kind = 'job.push-token-settled' AND target = ?1`,
    )
      .bind(world.jobId)
      .first<{ details: string }>();
    expect(JSON.parse(settledAudit?.details ?? '{}')).toMatchObject({
      outcome: 'pushed',
      sha: SHA,
      revoked: true,
    });
  });

  it('answers the same branch on every later request of the job', async () => {
    const world = await seedTask();
    const github = scriptedGitHub();
    const first = await tokenOf(await askToken(world.runner, world.jobId, github));
    expect(
      (await settle(world.runner, world.jobId, first.tokenId, { outcome: 'unused', revoked: true })).status,
    ).toBe(201);
    const second = await tokenOf(await askToken(world.runner, world.jobId, github, { body: '{}' }));
    expect(second.branch).toBe(first.branch);
    expect(second.tokenId).not.toBe(first.tokenId);
  });

  it('takes the hotfix prefix for a base of main, and the fix prefix for stage', async () => {
    const hotfix = await seedTask({ base: 'main', branchPrefix: 'hotfix' });
    expect((await tokenOf(await askToken(hotfix.runner, hotfix.jobId, scriptedGitHub()))).branch).toMatch(
      /^hotfix\//,
    );
    const fix = await seedTask({ base: 'stage', branchPrefix: 'fix' });
    expect((await tokenOf(await askToken(fix.runner, fix.jobId, scriptedGitHub()))).branch).toMatch(/^fix\//);
  });
});

describe('POST /runner/jobs/:id/vcs-token: refusals', () => {
  it.each([
    ['unset', undefined],
    ['false', 'false'],
    ['not exactly true', 'TRUE'],
    ['1', '1'],
  ])('answers 503 vcs-token-disabled with the switch %s, and asks GitHub nothing', async (_case, value) => {
    const world = await seedTask();
    const github = scriptedGitHub();
    const response = await askToken(world.runner, world.jobId, github, {
      bindings: { ALLOW_JOB_PUSH_TOKENS: value },
    });
    expect(response.status).toBe(503);
    expect(await slugOfProblem(response)).toBe('vcs-token-disabled');
    expect(github.calls()).toBe(0);
    expect(await tokenRows(world.jobId)).toEqual([]);
  });

  it('answers 503 vcs-token-stopped while the operator stop is in D1', async () => {
    const world = await seedTask();
    await env.DB.prepare(
      `INSERT INTO operator_stops (name, stopped_at, reason) VALUES ('job-push-token', '2026-12-25T10:00:00Z', 'drill')`,
    ).run();
    const github = scriptedGitHub();
    const response = await askToken(world.runner, world.jobId, github);
    expect(response.status).toBe(503);
    expect(await slugOfProblem(response)).toBe('vcs-token-stopped');
    expect(github.calls()).toBe(0);
  });

  it('answers 409 vcs-token-account-stopped while the account is stopped, and asks GitHub nothing', async () => {
    const world = await seedTask();
    await openStop();
    const github = scriptedGitHub();
    const response = await askToken(world.runner, world.jobId, github);
    expect(response.status).toBe(409);
    expect(await slugOfProblem(response)).toBe('vcs-token-account-stopped');
    expect(github.calls()).toBe(0);
    expect(await tokenRows(world.jobId)).toEqual([]);
  });

  it('refuses a body that names anything with 422 vcs-token-invalid', async () => {
    const world = await seedTask();
    const logs: string[] = [];
    const response = await askToken(world.runner, world.jobId, scriptedGitHub(), {
      body: JSON.stringify({ branch: 'main' }),
      logs,
    });
    expect(response.status).toBe(422);
    expect(await slugOfProblem(response)).toBe('vcs-token-invalid');
    expect(refusalLogs(logs)).toEqual([expect.objectContaining({ reason: 'invalid', jobId: world.jobId })]);
  });

  it('refuses a job of another kind with 403 vcs-token-kind', async () => {
    const { slug } = await seedTrackerProject();
    const { jobId, runner } = await seedClaimedJob(slug, 'slot-dev');
    const response = await askToken(runner, jobId, scriptedGitHub());
    expect(response.status).toBe(403);
    expect(await slugOfProblem(response)).toBe('vcs-token-kind');
  });

  it('answers another runner as for a job that does not exist, and a lapsed lease as such', async () => {
    const world = await seedTask();
    const other = await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [world.slug] });
    const logs: string[] = [];
    const foreign = await askToken(other, world.jobId, scriptedGitHub(), { logs });
    expect(foreign.status).toBe(404);
    expect(await slugOfProblem(foreign)).toBe('job-not-found');
    expect(refusalLogs(logs)).toEqual([
      expect.objectContaining({ reason: 'job-not-held', status: 404, runnerId: other.id }),
    ]);
    await env.DB.prepare(`UPDATE jobs SET lease_until = '2026-01-01T00:00:00.000Z' WHERE id = ?1`)
      .bind(world.jobId)
      .run();
    const lapsed = await askToken(world.runner, world.jobId, scriptedGitHub());
    expect(lapsed.status).toBe(409);
    expect(await slugOfProblem(lapsed)).toBe('job-lease-expired');
  });

  it('refuses a cancelled run (409 job-finished) and a stopping run (409 vcs-token-run-stopped)', async () => {
    const cancelled = await seedTask();
    expect((await send('POST', `${P}/${cancelled.slug}/orchestration/stop`, {})).status).toBe(200);
    const afterCancel = await askToken(cancelled.runner, cancelled.jobId, scriptedGitHub());
    expect(afterCancel.status).toBe(409);
    expect(await slugOfProblem(afterCancel)).toBe('job-finished');

    const stopping = await seedTask();
    expect(
      (await send('POST', `${P}/${stopping.slug}/orchestration/stop`, { mode: 'graceful' })).status,
    ).toBe(200);
    const afterStop = await askToken(stopping.runner, stopping.jobId, scriptedGitHub());
    expect(afterStop.status).toBe(409);
    expect(await afterStop.json()).toMatchObject({ reason: 'stopping' });
  });

  it('refuses a runner whose isolation is not user with 403 vcs-token-isolation', async () => {
    const world = await seedTask({ isolation: 'container' });
    const response = await askToken(world.runner, world.jobId, scriptedGitHub());
    expect(response.status).toBe(403);
    expect(await slugOfProblem(response)).toBe('vcs-token-isolation');
  });

  it.each([
    ['no installation', `UPDATE projects SET installation_id = NULL WHERE slug = ?1`],
    ['an archive date', `UPDATE projects SET archived_at = '2026-12-30T10:00:00.000Z' WHERE slug = ?1`],
    [
      'an installation not linked to its account',
      `UPDATE projects SET installation_id = 999 WHERE slug = ?1`,
    ],
  ])('refuses a project with %s with 409 vcs-token-repository', async (_case, change) => {
    const world = await seedTask();
    await env.DB.prepare(change).bind(world.slug).run();
    const response = await askToken(world.runner, world.jobId, scriptedGitHub());
    expect(response.status).toBe(409);
    expect(await slugOfProblem(response)).toBe('vcs-token-repository');
  });

  it.each([
    [
      'closed',
      `UPDATE items SET status = 'done', closed_at = '2026-12-25T00:00:00.000Z', closed_reason = 'done' WHERE project_slug = ?1`,
    ],
    ['status', `UPDATE items SET status = 'blocked' WHERE project_slug = ?1`],
  ])('refuses an item that is no longer workable (%s) with 409 vcs-token-item', async (reason, change) => {
    const world = await seedTask();
    await env.DB.prepare(change).bind(world.slug).run();
    const response = await askToken(world.runner, world.jobId, scriptedGitHub());
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ reason });
  });

  it('refuses a rework job with 409 vcs-token-rework: the console has no record of the PRs it opened yet', async () => {
    const world = await seedTask();
    await env.DB.prepare(`UPDATE jobs SET payload = json_set(payload, '$.pr', 5) WHERE id = ?1`)
      .bind(world.jobId)
      .run();
    const response = await askToken(world.runner, world.jobId, scriptedGitHub());
    expect(response.status).toBe(409);
    expect(await slugOfProblem(response)).toBe('vcs-token-rework');
  });

  it.each([
    ['feature from main', 'main', 'feature'],
    ['a chore', 'dev', 'chore'],
    ['a hotfix from dev', 'dev', 'hotfix'],
  ])('refuses %s with 409 vcs-token-branch', async (_case, base, branchPrefix) => {
    const world = await seedTask();
    // The children route refuses some of these pairs itself; the token judges the stored job whatever wrote it.
    await env.DB.prepare(
      `UPDATE jobs SET payload = json_set(payload, '$.base', ?2, '$.branchPrefix', ?3) WHERE id = ?1`,
    )
      .bind(world.jobId, base, branchPrefix)
      .run();
    const response = await askToken(world.runner, world.jobId, scriptedGitHub());
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ reason: 'prefix-of-base' });
  });

  it('refuses a second token while the first is live, and frees the job once it is settled', async () => {
    const world = await seedTask();
    const github = scriptedGitHub();
    const first = await tokenOf(await askToken(world.runner, world.jobId, github));
    const second = await askToken(world.runner, world.jobId, github);
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ until: first.expiresAt });
    await settle(world.runner, world.jobId, first.tokenId, { outcome: 'refused', revoked: true });
    expect((await askToken(world.runner, world.jobId, github)).status).toBe(201);
  });

  // `unused` is what a runner from before `unknown` reports here.
  it.each(['unknown', 'unused'])(
    'recovers a hand-over the runner never received: the 409 names its token, settled %s, then a new one',
    async (outcome) => {
      const world = await seedTask();
      const github = scriptedGitHub();
      // The 201 is lost on the way: the runner holds no token, the row is issued and live.
      const lost = await tokenOf(await askToken(world.runner, world.jobId, github));
      const live = await askToken(world.runner, world.jobId, github);
      expect(live.status).toBe(409);
      expect(await live.json()).toMatchObject({ until: lost.expiresAt, tokenId: lost.tokenId });
      const settled = await settle(world.runner, world.jobId, lost.tokenId, {
        outcome,
        revoked: false,
      });
      expect(settled.status).toBe(201);
      expect(await settled.json()).toMatchObject({ outcome, sha: null, revoked: false });
      const next = await tokenOf(await askToken(world.runner, world.jobId, github));
      expect(next.tokenId).not.toBe(lost.tokenId);
      expect(next.branch).toBe(lost.branch);
      expect(github.mints).toHaveLength(2);
    },
  );

  it('waits for a lost token to expire once two of a job are lost', async () => {
    const world = await seedTask();
    const github = scriptedGitHub();
    const lost: { tokenId: string; expiresAt: string }[] = [];
    for (let n = 0; n < JOB_PUSH_UNKNOWN_TOKENS_MAX; n += 1) {
      const token = await tokenOf(await askToken(world.runner, world.jobId, github));
      lost.push(token);
      await settle(world.runner, world.jobId, token.tokenId, { outcome: 'unknown', revoked: false });
    }
    const refused = await askToken(world.runner, world.jobId, github);
    expect(refused.status).toBe(409);
    const body = (await refused.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ until: lost[0]?.expiresAt });
    expect(body).not.toHaveProperty('tokenId');
    expect(github.mints).toHaveLength(JOB_PUSH_UNKNOWN_TOKENS_MAX);
  });

  it('never names the live token to a runner other than its own', async () => {
    const world = await seedTask();
    await tokenOf(await askToken(world.runner, world.jobId, scriptedGitHub()));
    const other = await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [world.slug] });
    const foreign = await askToken(other, world.jobId, scriptedGitHub());
    expect(foreign.status).toBe(404);
    expect(await foreign.text()).not.toMatch(/tokenId|[0-9A-HJKMNP-TV-Z]{26}/);
  });

  it("names the job's last reported push as the expected head of its next token", async () => {
    const world = await seedTask();
    const github = scriptedGitHub();
    const first = await tokenOf(await askToken(world.runner, world.jobId, github));
    expect(first.expectedHead).toBe('absent');
    await settle(world.runner, world.jobId, first.tokenId, { outcome: 'pushed', sha: SHA, revoked: true });
    const second = await tokenOf(await askToken(world.runner, world.jobId, github));
    expect(second.expectedHead).toBe(SHA);
    await settle(world.runner, world.jobId, second.tokenId, { outcome: 'refused', revoked: true });
    const third = await tokenOf(await askToken(world.runner, world.jobId, github));
    expect(third.expectedHead).toBe(SHA);
    // Possibly used, and not known to have moved the branch: the earlier report stands.
    await settle(world.runner, world.jobId, third.tokenId, { outcome: 'unknown', revoked: false });
    expect((await tokenOf(await askToken(world.runner, world.jobId, github))).expectedHead).toBe(SHA);
  });

  it('lets one of two concurrent requests through and refuses the other as live', async () => {
    const world = await seedTask();
    const github = scriptedGitHub();
    const answers = await Promise.all([
      askToken(world.runner, world.jobId, github),
      askToken(world.runner, world.jobId, github),
    ]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409]);
    expect(github.mints).toHaveLength(1);
  });

  it(`refuses past ${String(JOB_PUSH_TOKENS_PER_HOUR)} tokens an hour with 429 vcs-token-rate and a Retry-After`, async () => {
    const world = await seedTask();
    const github = scriptedGitHub();
    for (let n = 0; n < JOB_PUSH_TOKENS_PER_HOUR; n += 1) {
      const token = await tokenOf(await askToken(world.runner, world.jobId, github));
      // A lost token counts as much as any other.
      const report = n === 0 ? { outcome: 'unknown', revoked: false } : { outcome: 'unused', revoked: true };
      expect((await settle(world.runner, world.jobId, token.tokenId, report)).status).toBe(201);
    }
    const capped = await askToken(world.runner, world.jobId, github);
    expect(capped.status).toBe(429);
    expect(await slugOfProblem(capped)).toBe('vcs-token-rate');
    expect(Number(capped.headers.get('Retry-After'))).toBeGreaterThan(3000);
    expect(github.mints).toHaveLength(JOB_PUSH_TOKENS_PER_HOUR);
  });

  it('revokes and withholds a token minted while the job was cancelled under the request', async () => {
    const world = await seedTask();
    const github = scriptedGitHub({
      beforeMint: async () => {
        await env.DB.prepare(
          `UPDATE jobs SET state = 'cancelled', finished_at = ?2, token_hash = NULL, lease_until = NULL WHERE id = ?1`,
        )
          .bind(world.jobId, new Date().toISOString())
          .run();
      },
    });
    const response = await askToken(world.runner, world.jobId, github);
    expect(response.status).toBe(409);
    expect(await slugOfProblem(response)).toBe('job-finished');
    expect(github.revoked).toEqual([`Bearer ${TOKEN_SENTINEL}1`]);
    expect(await tokenRows(world.jobId)).toEqual([{ status: 'withheld', failure: 'job-ended' }]);
    expect(await withheldAudits(world.jobId)).toEqual([
      expect.objectContaining({ failure: 'job-ended', revoke: 'revoked' }),
    ]);
  });

  it('revokes and withholds a token minted while the project was archived', async () => {
    const world = await seedTask();
    const github = scriptedGitHub({
      beforeMint: async () => {
        await env.DB.prepare(`UPDATE projects SET archived_at = ?2 WHERE slug = ?1`)
          .bind(world.slug, new Date().toISOString())
          .run();
      },
    });
    const response = await askToken(world.runner, world.jobId, github);
    expect(response.status).toBe(409);
    expect(await slugOfProblem(response)).toBe('vcs-token-repository');
    expect(github.revoked).toEqual([`Bearer ${TOKEN_SENTINEL}1`]);
    expect(await tokenRows(world.jobId)).toEqual([{ status: 'withheld', failure: 'job-ended' }]);
  });

  it('revokes and withholds a token minted while the operator stop was set, answering 503 vcs-token-stopped', async () => {
    const world = await seedTask();
    const github = scriptedGitHub({
      beforeMint: async () => {
        await env.DB.prepare(
          `INSERT INTO operator_stops (name, stopped_at, reason) VALUES ('job-push-token', '2026-12-25T10:00:00Z', 'drill')`,
        ).run();
      },
    });
    const response = await askToken(world.runner, world.jobId, github);
    expect(response.status).toBe(503);
    expect(await slugOfProblem(response)).toBe('vcs-token-stopped');
    expect(github.revoked).toEqual([`Bearer ${TOKEN_SENTINEL}1`]);
    expect(await tokenRows(world.jobId)).toEqual([{ status: 'withheld', failure: 'stopped' }]);
    expect(await withheldAudits(world.jobId)).toEqual([
      expect.objectContaining({ failure: 'stopped', revoke: 'revoked' }),
    ]);
  });

  it.each([
    ['leaves the job live', false],
    ['cancels the job, as the owner’s stop does', true],
  ])('revokes and withholds a token minted while a stop of the account %s', async (_case, cancels) => {
    const world = await seedTask();
    const github = scriptedGitHub({
      beforeMint: async () => {
        await (cancels ? stopAccount(OWNER_ACCOUNT_ID)() : openStop());
      },
    });
    const response = await askToken(world.runner, world.jobId, github);
    expect(response.status).toBe(409);
    expect(await slugOfProblem(response)).toBe('vcs-token-account-stopped');
    expect(github.revoked).toEqual([`Bearer ${TOKEN_SENTINEL}1`]);
    expect(await tokenRows(world.jobId)).toEqual([{ status: 'withheld', failure: 'account-stopped' }]);
    expect(await withheldAudits(world.jobId)).toEqual([
      expect.objectContaining({ failure: 'account-stopped', revoke: 'revoked' }),
    ]);
  });

  it('hands out nothing when the account was stopped and resumed while GitHub minted: the stop ended the job', async () => {
    const world = await seedTask();
    const github = scriptedGitHub({
      beforeMint: async () => {
        await stopAccount(OWNER_ACCOUNT_ID)();
        await resumeAccounts();
      },
    });
    const response = await askToken(world.runner, world.jobId, github);
    expect(response.status).toBe(409);
    expect(github.revoked).toEqual([`Bearer ${TOKEN_SENTINEL}1`]);
    expect(await tokenRows(world.jobId)).toEqual([{ status: 'withheld', failure: 'job-ended' }]);
  });

  it('revokes a token whose hand-over could not be recorded', async () => {
    const world = await seedTask();
    const github = scriptedGitHub();
    await env.DB.prepare(
      `CREATE TRIGGER spec_no_issue BEFORE UPDATE ON job_push_tokens BEGIN SELECT RAISE(ABORT, 'spec'); END`,
    ).run();
    try {
      const response = await askToken(world.runner, world.jobId, github);
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain(TOKEN_SENTINEL);
    } finally {
      await env.DB.prepare('DROP TRIGGER spec_no_issue').run();
    }
    expect(github.revoked).toEqual([`Bearer ${TOKEN_SENTINEL}1`]);
    expect(await tokenRows(world.jobId)).toEqual([{ status: 'pending', failure: null }]);
  });

  it('takes the report of a token handed out before the account was stopped', async () => {
    const world = await seedTask();
    const issued = await tokenOf(await askToken(world.runner, world.jobId, scriptedGitHub()));
    await openStop();
    const response = await settle(world.runner, world.jobId, issued.tokenId, {
      outcome: 'unused',
      revoked: true,
    });
    expect(response.status).toBe(201);
  });

  it('records a revoke GitHub refused in the withheld audit row', async () => {
    const world = await seedTask();
    const github = scriptedGitHub({
      revokeStatus: 500,
      beforeMint: async () => {
        await env.DB.prepare(
          `UPDATE jobs SET state = 'cancelled', finished_at = ?2, token_hash = NULL, lease_until = NULL WHERE id = ?1`,
        )
          .bind(world.jobId, new Date().toISOString())
          .run();
      },
    });
    expect((await askToken(world.runner, world.jobId, github)).status).toBe(409);
    expect(await withheldAudits(world.jobId)).toEqual([
      expect.objectContaining({ failure: 'job-ended', revoke: 'failed' }),
    ]);
  });
});

describe('POST /runner/jobs/:id/vcs-token: GitHub refuses', () => {
  it.each([
    ['403', () => json(403, { message: 'Forbidden' }), 502, 'vcs-token-github', 'github-auth'],
    [
      '404',
      () => json(404, { message: 'Not Found' }),
      409,
      'vcs-token-installation-missing',
      'installation-missing',
    ],
    [
      '422 (the app was not granted Contents write)',
      () => json(422, { message: 'The permissions requested are not granted to this installation.' }),
      409,
      'vcs-token-permission-missing',
      'permission-missing',
    ],
    ['500', () => json(500, { message: 'oops' }), 502, 'vcs-token-github', 'github-unavailable'],
    [
      'a timeout',
      () => {
        throw new DOMException('The operation timed out', 'TimeoutError');
      },
      502,
      'vcs-token-github',
      'github-unavailable',
    ],
    [
      'a wider token than asked',
      () =>
        json(201, {
          token: `${TOKEN_SENTINEL}wide`,
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          permissions: { contents: 'write', workflows: 'write' },
          repository_selection: 'selected',
          repositories: [{ id: 1 }],
        }),
      502,
      'vcs-token-github',
      'scope-mismatch',
    ],
  ] as const)(
    'maps %s to a typed problem and settles the row withheld',
    async (_case, mint, status, type, failure) => {
      const world = await seedTask();
      const logs: string[] = [];
      const response = await askToken(world.runner, world.jobId, scriptedGitHub({ mint }), { logs });
      expect(response.status).toBe(status);
      expect(await slugOfProblem(response)).toBe(type);
      expect(await tokenRows(world.jobId)).toEqual([{ status: 'withheld', failure }]);
      expect(await withheldAudits(world.jobId)).toEqual([expect.objectContaining({ failure, revoke: null })]);
      expect(logs.join('\n')).not.toContain(TOKEN_SENTINEL);
      // The job is not blocked by the refused row: the next request asks GitHub again.
      expect((await askToken(world.runner, world.jobId, scriptedGitHub())).status).toBe(201);
    },
  );
});

describe('POST /runner/jobs/:id/vcs-token/:tokenId/settle', () => {
  it('records the push once, replays the same report, and refuses a different one', async () => {
    const world = await seedTask();
    const token = await tokenOf(await askToken(world.runner, world.jobId, scriptedGitHub()));
    const body = { outcome: 'pushed', sha: SHA, revoked: true };
    const first = await settle(world.runner, world.jobId, token.tokenId, body);
    expect(first.status).toBe(201);
    expect(first.headers.get('Cache-Control')).toBe('no-store');
    const dto: unknown = await first.json();
    expect(isJobPushSettlementDto(dto)).toBe(true);
    expect(dto).toMatchObject({
      tokenId: token.tokenId,
      jobId: world.jobId,
      repositoryId: world.repoId,
      branch: token.branch,
      outcome: 'pushed',
      sha: SHA,
      revoked: true,
    });
    const again = await settle(world.runner, world.jobId, token.tokenId, body);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(dto);
    const other = await settle(world.runner, world.jobId, token.tokenId, {
      outcome: 'unused',
      revoked: true,
    });
    expect(other.status).toBe(409);
    expect(await slugOfProblem(other)).toBe('vcs-token-settled');
  });

  it('takes an unknown report once, and no other after it', async () => {
    const world = await seedTask();
    const token = await tokenOf(await askToken(world.runner, world.jobId, scriptedGitHub()));
    const body = { outcome: 'unknown', revoked: false };
    const first = await settle(world.runner, world.jobId, token.tokenId, body);
    expect(first.status).toBe(201);
    const again = await settle(world.runner, world.jobId, token.tokenId, body);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(await first.json());
    const other = await settle(world.runner, world.jobId, token.tokenId, {
      outcome: 'pushed',
      sha: SHA,
      revoked: true,
    });
    expect(other.status).toBe(409);
    expect(await other.json()).toMatchObject({ outcome: 'unknown' });
  });

  it('takes the report after the job finished: the push may end at the edge of the lease', async () => {
    const world = await seedTask();
    const token = await tokenOf(await askToken(world.runner, world.jobId, scriptedGitHub()));
    expect((await finish(world.runner, world.jobId)).status).toBe(200);
    expect(
      (await settle(world.runner, world.jobId, token.tokenId, { outcome: 'pushed', sha: SHA, revoked: true }))
        .status,
    ).toBe(201);
  });

  it('answers another runner, another job and an unknown id as one 404', async () => {
    const world = await seedTask();
    const token = await tokenOf(await askToken(world.runner, world.jobId, scriptedGitHub()));
    const other = await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [world.slug] });
    const body = { outcome: 'unused', revoked: true };
    for (const response of [
      await settle(other, world.jobId, token.tokenId, body),
      await settle(world.runner, '01M6YSNJ000000000000000000', token.tokenId, body),
      await settle(world.runner, world.jobId, '01M6YSNJ000000000000000000', body),
      await settle(world.runner, world.jobId, 'not-an-id', body),
    ]) {
      expect(response.status).toBe(404);
      expect(await slugOfProblem(response)).toBe('vcs-token-not-found');
    }
  });

  it('refuses a report of a token that was never handed out', async () => {
    const world = await seedTask();
    await askToken(world.runner, world.jobId, scriptedGitHub({ mint: () => json(500, { message: 'oops' }) }));
    const row = await env.DB.prepare(`SELECT id FROM job_push_tokens WHERE job_id = ?1`)
      .bind(world.jobId)
      .first<{ id: string }>();
    const response = await settle(world.runner, world.jobId, row?.id ?? '', {
      outcome: 'unused',
      revoked: false,
    });
    expect(response.status).toBe(409);
    expect(await slugOfProblem(response)).toBe('vcs-token-not-issued');
  });

  it.each([
    [{ outcome: 'pushed', revoked: true }, 'sha'],
    [{ outcome: 'pushed', sha: SHA.slice(0, 12), revoked: true }, 'sha'],
    [{ outcome: 'pushed', sha: SHA }, 'revoked'],
    [{ outcome: 'unknown', sha: SHA, revoked: false }, 'sha'],
    [{ outcome: 'unknown', revoked: true }, 'revoked'],
    [{ outcome: 'pushed', sha: SHA, revoked: true, branch: 'main' }, 'body'],
  ])('refuses %j with 422 vcs-token-settle-invalid', async (body, field) => {
    const world = await seedTask();
    const token = await tokenOf(await askToken(world.runner, world.jobId, scriptedGitHub()));
    const response = await settle(world.runner, world.jobId, token.tokenId, body);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ field });
  });
});
