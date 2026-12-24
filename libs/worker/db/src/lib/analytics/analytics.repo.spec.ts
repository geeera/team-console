import { env } from 'cloudflare:test';
import { ANALYTICS_SPRINT_ITEMS_MAX, OWNER_ACCOUNT_ID, ROLE_MODELS } from '@shared/contracts';
import { CONFIG, projectWithRevision } from '../../testing/team-config-kit';
import { seedGitHubProject, seedTrackerItem, seedTrackerProject } from '../../testing/tracker-kit';
import { jobModelOfRecord } from '../team-config/resolved-view';
import { AnalyticsRepo, type AnalyticsWindow } from './analytics.repo';

// #1162: the analytics facts as D1 answers them. The aggregation itself is `@worker/analytics`'s, pure.

const LOADED_AT = '2026-12-03T12:00:00.000Z';
let seeded = 0;

function jobId(): string {
  seeded += 1;
  return `01M6YSNJ0000000000AN${String(seeded).padStart(6, '0')}`;
}

interface Job {
  readonly kind: string;
  readonly role: string;
  readonly createdAt?: string;
  readonly payload?: unknown;
  readonly result?: unknown;
  readonly revision?: number | null;
  readonly parent?: string;
}

async function seedJob(slug: string, job: Job): Promise<string> {
  const createdAt = job.createdAt ?? '2026-12-01T10:00:00.000Z';
  const id = jobId();
  await env.DB.prepare(
    `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, payload, created_at, started_at,
       finished_at, result, team_config_revision, parent_job_id)
     VALUES (?1, ?2, ?3, ?4, ?5, 'owner', 'finished', ?6, ?7, ?7, ?7, ?8, ?9, ?10)`,
  )
    .bind(
      id,
      OWNER_ACCOUNT_ID,
      slug,
      job.kind,
      job.role,
      JSON.stringify(job.payload ?? {}),
      createdAt,
      job.result === undefined ? null : JSON.stringify(job.result),
      job.revision ?? null,
      job.parent ?? null,
    )
    .run();
  return id;
}

