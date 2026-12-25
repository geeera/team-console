import { env } from 'cloudflare:test';
import {
  ANALYTICS_SPRINT_ITEMS_MAX,
  isAnalyticsDto,
  isAnalyticsItemsDto,
  type AnalyticsDto,
  type AnalyticsItemsDto,
} from '@shared/contracts';
import { ANALYTICS_QUERY_BUDGET, ItemsRepo } from '@worker/db';
import { ApiGitHub } from '../github';
import { json, stubGitHub } from '../testing/github-kit';
import {
  seedAccount,
  seedAccountProject,
  seedMembership,
  seedSession,
  seedSessionUser,
  seedUser,
  sendAsSession,
  type SeededAccount,
  type SessionUser,
} from '../testing/session-kit';
import { setProjectAccessSource } from '../testing/runner-kit';
import { send, slugOf } from '../testing/tracker-kit';
import { VERDICT_PR, seedReviewWorld, signedSubmission, submitVerdict } from '../testing/verdict-kit';

// #1162 (#783 S2): the analytics read model through the whole app on local D1.

const NOW = Date.parse('2026-12-03T12:00:00.000Z');
const clock = (now = NOW): ApiGitHub =>
  new ApiGitHub({ now: () => now, fetch: stubGitHub(() => json(404, { message: 'Not Found' })).fetch });

let seeded = 0;
const ulid = (prefix: string): string => {
  seeded += 1;
  return `01M6YSNJ0000000000${prefix}${String(seeded).padStart(6, '0')}`.slice(0, 26);
};

async function seedRunner(accountId: string, name: string): Promise<string> {
  const id = ulid('AR');
  await env.DB.prepare(
    `INSERT INTO runners (id, account_id, name, public_key_jwk, isolation, version, enrolled_at)
     VALUES (?1, ?2, ?3, ?4, 'user', '0.1.0', '2026-09-01T00:00:00.000Z')`,
  )
    .bind(id, accountId, name, JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'x'.repeat(43) }))
    .run();
  return id;
}

interface SeedJob {
  readonly kind: 'task' | 'review' | 'orchestrate';
  readonly role: string;
  readonly createdAt: string;
  readonly minutes?: number;
  readonly cost?: number;
  readonly payload?: Record<string, unknown>;
  readonly runnerId?: string | null;
}

function jobStatement(accountId: string, slug: string, job: SeedJob): D1PreparedStatement {
  const created = Date.parse(job.createdAt);
  const started = new Date(created + 5 * 60_000).toISOString();
  const finished = new Date(created + (5 + (job.minutes ?? 30)) * 60_000).toISOString();
  return env.DB.prepare(
    `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, payload, created_at, claimed_at,
       started_at, finished_at, runner_id, result)
     VALUES (?1, ?2, ?3, ?4, ?5, 'owner', 'finished', ?6, ?7, ?8, ?8, ?9, ?10, ?11)`,
  ).bind(
    ulid('AJ'),
    accountId,
    slug,
    job.kind,
    job.role,
    JSON.stringify(job.payload ?? {}),
    job.createdAt,
    started,
    finished,
    job.runnerId ?? null,
    JSON.stringify({ summary: 'done', metrics: { total_cost_usd: job.cost ?? 0 }, acted: true }),
  );
}

function mergedPullStatement(
  slug: string,
  number: number,
  mergedAt: string,
  openedAt: string,
): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO pull_requests (project_slug, external_id, number, title, head_ref, head_sha, base_ref, state, url,
       updated_at, synced_at, opened_at, merged_at)
     VALUES (?1, ?2, ?3, ?4, 'feature/x', ?5, 'dev', 'merged', ?6, ?7, ?7, ?8, ?7)`,
  ).bind(
    slug,
    `${slug}-${String(number)}`,
    number,
    `PR ${String(number)}`,
    'a'.repeat(40),
    `https://github.com/acme/${slug}/pull/${String(number)}`,
    mergedAt,
    openedAt,
  );
}

/** The run the world's review ran in; the project's run view shows it as its last run (#1228). */
const RUN = '01M6YSNJ0000000000RN000001';

interface World {
  readonly owner: SessionUser;
  readonly member: { readonly cookie: string };
  readonly slug: string;
  readonly runnerName: string;
}

