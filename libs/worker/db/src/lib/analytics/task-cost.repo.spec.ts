import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID, TEAM_CONFIG_SCHEMA } from '@shared/contracts';
import { seedTrackerItem, seedTrackerProject } from '../../testing/tracker-kit';
import { TeamConfigRepo } from '../team-config/team-config.repo';
import { TaskCostRepo } from './task-cost.repo';

// #1562: every job of a task or of a sprint's tasks, as the cost breakdown reads it.

let seeded = 0;

interface Job {
  readonly kind: string;
  readonly role: string;
  readonly payload: Record<string, unknown>;
  readonly result?: string | null;
  readonly startedAt?: string | null;
}

async function seedJob(slug: string, job: Job): Promise<string> {
  seeded += 1;
  const id = `01M6YSNJ0000000000TC${String(seeded).padStart(6, '0')}`;
  await env.DB.prepare(
    `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, payload, created_at, started_at,
       finished_at, result)
     VALUES (?1, ?2, ?3, ?4, ?5, 'owner', 'finished', ?6, '2026-12-01T10:00:00.000Z', ?7, '2026-12-01T11:00:00.000Z', ?8)`,
  )
    .bind(
      id,
      OWNER_ACCOUNT_ID,
      slug,
      job.kind,
      job.role,
      JSON.stringify(job.payload),
      job.startedAt === undefined ? '2026-12-01T10:00:00.000Z' : job.startedAt,
      job.result ?? null,
    )
    .run();
  return id;
}