async function seedPull(
  slug: string,
  number: number,
  pull: { readonly state: 'open' | 'merged'; readonly mergedAt?: string | null; readonly updatedAt?: string },
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO pull_requests (project_slug, external_id, number, title, head_ref, head_sha, base_ref, state, url,
       updated_at, synced_at, merged_at)
     VALUES (?1, ?2, ?3, 'PR', 'feature/x', ?4, 'dev', ?5, 'https://github.com/o/r/pull/1', ?6, ?6, ?7)`,
  )
    .bind(
      slug,
      `${slug}-${String(number)}`,
      number,
      'a'.repeat(40),
      pull.state,
      pull.updatedAt ?? '2026-12-02T10:00:00.000Z',
      pull.mergedAt ?? null,
    )
    .run();
}

const windowOf = (slugs: readonly string[]): AnalyticsWindow => ({
  slugs,
  from: '2026-11-20T00:00:00.000Z',
  to: '2026-12-04T00:00:00.000Z',
});

describe('AnalyticsRepo.factsOf', () => {
  it('reads the cost the finish recorded: total_cost_usd first, then costUsd, never a non-number', async () => {
    const slug = await seedGitHubProject();
    await seedJob(slug, {
      kind: 'audit',
      role: 'security',
      result: { metrics: { total_cost_usd: 1.5, costUsd: 9 } },
    });
    await seedJob(slug, { kind: 'audit', role: 'security', result: { metrics: { costUsd: 2 } } });
    await seedJob(slug, {
      kind: 'audit',
      role: 'security',
      result: { metrics: { total_cost_usd: 'lots', costUsd: 3 } },
    });
    await seedJob(slug, { kind: 'audit', role: 'security' });
    const facts = await new AnalyticsRepo(env.DB).factsOf(windowOf([slug]), LOADED_AT);
    expect(facts.jobs.map((job) => job.cost).sort()).toEqual([1.5, 2, null, null]);
    expect(facts.loadedAt).toBe(LOADED_AT);
    expect(facts.historyFrom).toBe('2026-12-01T10:00:00.000Z');
  });

  it('ties a review to its PR and a task to its item', async () => {
    const slug = await seedGitHubProject();
    await seedJob(slug, {
      kind: 'review',
      role: 'qa',
      payload: { pr: 12, head_sha: 'a'.repeat(40), role: 'qa' },
    });
    await seedJob(slug, { kind: 'task', role: 'dev', payload: { items: [7, 8] } });
    await seedJob(slug, { kind: 'review', role: 'qa', payload: { pr: 'twelve' } });
    const facts = await new AnalyticsRepo(env.DB).factsOf(windowOf([slug]), LOADED_AT);
    expect(facts.jobs.map((job) => [job.kind, job.prNumber, job.itemNumber])).toEqual(
      expect.arrayContaining([
        ['review', 12, null],
        ['task', null, 7],
        ['review', null, null],
      ]),
    );
  });

  it('reads the PR and head of any kind, and the task a design revision redraws (#1562)', async () => {
    const slug = await seedGitHubProject();
    await seedJob(slug, { kind: 'review', role: 'qa', payload: { pr: 12, head_sha: 'a'.repeat(40) } });
    await seedJob(slug, { kind: 'task', role: 'dev', payload: { items: [7], pr: 12 } });
    await seedJob(slug, { kind: 'design-revision', role: 'ui-designer', payload: { items: [9] } });
    const facts = await new AnalyticsRepo(env.DB).factsOf(windowOf([slug]), LOADED_AT);
    expect(facts.jobs.map((job) => [job.kind, job.pr, job.headSha, job.itemNumber])).toEqual(
      expect.arrayContaining([
        ['review', 12, 'a'.repeat(40), null],
        ['task', 12, null, 7],
        ['design-revision', null, null, 9],
      ]),
    );
  });

  it('derives every job’s model exactly as jobModelOfRecord does', async () => {
    const slug = await projectWithRevision();
    const jobs = [
      { role: 'reviewer', revision: 1 },
      { role: 'pm', revision: 1 },
      { role: 'dev-heavy', revision: 1 },
      { role: 'dev-heavy', revision: null },
      { role: 'architect', revision: 1 },
    ] as const;
    for (const job of jobs) {
      await seedJob(slug, { kind: 'audit', role: job.role, revision: job.revision });
    }
    const facts = await new AnalyticsRepo(env.DB).factsOf(windowOf([slug]), LOADED_AT);
    const expected = await Promise.all(
      jobs.map((job) =>
        jobModelOfRecord(env.DB, { projectSlug: slug, role: job.role, teamConfigRevision: job.revision }),
      ),
    );
    expect(facts.jobs.map((job) => job.model).sort()).toEqual([...expected].sort());
    expect(expected).toContain(ROLE_MODELS['dev-heavy']);
    expect(CONFIG.roles.reviewer.model).toBe('claude-opus-5-5');
  });

  it('reads only the slugs it is given, and only the window', async () => {
    const mine = await seedGitHubProject();
    const theirs = await seedGitHubProject();
    await seedJob(mine, { kind: 'audit', role: 'security' });
    await seedJob(mine, { kind: 'audit', role: 'security', createdAt: '2026-12-05T10:00:00.000Z' });
    await seedJob(theirs, { kind: 'audit', role: 'security' });
    await seedPull(theirs, 3, { state: 'merged', mergedAt: '2026-12-01T10:00:00.000Z' });
    const facts = await new AnalyticsRepo(env.DB).factsOf(windowOf([mine]), LOADED_AT);
    expect(facts.jobs).toHaveLength(1);
    expect(facts.pulls).toEqual([]);
    expect(Object.keys(facts.accessSources)).toEqual([mine]);
  });

  it('reads merged PRs by merged_at, else the mirror’s update, never an open one', async () => {
    const slug = await seedGitHubProject();
    await seedPull(slug, 1, { state: 'merged', mergedAt: '2026-12-01T10:00:00.000Z' });
    await seedPull(slug, 2, { state: 'merged', mergedAt: null, updatedAt: '2026-12-02T09:00:00.000Z' });
    await seedPull(slug, 3, { state: 'open' });
    await seedPull(slug, 4, {
      state: 'merged',
      mergedAt: '2026-10-01T10:00:00.000Z',
      updatedAt: '2026-12-02T09:00:00.000Z',
    });
    const facts = await new AnalyticsRepo(env.DB).factsOf(windowOf([slug]), LOADED_AT);
    expect(facts.pulls.map((pull) => [pull.number, pull.mergedAt])).toEqual(
      expect.arrayContaining([
        [1, '2026-12-01T10:00:00.000Z'],
        [2, '2026-12-02T09:00:00.000Z'],
      ]),
    );
    expect(facts.pulls).toHaveLength(2);
  });

  it('reads a done item with its first move to in-progress, its PR link, and the sprint it ran in', async () => {
    const { slug } = await seedTrackerProject();
    const itemId = await seedTrackerItem(slug, 1, { kind: 'feature' });
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO sprints (project_slug, number, title, title_key, created_at, closed_at, state)
         VALUES (?1, 1, 'Sprint 1', 'sprint 1', '2026-11-24T09:00:00.000Z', NULL, 'open'),
                (?1, 2, 'Sprint 2', 'sprint 2', '2026-11-26T09:00:00.000Z', NULL, 'open')`,
      ).bind(slug),
      env.DB.prepare(
        `UPDATE items SET status = 'approved', approved_at = '2026-11-29T12:00:00.000Z' WHERE id = ?1`,
      ).bind(itemId),
      env.DB.prepare(
        `UPDATE items SET status = 'done', closed_reason = 'done', closed_at = '2026-12-01T16:00:00.000Z',
           sprint_id = (SELECT id FROM sprints WHERE project_slug = ?1 AND number = 1)
         WHERE id = ?2`,
      ).bind(slug, itemId),
      env.DB.prepare(
        `INSERT INTO item_events (item_id, at, actor_kind, actor, kind, before, after) VALUES
           (?1, '2026-11-30T09:00:00.000Z', 'owner', 'owner', 'status', '{"status":"approved"}', '{"status":"in-progress"}'),
           (?1, '2026-11-30T20:00:00.000Z', 'job', 'dev', 'pr-linked', NULL, '{"number":31,"url":"u","headRef":"h"}'),
           (?1, '2026-12-01T09:00:00.000Z', 'owner', 'owner', 'status', '{"status":"qa"}', '{"status":"in-progress"}')`,
      ).bind(itemId),
    ]);
    const second = await seedTrackerItem(slug, 2, { kind: 'bug' });
    await env.DB.prepare(
      `INSERT INTO item_events (item_id, at, actor_kind, actor, kind, before, after)
       VALUES (?1, '2026-11-27T09:00:00.000Z', 'owner', 'owner', 'sprint', '{"sprint":1}', '{"sprint":2}')`,
    )
      .bind(second)
      .run();
    await seedPull(slug, 31, { state: 'merged', mergedAt: '2026-12-01T15:00:00.000Z' });
    const facts = await new AnalyticsRepo(env.DB).factsOf(windowOf([slug]), LOADED_AT);
    expect(facts.items).toEqual([
      expect.objectContaining({
        number: 1,
        kind: 'feature',
        approvedAt: '2026-11-29T12:00:00.000Z',
        startedAt: '2026-11-30T09:00:00.000Z',
        closedAt: '2026-12-01T16:00:00.000Z',
        prNumber: 31,
        linkedAt: '2026-11-30T20:00:00.000Z',
      }),
    ]);
    expect(facts.pulls).toEqual([
      expect.objectContaining({ number: 31, itemNumber: 1, itemKind: 'feature' }),
    ]);
    expect(facts.sprints).toEqual([
      expect.objectContaining({ number: 1, doneKinds: ['feature'], carried: 1 }),
      expect.objectContaining({ number: 2, doneKinds: [], carried: 0 }),
    ]);
  });
});