/** An account with an owner and a member, one console project, a runner and a week of work. */
async function world(): Promise<World> {
  const owner = await seedSessionUser('owner');
  const memberId = await seedUser('member');
  await seedMembership(owner.account.id, memberId, 'member');
  const member = { cookie: await seedSession(memberId) };
  const { slug } = await seedAccountProject(owner.account, { tracker: 'console' });
  const runnerName = `mac-${crypto.randomUUID().slice(0, 6)}`;
  const runnerId = await seedRunner(owner.account.id, runnerName);
  await env.DB.batch([
    jobStatement(owner.account.id, slug, {
      kind: 'review',
      role: 'qa',
      createdAt: '2026-12-01T10:00:00.000Z',
      cost: 1.25,
      payload: { pr: 31, head_sha: 'a'.repeat(40), role: 'qa', run: RUN },
      runnerId,
    }),
    jobStatement(owner.account.id, slug, {
      kind: 'orchestrate',
      role: 'orchestrator',
      createdAt: '2026-12-02T09:00:00.000Z',
      cost: 2,
      runnerId,
    }),
    mergedPullStatement(slug, 31, '2026-12-01T15:00:00.000Z', '2026-11-30T20:00:00.000Z'),
    env.DB.prepare(
      `INSERT INTO team_state (project_slug, updated_at, orchestrate_last_run_id) VALUES (?1, ?2, ?3)`,
    ).bind(slug, '2026-12-02T10:00:00.000Z', RUN),
  ]);
  return { owner, member, slug, runnerName };
}

async function analyticsAs(user: { readonly cookie: string }, query: string): Promise<Response> {
  return sendAsSession(user, 'GET', `/api/v1/analytics${query}`, undefined, { github: clock() });
}

async function dtoAs(user: { readonly cookie: string }, query: string): Promise<AnalyticsDto> {
  const response = await analyticsAs(user, query);
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  const body: unknown = await response.json();
  expect(isAnalyticsDto(body)).toBe(true);
  return body as AnalyticsDto;
}