async function linkPull(itemId: number, pr: number): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO item_events (item_id, at, actor_kind, actor, kind, before, after)
     VALUES (?1, '2026-12-01T10:30:00.000Z', 'job', 'dev', 'pr-linked', NULL, ?2)`,
  )
    .bind(itemId, JSON.stringify({ number: pr, url: 'u', headRef: 'h' }))
    .run();
}

const metrics = (values: Record<string, unknown>): string => JSON.stringify({ metrics: values });

describe('TaskCostRepo.factsOf', () => {
  it('reads a task’s own jobs and the checks of every pull request linked to it', async () => {
    const { slug } = await seedTrackerProject();
    const other = await seedTrackerProject();
    const itemId = await seedTrackerItem(slug, 7, { kind: 'feature' });
    await linkPull(itemId, 41);
    await linkPull(itemId, 42);
    const ids = [
      await seedJob(slug, { kind: 'task', role: 'dev', payload: { items: [7] } }),
      await seedJob(slug, { kind: 'task', role: 'dev', payload: { items: [7], pr: 41 } }),
      await seedJob(slug, { kind: 'review', role: 'qa', payload: { pr: 41, head_sha: 'a'.repeat(40) } }),
      await seedJob(slug, { kind: 'review', role: 'qa', payload: { pr: 42 } }),
      await seedJob(slug, { kind: 'design-revision', role: 'ui-designer', payload: { items: [7] } }),
    ];
    // Not the task's: another item, another pull request, never started, another project's same numbers.
    await seedJob(slug, { kind: 'task', role: 'dev', payload: { items: [8] } });
    await seedJob(slug, { kind: 'review', role: 'qa', payload: { pr: 99 } });
    await seedJob(slug, { kind: 'task', role: 'dev', payload: { items: [7] }, startedAt: null });
    await seedJob(other.slug, { kind: 'task', role: 'dev', payload: { items: [7] } });

    const facts = await new TaskCostRepo(env.DB).factsOf(slug, { item: 7 });

    expect(facts.jobs.map((job) => job.id)).toEqual(ids);
    expect(facts.jobs.map((job) => job.item)).toEqual([7, 7, 7, 7, 7]);
    expect(facts.jobs.map((job) => job.pr)).toEqual([null, 41, 41, 42, null]);
    expect(facts.jobs[2]?.headSha).toBe('a'.repeat(40));
    expect(facts.jobs[0]).toMatchObject({ configuredModel: 'claude-opus-5-5', cost: null, usage: null });
    expect(facts.titles.has(7)).toBe(true);
  });

  it('reads cost, the split by model and the main loop’s tokens, and nothing out of odd results', async () => {
    const { slug } = await seedTrackerProject();
    const split = [{ model: 'opus', usd: 0.4, tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } }];
    const seed = (result: string) =>
      seedJob(slug, { kind: 'task', role: 'dev', payload: { items: [7] }, result });
    await seed(metrics({ total_cost_usd: 0.4, inputTokens: 1, cacheReadInputTokens: 3, modelUsage: split }));
    await seed(metrics({ total_cost_usd: 'x', inputTokens: -1, modelUsage: '[broken' }));
    await seed(metrics({ modelUsage: 5 }));

    const { jobs } = await new TaskCostRepo(env.DB).factsOf(slug, { item: 7 });

    expect(jobs[0]).toMatchObject({
      cost: 0.4,
      usage: split,
      mainTokens: { input: 1, output: null, cacheRead: 3, cacheWrite: null },
    });
    const unknown = { cost: null, usage: null, mainTokens: { input: null } };
    expect(jobs.slice(1)).toMatchObject([unknown, unknown]);
  });

  it('names the runner of each job and its share of the weekly limit', async () => {
    const { slug } = await seedTrackerProject();
    const runner = '01M6YSNJ0000000000TCRNNER1';
    await env.DB.prepare(
      `INSERT INTO runners (id, account_id, name, public_key_jwk, capabilities, isolation, version, enrolled_at)
       VALUES (?1, ?2, 'mac', ?3, '{"local":true,"maxConcurrency":1}', 'user', '0.1.0', '2026-12-01T00:00:00.000Z')`,
    )
      .bind(
        runner,
        OWNER_ACCOUNT_ID,
        JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'tc'.padStart(43, 'k') }),
      )
      .run();
    const known = await seedJob(slug, { kind: 'task', role: 'dev', payload: { items: [7] } });
    await seedJob(slug, { kind: 'task', role: 'dev', payload: { items: [7] } });
    await env.DB.prepare('UPDATE jobs SET runner_id = ?2, limit_share = 0.02 WHERE id = ?1')
      .bind(known, runner)
      .run();

    const { jobs } = await new TaskCostRepo(env.DB).factsOf(slug, { item: 7 });
    expect(jobs).toMatchObject([
      { runnerId: runner, runnerName: 'mac', limitShare: 0.02 },
      { runnerId: null, runnerName: null, limitShare: null },
    ]);
  });

  it('names each job’s model from the team configuration it ran under', async () => {
    const { slug } = await seedTrackerProject();
    const at = '2026-12-01T09:00:00.000Z';
    for (const [index, model] of (['claude-sonnet-5', 'claude-opus-5-5'] as const).entries()) {
      const saved = await new TeamConfigRepo(env.DB).save({
        projectSlug: slug,
        expectedRevision: index,
        config: {
          schema: TEAM_CONFIG_SCHEMA,
          access: { source: 'subscription' },
          roles: { dev: { model } },
        },
        diff: [{ path: 'roles.dev.model' }],
        reason: null,
        id: `01M6YSNJ0000000000TCRV000${String(index)}`,
        at,
        by: 'owner',
        audit: {
          accountId: OWNER_ACCOUNT_ID,
          at,
          actorKind: 'user',
          actor: 'owner',
          kind: 'team-config.changed',
          target: slug,
        },
      });
      expect(saved.kind).toBe('saved');
      const id = await seedJob(slug, { kind: 'task', role: 'dev', payload: { items: [7] } });
      await env.DB.prepare('UPDATE jobs SET team_config_revision = ?2 WHERE id = ?1')
        .bind(id, index + 1)
        .run();
    }
    const { jobs } = await new TaskCostRepo(env.DB).factsOf(slug, { item: 7 });
    expect(jobs.map((job) => job.configuredModel)).toEqual(['claude-sonnet-5', 'claude-opus-5-5']);
  });

  it('reads the jobs of the tasks now in the sprint', async () => {
    const { slug } = await seedTrackerProject();
    await env.DB.prepare(
      `INSERT INTO sprints (project_slug, number, title, title_key, created_at)
       VALUES (?1, 2, 'Sprint 02', 'sprint 02', '2026-12-01T00:00:00.000Z')`,
    )
      .bind(slug)
      .run();
    const inSprint = await seedTrackerItem(slug, 7, { kind: 'feature' });
    await seedTrackerItem(slug, 8, { kind: 'feature' });
    await linkPull(inSprint, 41);
    await env.DB.prepare(
      `UPDATE items SET sprint_id = (SELECT id FROM sprints WHERE project_slug = ?1) WHERE id = ?2`,
    )
      .bind(slug, inSprint)
      .run();
    const task = await seedJob(slug, { kind: 'task', role: 'dev', payload: { items: [7] } });
    const check = await seedJob(slug, { kind: 'review', role: 'qa', payload: { pr: 41 } });
    await seedJob(slug, { kind: 'task', role: 'dev', payload: { items: [8] } });

    const repo = new TaskCostRepo(env.DB);
    expect((await repo.factsOf(slug, { sprint: 2 })).jobs.map((job) => job.id)).toEqual([task, check]);
    expect((await repo.factsOf(slug, { sprint: 9 })).jobs).toEqual([]);
  });
});