describe('AnalyticsRepo.factsOf (#1228)', () => {
  const RUN = '01M6YSNJ0000000000RN000001';
  const LAST_RUN = '01M6YSNJ0000000000RN000002';

  it("reads a job's run from its payload, else from its parent step's, never a malformed one", async () => {
    const slug = await seedGitHubProject();
    const step = await seedJob(slug, { kind: 'orchestrate', role: 'orchestrator', payload: { run: RUN } });
    await seedJob(slug, { kind: 'task', role: 'dev', payload: { items: [3], run: RUN } });
    await seedJob(slug, { kind: 'review', role: 'qa', payload: { pr: 9 }, parent: step });
    await seedJob(slug, { kind: 'audit', role: 'security', payload: { run: 'not-a-ulid' } });
    await seedJob(slug, { kind: 'audit', role: 'security' });
    const facts = await new AnalyticsRepo(env.DB).factsOf(windowOf([slug]), LOADED_AT);
    expect(facts.jobs.map((job) => [job.kind, job.runId])).toEqual(
      expect.arrayContaining([
        ['orchestrate', RUN],
        ['task', RUN],
        ['review', RUN],
        ['audit', null],
        ['audit', null],
      ]),
    );
    expect(facts.jobs.every((job) => /^[0-9A-Z]{26}$/.test(job.id))).toBe(true);
  });

  it('reads the run each run view shows: the one on now, else the last', async () => {
    const live = await seedGitHubProject();
    const idle = await seedGitHubProject();
    const never = await seedGitHubProject();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO team_state (project_slug, updated_at, orchestrate_run_id, orchestrate_last_run_id)
         VALUES (?1, ?3, ?4, ?5), (?2, ?3, NULL, ?5)`,
      ).bind(live, idle, LOADED_AT, RUN, LAST_RUN),
    ]);
    const facts = await new AnalyticsRepo(env.DB).factsOf(windowOf([live, idle, never]), LOADED_AT);
    expect(facts.latestRuns).toEqual({ [live]: RUN, [idle]: LAST_RUN });
  });

  it("the peak's limit: each account's entitled concurrency once, fail-closed on a bad override", async () => {
    const one = await seedGitHubProject();
    const two = await seedGitHubProject();
    const repo = new AnalyticsRepo(env.DB);
    const before = await env.DB.prepare('SELECT plan, entitlements FROM accounts WHERE id = ?1')
      .bind(OWNER_ACCOUNT_ID)
      .first<{ plan: string; entitlements: string }>();
    try {
      await env.DB.prepare(`UPDATE accounts SET plan = 'team', entitlements = ?2 WHERE id = ?1`)
        .bind(OWNER_ACCOUNT_ID, '{"max_concurrency":5}')
        .run();
      // Two projects of one account share its five slots.
      expect((await repo.factsOf(windowOf([one, two]), LOADED_AT)).concurrencyLimit).toBe(5);
      await env.DB.prepare(`UPDATE accounts SET entitlements = ?2 WHERE id = ?1`)
        .bind(OWNER_ACCOUNT_ID, '{"max_concurrency":99}')
        .run();
      expect((await repo.factsOf(windowOf([one]), LOADED_AT)).concurrencyLimit).toBe(1);
      expect((await repo.factsOf(windowOf([]), LOADED_AT)).concurrencyLimit).toBeNull();
    } finally {
      await env.DB.prepare('UPDATE accounts SET plan = ?2, entitlements = ?3 WHERE id = ?1')
        .bind(OWNER_ACCOUNT_ID, before?.plan ?? 'free', before?.entitlements ?? '{}')
        .run();
    }
  });

  it("reads a shown sprint's done items even when they closed before the window, with the sprint", async () => {
    const { slug } = await seedTrackerProject();
    const early = await seedTrackerItem(slug, 1, { kind: 'chore' });
    const stray = await seedTrackerItem(slug, 2, { kind: 'bug' });
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO sprints (project_slug, number, title, title_key, created_at, closed_at, state)
         VALUES (?1, 1, 'Sprint 1', 'sprint 1', '2026-11-01T09:00:00.000Z', '2026-11-14T09:00:00.000Z', 'closed')`,
      ).bind(slug),
      env.DB.prepare(
        `UPDATE items SET status = 'done', closed_reason = 'done', closed_at = '2026-11-05T16:00:00.000Z',
           sprint_id = (SELECT id FROM sprints WHERE project_slug = ?1 AND number = 1)
         WHERE id = ?2`,
      ).bind(slug, early),
      env.DB.prepare(
        `UPDATE items SET status = 'done', closed_reason = 'done', closed_at = '2026-11-05T16:00:00.000Z'
         WHERE id = ?1`,
      ).bind(stray),
    ]);
    const facts = await new AnalyticsRepo(env.DB).factsOf(windowOf([slug]), LOADED_AT);
    expect(facts.items.map((item) => [item.number, item.sprint])).toEqual([[1, 1]]);
    expect(facts.sprints).toEqual([expect.objectContaining({ number: 1, doneKinds: ['chore'] })]);
  });
});