describe('GET /api/v1/analytics', () => {
  it('reads a project for its owner: money, runner names, the merged PR', async () => {
    const { owner, slug, runnerName } = await world();
    const dto = await dtoAs(owner, `?project=${slug}&range=7d&tz=Europe/Kyiv`);
    expect(dto.scope).toEqual({ project: slug });
    expect(dto.timezone).toBe('Europe/Kyiv');
    expect(dto.costVisible).toBe(true);
    expect(dto.kpis.spend?.value).toBe(3.25);
    expect(dto.kpis.merged.value).toBe(1);
    expect(dto.cost?.sharedUsd).toBe(2);
    expect(dto.cost?.topItems.map((row) => [row.key, row.cost])).toEqual([['#31', 1.25]]);
    expect(dto.capacity.runners.map((runner) => runner.name)).toEqual([runnerName]);
    expect(dto.delivery).not.toBeNull();
    // A new account is on the free plan: one job at a time (#1228).
    expect(dto.capacity.limit).toBe(1);
    expect(dto.cost?.topItems[0]?.run).toEqual({ id: RUN, isLatest: true });
  });

  it('never gives a member money or runner names (decided on the Worker)', async () => {
    const { member, slug, runnerName } = await world();
    const response = await analyticsAs(member, `?project=${slug}&range=7d`);
    expect(response.status).toBe(200);
    const text = await response.text();
    const dto = JSON.parse(text) as AnalyticsDto;
    expect(isAnalyticsDto(dto)).toBe(true);
    expect(dto.costVisible).toBe(false);
    expect(dto.kpis.spend).toBeNull();
    expect(dto.cost).toBeNull();
    expect(dto.capacity.runners).toHaveLength(1);
    expect(dto.capacity.runners.every((runner) => runner.name === null)).toBe(true);
    expect(text).not.toContain(runnerName);
    expect(text).not.toMatch(
      /"(byModel|byProject|costPerItem|topItems|sharedUsd|byStage|missingJobs|partialPrs)"/,
    );
    // The same numbers otherwise: what was merged is not money, nor how many jobs the plan runs at once.
    expect(dto.kpis.merged.value).toBe(1);
    expect(dto.capacity.limit).toBe(1);
  });

  it('answers another account’s slug exactly like a missing one', async () => {
    const { slug } = await world();
    const stranger = await seedSessionUser('owner');
    const foreign = await analyticsAs(stranger, `?project=${slug}`);
    const missing = await analyticsAs(stranger, '?project=zz-no-such-project');
    expect(foreign.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(await slugOf(foreign)).toBe('project-not-found');
    const { instance: _foreign, ...foreignBody } = (await foreign.json()) as Record<string, unknown>;
    const { instance: _missing, ...missingBody } = (await missing.json()) as Record<string, unknown>;
    expect(foreignBody).toEqual(missingBody);
    const items = await sendAsSession(
      stranger,
      'GET',
      `/api/v1/analytics/items?project=${slug}&metric=merged`,
      undefined,
      {
        github: clock(),
      },
    );
    expect(items.status).toBe(404);
  });

  it('reads every project the caller sees without `project`, never another account’s', async () => {
    const { owner, slug } = await world();
    const second = await seedAccountProject(owner.account);
    const stranger = await world();
    const dto = await dtoAs(owner, '?range=30d');
    expect(dto.scope.project).toBeNull();
    expect(dto.projects.map((project) => project.slug).sort()).toEqual([slug, second.slug].sort());
    expect(JSON.stringify(dto)).not.toContain(stranger.slug);
    expect(dto.projects.find((project) => project.slug === second.slug)?.tracker).toBe('github');
  });

  it('keeps a one-project read and the all-projects read of the same scope apart in the cache', async () => {
    const owner = await seedSessionUser('owner');
    const { slug } = await seedAccountProject(owner.account, { tracker: 'console' });
    const github = clock();
    const one = await sendAsSession(owner, 'GET', `/api/v1/analytics?project=${slug}`, undefined, { github });
    const all = await sendAsSession(owner, 'GET', '/api/v1/analytics', undefined, { github });
    expect(((await one.json()) as AnalyticsDto).scope.project).toBe(slug);
    expect(((await all.json()) as AnalyticsDto).scope.project).toBeNull();
  });

  it('withholds money from a caller who is only a member of one project of the scope', async () => {
    const { owner } = await world();
    const elsewhere: SeededAccount = await seedAccount();
    await seedAccountProject(elsewhere);
    await seedMembership(elsewhere.id, owner.userId, 'member');
    const dto = await dtoAs(owner, '?range=7d');
    expect(dto.projects).toHaveLength(2);
    expect(dto.costVisible).toBe(false);
    expect(dto.cost).toBeNull();
  });

  it('labels subscription money per project and says when totals mix both', async () => {
    const { owner, slug } = await world();
    const second = await seedAccountProject(owner.account);
    await setProjectAccessSource(slug, 'api_key', owner);
    const dto = await dtoAs(owner, '?range=7d');
    expect(dto.projects.find((project) => project.slug === second.slug)?.accessSource).toBe('subscription');
    expect(dto.projects.find((project) => project.slug === slug)?.accessSource).toBe('api_key');
    expect(dto.accessSources).toBe('mixed');
  });

  it('reads a GitHub-tracker project: no delivery, quality and spend present', async () => {
    const owner = await seedSessionUser('owner');
    const { slug } = await seedAccountProject(owner.account);
    const dto = await dtoAs(owner, `?project=${slug}`);
    expect(dto.delivery).toBeNull();
    expect(dto.kpis.leadTimeHours).toBeNull();
    expect(dto.quality.rounds).toEqual([0, 0, 0, 0]);
    expect(dto.kpis.spend).not.toBeNull();
  });

  it('reads a sprint of the project, and refuses one the project does not have', async () => {
    const { owner, slug } = await world();
    const none = await analyticsAs(owner, `?project=${slug}&range=sprint`);
    expect(none.status).toBe(422);
    expect(await slugOf(none)).toBe('analytics-invalid');
    expect(await none.json()).toMatchObject({ field: 'range' });
    await env.DB.prepare(
      `INSERT INTO sprints (project_slug, number, title, title_key, created_at) VALUES (?1, 3, 'Sprint 3', 'sprint 3', ?2)`,
    )
      .bind(slug, '2026-11-26T09:00:00.000Z')
      .run();
    const dto = await dtoAs(owner, `?project=${slug}&range=sprint&tz=UTC`);
    expect(dto.period.sprint).toEqual({ number: 3, title: 'Sprint 3' });
    expect(dto.buckets).toHaveLength(8);
    expect(dto.delivery?.sprints.map((sprint) => [sprint.number, sprint.isCurrent])).toEqual([[3, true]]);
  });

  it.each([
    ['?range=1y', 'range'],
    ['?range=sprint', 'range'],
    ['?tz=Mars/Olympus', 'tz'],
    ['?tz=', 'tz'],
    ['?tz=Europe%2F..%2Fetc', 'tz'],
    ['?project=Not_A_Slug', 'project'],
  ])('refuses %s with 422 analytics-invalid on `%s`, never a default', async (query, field) => {
    const owner = await seedSessionUser('owner');
    const response = await analyticsAs(owner, query);
    expect(response.status).toBe(422);
    expect(await slugOf(response)).toBe('analytics-invalid');
    expect(await response.json()).toMatchObject({ field });
  });

  it('reads verdicts: rework and first-pass QA of a merged PR', async () => {
    const world = await seedReviewWorld({ role: 'qa' });
    const submitted = await submitVerdict(
      world,
      await signedSubmission(world, {
        verdict: 'changes-requested',
        body: 'QA: CHANGES REQUESTED\n\nOne criterion fails.',
      }),
    );
    expect(submitted.status).toBe(201);
    await env.DB.prepare(
      `UPDATE pull_requests SET state = 'merged', merged_at = ?3, updated_at = ?3 WHERE project_slug = ?1 AND number = ?2`,
    )
      .bind(world.project.slug, VERDICT_PR, new Date().toISOString())
      .run();
    const response = await send('GET', `/api/v1/analytics?project=${world.project.slug}&range=7d`);
    expect(response.status).toBe(200);
    const dto = (await response.json()) as AnalyticsDto;
    expect(dto.kpis.rework.value).toBe(1);
    expect(dto.quality.reworkByRole.qa).toBe(1);
    expect(dto.quality.firstPassQa.value).toBe(0);
    expect(dto.quality.rounds).toEqual([0, 1, 0, 0]);
    expect(dto.kpis.merged.value).toBe(1);
  });
});

describe('GET /api/v1/analytics/items', () => {
  async function itemsAs(user: { readonly cookie: string }, query: string): Promise<Response> {
    return sendAsSession(user, 'GET', `/api/v1/analytics/items${query}`, undefined, { github: clock() });
  }

  it('lists the rows behind a number, with cost for the owner', async () => {
    const { owner, slug } = await world();
    const response = await itemsAs(owner, `?project=${slug}&range=7d&tz=UTC&metric=merged&bucket=4`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as AnalyticsItemsDto;
    expect(isAnalyticsItemsDto(body)).toBe(true);
    expect(body.rows.map((row) => [row.key, row.cost])).toEqual([['#31', 1.25]]);
    expect(body.next).toBeNull();
  });

  it('gives a member the rows without cost, and refuses the list by cost', async () => {
    const { member, slug } = await world();
    const merged = await itemsAs(member, `?project=${slug}&metric=merged`);
    expect(merged.status).toBe(200);
    const body = (await merged.json()) as AnalyticsItemsDto;
    expect(body.costVisible).toBe(false);
    expect(body.rows.every((row) => row.cost === null)).toBe(true);
    const byCost = await itemsAs(member, `?project=${slug}&metric=cost`);
    expect(byCost.status).toBe(403);
    expect(await slugOf(byCost)).toBe('account-owner-only');
  });

  it('links each row to the run that built it (#1228)', async () => {
    const { member, slug } = await world();
    const body = (await (
      await itemsAs(member, `?project=${slug}&range=7d&metric=merged`)
    ).json()) as AnalyticsItemsDto;
    expect(body.rows.map((row) => [row.key, row.run])).toEqual([['#31', { id: RUN, isLatest: true }]]);
  });

  it('lists the jobs that left the queue: cost and run for the owner (#1228)', async () => {
    const { owner, slug, runnerName } = await world();
    const response = await itemsAs(owner, `?project=${slug}&range=7d&tz=UTC&metric=jobs`);
    expect(response.status).toBe(200);
    const text = await response.text();
    const body = JSON.parse(text) as AnalyticsItemsDto;
    expect(isAnalyticsItemsDto(body)).toBe(true);
    expect(
      body.rows.map((row) => [row.kind, row.key, row.job?.role, row.job?.queueMinutes, row.cost]),
    ).toEqual([
      // The same wait: the newer first.
      ['job', '', 'orchestrator', 5, 2],
      ['job', '#31', 'qa', 5, 1.25],
    ]);
    expect(body.rows.map((row) => row.run)).toEqual([null, { id: RUN, isLatest: true }]);
    // Rows name the work, never the runner it ran on: that stays in the owner's capacity card.
    expect(text).not.toContain(runnerName);
    const bucket = (await (
      await itemsAs(owner, `?project=${slug}&range=7d&tz=UTC&metric=jobs&bucket=5`)
    ).json()) as AnalyticsItemsDto;
    expect(bucket.rows.map((row) => row.job?.role)).toEqual(['orchestrator']);
  });

  it('gives a member the same jobs without money or runner names (#1228)', async () => {
    const { member, slug, runnerName } = await world();
    const response = await itemsAs(member, `?project=${slug}&range=7d&metric=jobs`);
    expect(response.status).toBe(200);
    const text = await response.text();
    const body = JSON.parse(text) as AnalyticsItemsDto;
    expect(body.costVisible).toBe(false);
    expect(body.rows).toHaveLength(2);
    expect(body.rows.every((row) => row.cost === null)).toBe(true);
    expect(text).not.toContain(runnerName);
    expect(text).not.toMatch(/"cost":[0-9]/);
  });

  it("lists a sprint's done items, and refuses a sprint the analytics do not show (#1228)", async () => {
    const { owner, member, slug } = await world();
    await env.DB.prepare(
      `INSERT INTO sprints (project_slug, number, title, title_key, created_at, closed_at, state)
       VALUES (?1, 2, 'Sprint 2', 'sprint 2', '2026-10-01T09:00:00.000Z', '2026-10-14T09:00:00.000Z', 'closed')`,
    )
      .bind(slug)
      .run();
    await new ItemsRepo(env.DB).create(
      slug,
      {
        number: 5,
        kind: 'chore',
        status: 'proposed',
        severity: null,
        tier: null,
        sprint: null,
        title: 'Early chore',
        body: '',
        flags: [],
      },
      { kind: 'owner', name: 'owner', jobId: null },
      '2026-10-01T10:00:00.000Z',
    );
    await env.DB.prepare(
      `UPDATE items SET status = 'done', closed_reason = 'done', closed_at = '2026-10-03T10:00:00.000Z',
         sprint_id = (SELECT id FROM sprints WHERE project_slug = ?1 AND number = 2)
       WHERE project_slug = ?1 AND number = 5`,
    )
      .bind(slug)
      .run();
    for (const user of [owner, member]) {
      const response = await itemsAs(user, `?project=${slug}&range=7d&metric=lead-time&sprint=2`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as AnalyticsItemsDto;
      expect(body.sprint).toBe(2);
      expect(body.rows.map((row) => [row.kind, row.title])).toEqual([['item', 'Early chore']]);
    }
    const missing = await itemsAs(owner, `?project=${slug}&range=7d&metric=lead-time&sprint=9`);
    expect(missing.status).toBe(422);
    expect(await missing.json()).toMatchObject({ field: 'sprint' });
  });

  it('lists the jobs that ended one way, for the owner and a member without money (#1242)', async () => {
    const { owner, member, slug, runnerName } = await world();
    const query = `?project=${slug}&range=7d&tz=UTC&metric=outcomes&outcome=finished`;
    const asOwner = (await (await itemsAs(owner, query)).json()) as AnalyticsItemsDto;
    expect(isAnalyticsItemsDto(asOwner)).toBe(true);
    expect(asOwner.outcome).toBe('finished');
    // Newest end first: the orchestrator ended on 2 December, the review on 1 December.
    expect(asOwner.rows.map((row) => [row.job?.role, row.cost])).toEqual([
      ['orchestrator', 2],
      ['qa', 1.25],
    ]);
    const response = await itemsAs(member, query);
    expect(response.status).toBe(200);
    const text = await response.text();
    const asMember = JSON.parse(text) as AnalyticsItemsDto;
    expect(asMember.rows.map((row) => [row.job?.role, row.cost])).toEqual([
      ['orchestrator', null],
      ['qa', null],
    ]);
    expect(text).not.toContain(runnerName);
    const failed = (await (
      await itemsAs(owner, `?project=${slug}&range=7d&metric=outcomes&outcome=failed`)
    ).json()) as AnalyticsItemsDto;
    expect(failed.rows).toEqual([]);
  });

  it("lists the jobs of one cell of a runner's load strip, and refuses a runner it does not show (#1242)", async () => {
    const { owner, member, slug, runnerName } = await world();
    // The review ran Tuesday 1 December 10:05–10:35 UTC: Tuesday is day 1, Monday first.
    for (const user of [owner, member]) {
      const response = await itemsAs(
        user,
        `?project=${slug}&range=7d&tz=UTC&metric=load&runner=r1&day=1&hour=10`,
      );
      expect(response.status).toBe(200);
      const text = await response.text();
      const body = JSON.parse(text) as AnalyticsItemsDto;
      expect(isAnalyticsItemsDto(body)).toBe(true);
      expect(body.slot).toEqual({ runner: 'r1', day: 1, hour: 10 });
      expect(body.rows.map((row) => [row.key, row.job?.role])).toEqual([['#31', 'qa']]);
      expect(text).not.toContain(runnerName);
    }
    const unknown = await itemsAs(owner, `?project=${slug}&range=7d&metric=load&runner=r2&day=1&hour=10`);
    expect(unknown.status).toBe(422);
    expect(await unknown.json()).toMatchObject({ field: 'runner' });
  });

  it("says when a sprint's done items outgrow the capped read (#1242)", async () => {
    const { owner, slug } = await world();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO sprints (project_slug, number, title, title_key, created_at, closed_at, state)
         VALUES (?1, 3, 'Sprint 3', 'sprint 3', '2026-10-01T09:00:00.000Z', '2026-10-14T09:00:00.000Z', 'closed')`,
      ).bind(slug),
      env.DB.prepare(
        `WITH RECURSIVE n(k) AS (SELECT 1 UNION ALL SELECT k + 1 FROM n WHERE k < ?2)
         INSERT INTO items (project_slug, number, kind, status, title, created_by_kind, created_by, created_at,
           updated_at, closed_reason, closed_at, sprint_id)
         SELECT ?1, 100 + k, 'chore', 'done', 'Chore ' || k, 'owner', 'owner', '2026-10-01T10:00:00.000Z',
           '2026-10-01T10:00:00.000Z', 'done', strftime('%Y-%m-%dT%H:%M:%fZ', '2026-10-02T00:00:00Z', '+' || k || ' minutes'),
           (SELECT id FROM sprints WHERE project_slug = ?1 AND number = 3)
         FROM n`,
      ).bind(slug, ANALYTICS_SPRINT_ITEMS_MAX + 1),
    ]);
    const body = (await (
      await itemsAs(owner, `?project=${slug}&range=7d&metric=lead-time&sprint=3`)
    ).json()) as AnalyticsItemsDto;
    expect(body.truncated).toBe(true);
    expect(body.rows).toHaveLength(50);
    const sprints = (await dtoAs(owner, `?project=${slug}&range=7d`)).delivery?.sprints ?? [];
    expect(sprints.find((sprint) => sprint.number === 3)?.done).toBe(ANALYTICS_SPRINT_ITEMS_MAX + 1);
  });

  it('refuses a sprint on the account scope, where a number names no one sprint', async () => {
    const { owner } = await world();
    const response = await itemsAs(owner, '?range=7d&metric=lead-time&sprint=2');
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ field: 'sprint' });
  });

  it.each([
    ['', 'metric'],
    ['&metric=money', 'metric'],
    ['&metric=merged&bucket=7', 'bucket'],
    ['&metric=merged&bucket=-1', 'bucket'],
    ['&metric=merged&limit=0', 'limit'],
    ['&metric=merged&limit=51', 'limit'],
    ['&metric=merged&after=x', 'after'],
    ['&metric=jobs&sprint=1', 'sprint'],
    ['&metric=lead-time&sprint=1&bucket=0', 'sprint'],
    ['&metric=lead-time&sprint=x', 'sprint'],
    ['&metric=outcomes', 'outcome'],
    ['&metric=outcomes&outcome=done', 'outcome'],
    ['&metric=merged&outcome=failed', 'outcome'],
    ['&metric=load&day=0&hour=0', 'runner'],
    ['&metric=load&runner=r1&day=7&hour=0', 'day'],
    ['&metric=load&runner=r1&day=0&hour=24', 'hour'],
    ['&metric=load&runner=r1&day=0&hour=0&bucket=0', 'bucket'],
  ])('refuses `%s` with 422 on `%s`', async (query, field) => {
    const { owner, slug } = await world();
    const response = await itemsAs(owner, `?project=${slug}&range=7d${query}`);
    expect(response.status).toBe(422);
    expect(await slugOf(response)).toBe('analytics-invalid');
    expect(await response.json()).toMatchObject({ field });
  });
});

describe('the read budget', () => {
  // #1162 acceptance: a seeded 90-day account (3 projects, ~250 PRs, ~3000 jobs). The budget named in the PR: one D1
  // batch of ANALYTICS_QUERY_BUDGET statements and a cold read under 1.5 s on local workerd; a warm one is the cached
  // DTO.
  const COLD_READ_MS = 1500;

  it('reads a busy 90-day account within the budget', async () => {
    const owner = await seedSessionUser('owner');
    const runnerId = await seedRunner(owner.account.id, 'busy');
    const slugs = await Promise.all(
      [0, 1, 2].map(async () => (await seedAccountProject(owner.account, { tracker: 'console' })).slug),
    );
    const roles = ['dev', 'qa', 'reviewer', 'orchestrator', 'pm'] as const;
    const statements: D1PreparedStatement[] = [];
    for (let n = 0; n < 3000; n += 1) {
      const slug = slugs[n % 3] ?? '';
      const role = roles[n % roles.length] ?? 'dev';
      const createdAt = new Date(NOW - ((n * 41) % (90 * 24 * 60)) * 60_000 - 3_600_000).toISOString();
      statements.push(
        jobStatement(owner.account.id, slug, {
          kind: role === 'dev' ? 'task' : role === 'qa' || role === 'reviewer' ? 'review' : 'orchestrate',
          role,
          createdAt,
          minutes: 5 + (n % 60),
          cost: (n % 17) / 10,
          payload:
            role === 'dev'
              ? { items: [1 + (n % 250)] }
              : role === 'orchestrator' || role === 'pm'
                ? {}
                : { pr: 1 + (n % 250) },
          runnerId,
        }),
      );
    }
    for (let n = 1; n <= 250; n += 1) {
      const mergedAt = new Date(NOW - ((n * 523) % (90 * 24 * 60)) * 60_000 - 7_200_000).toISOString();
      statements.push(
        mergedPullStatement(
          slugs[n % 3] ?? '',
          n,
          mergedAt,
          new Date(Date.parse(mergedAt) - 86_400_000).toISOString(),
        ),
      );
    }
    for (let start = 0; start < statements.length; start += 500) {
      await env.DB.batch(statements.slice(start, start + 500));
    }

    const github = clock();
    const started = performance.now();
    const cold = await sendAsSession(owner, 'GET', '/api/v1/analytics?range=90d&tz=Europe/Kyiv', undefined, {
      github,
    });
    const coldMs = performance.now() - started;
    expect(cold.status).toBe(200);
    const dto = (await cold.json()) as AnalyticsDto;
    expect(isAnalyticsDto(dto)).toBe(true);
    expect(dto.kpis.merged.value).toBeGreaterThan(200);
    expect(dto.capacity.runners[0]?.name).toBe('busy');
    expect(coldMs).toBeLessThan(COLD_READ_MS);

    const warmStarted = performance.now();
    const warm = await sendAsSession(owner, 'GET', '/api/v1/analytics?range=90d&tz=Europe/Kyiv', undefined, {
      github,
    });
    expect(warm.status).toBe(200);
    expect(performance.now() - warmStarted).toBeLessThan(coldMs);
    expect(await warm.json()).toEqual(dto);

    // The drill-down reads its rows fresh (one batch) rather than keeping every row in the isolate.
    const drillStarted = performance.now();
    const drill = await sendAsSession(
      owner,
      'GET',
      '/api/v1/analytics/items?range=90d&tz=Europe/Kyiv&metric=cost',
      undefined,
      { github },
    );
    expect(drill.status).toBe(200);
    expect(performance.now() - drillStarted).toBeLessThan(COLD_READ_MS);
    expect(ANALYTICS_QUERY_BUDGET).toBe(9);
  });
});