describe('AnalyticsRepo.factsOf (#1242)', () => {
  it("caps a shown sprint's done items at its newest ANALYTICS_SPRINT_ITEMS_MAX, still counting them all", async () => {
    const { slug } = await seedTrackerProject();
    const before = ANALYTICS_SPRINT_ITEMS_MAX + 2;
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO sprints (project_slug, number, title, title_key, created_at, closed_at, state)
         VALUES (?1, 1, 'Sprint 1', 'sprint 1', '2026-11-01T09:00:00.000Z', NULL, 'open')`,
      ).bind(slug),
      // Done before the window, one minute apart: item k closed at 2026-11-05 + k minutes.
      env.DB.prepare(
        `WITH RECURSIVE n(k) AS (SELECT 1 UNION ALL SELECT k + 1 FROM n WHERE k < ?2)
         INSERT INTO items (project_slug, number, kind, status, title, created_by_kind, created_by, created_at,
           updated_at, closed_reason, closed_at, sprint_id)
         SELECT ?1, k, 'chore', 'done', 'Item ' || k, 'owner', 'owner', '2026-11-01T10:00:00.000Z',
           '2026-11-01T10:00:00.000Z', 'done', strftime('%Y-%m-%dT%H:%M:%fZ', '2026-11-05T00:00:00Z', '+' || k || ' minutes'),
           (SELECT id FROM sprints WHERE project_slug = ?1 AND number = 1)
         FROM n`,
      ).bind(slug, before),
      // Three more done inside the window: the period's own, read whatever the cap says.
      env.DB.prepare(
        `WITH RECURSIVE n(k) AS (SELECT 1 UNION ALL SELECT k + 1 FROM n WHERE k < 3)
         INSERT INTO items (project_slug, number, kind, status, title, created_by_kind, created_by, created_at,
           updated_at, closed_reason, closed_at, sprint_id)
         SELECT ?1, ?2 + k, 'bug', 'done', 'Item', 'owner', 'owner', '2026-11-01T10:00:00.000Z',
           '2026-11-01T10:00:00.000Z', 'done', strftime('%Y-%m-%dT%H:%M:%fZ', '2026-12-01T00:00:00Z', '+' || k || ' minutes'),
           (SELECT id FROM sprints WHERE project_slug = ?1 AND number = 1)
         FROM n`,
      ).bind(slug, before),
    ]);
    const facts = await new AnalyticsRepo(env.DB).factsOf(windowOf([slug]), LOADED_AT);
    const numbers = facts.items.map((item) => item.number);
    // The sprint's newest done items, the window's three among them; the five oldest are left out.
    expect(numbers).toHaveLength(ANALYTICS_SPRINT_ITEMS_MAX);
    expect(numbers.filter((n) => n <= 5)).toEqual([]);
    expect(numbers).toEqual(expect.arrayContaining([6, before, before + 1, before + 2, before + 3]));
    // The sprint itself still counts every done item.
    expect(facts.sprints[0]?.doneKinds).toHaveLength(before + 3);
  });
});

describe('AnalyticsRepo.sprintOf', () => {
  it('chooses the open sprint, else the latest, else none', async () => {
    const { slug } = await seedTrackerProject();
    const repo = new AnalyticsRepo(env.DB);
    await expect(repo.sprintOf(slug)).resolves.toBeNull();
    await env.DB.prepare(
      `INSERT INTO sprints (project_slug, number, title, title_key, created_at, closed_at, state)
       VALUES (?1, 1, 'One', 'one', '2026-11-01T09:00:00.000Z', '2026-11-14T09:00:00.000Z', 'closed'),
              (?1, 2, 'Two', 'two', '2026-11-15T09:00:00.000Z', '2026-11-28T09:00:00.000Z', 'closed')`,
    )
      .bind(slug)
      .run();
    await expect(repo.sprintOf(slug)).resolves.toMatchObject({ number: 2 });
    await env.DB.prepare(
      `INSERT INTO sprints (project_slug, number, title, title_key, created_at) VALUES (?1, 3, 'Three', 'three', ?2)`,
    )
      .bind(slug, '2026-11-29T09:00:00.000Z')
      .run();
    await expect(repo.sprintOf(slug)).resolves.toEqual({
      number: 3,
      title: 'Three',
      createdAt: '2026-11-29T09:00:00.000Z',
      closedAt: null,
    });
  });
});

describe('AnalyticsRepo.mergedCountsOf (#1299)', () => {
  const counted = {
    monthFrom: '2026-11-04T00:00:00.000Z',
    todayFrom: '2026-12-03T00:00:00.000Z',
    to: '2026-12-04T00:00:00.000Z',
  };

  it('counts merged PRs today and over the month, by the facts read’s merge time', async () => {
    const slug = await seedGitHubProject();
    await seedJob(slug, { kind: 'audit', role: 'security' });
    await seedPull(slug, 1, { state: 'merged', mergedAt: '2026-12-03T08:00:00.000Z' });
    // No merged_at: the mirror's update stands in, as in the facts read.
    await seedPull(slug, 2, { state: 'merged', mergedAt: null, updatedAt: '2026-12-03T09:00:00.000Z' });
    await seedPull(slug, 3, { state: 'merged', mergedAt: '2026-11-20T10:00:00.000Z' });
    await seedPull(slug, 4, { state: 'open', updatedAt: '2026-12-03T09:00:00.000Z' });
    // The window's edges: the month's first instant counts, its end does not.
    await seedPull(slug, 5, { state: 'merged', mergedAt: counted.monthFrom });
    await seedPull(slug, 6, { state: 'merged', mergedAt: counted.to });
    await seedPull(slug, 7, { state: 'merged', mergedAt: '2026-11-03T23:59:59.999Z' });

    const counts = await new AnalyticsRepo(env.DB).mergedCountsOf({ slugs: [slug], ...counted });
    expect(counts).toEqual({ today: 2, month: 4, historyFrom: '2026-12-01T10:00:00.000Z' });

    // The facts read of the same window holds exactly those PRs.
    const facts = await new AnalyticsRepo(env.DB).factsOf(
      { slugs: [slug], from: counted.monthFrom, to: counted.to },
      LOADED_AT,
    );
    expect(facts.pulls).toHaveLength(counts.month);
    expect(facts.pulls.filter((pull) => pull.mergedAt >= counted.todayFrom)).toHaveLength(counts.today);
  });

  it('reads only the slugs it is given', async () => {
    const mine = await seedGitHubProject();
    const theirs = await seedGitHubProject();
    await seedJob(theirs, { kind: 'audit', role: 'security' });
    await seedPull(theirs, 1, { state: 'merged', mergedAt: '2026-12-03T08:00:00.000Z' });
    const counts = await new AnalyticsRepo(env.DB).mergedCountsOf({ slugs: [mine], ...counted });
    expect(counts).toEqual({ today: 0, month: 0, historyFrom: null });
  });

  it('answers zeros and no history for an empty scope', async () => {
    const counts = await new AnalyticsRepo(env.DB).mergedCountsOf({ slugs: [], ...counted });
    expect(counts).toEqual({ today: 0, month: 0, historyFrom: null });
  });
});
