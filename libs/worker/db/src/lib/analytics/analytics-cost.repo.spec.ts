import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID } from '@shared/contracts';
import { seedTrackerItem, seedTrackerProject } from '../../testing/tracker-kit';
import { AnalyticsRepo } from './analytics.repo';

// #1326 S2: a task's and a run's cost through `JOB_COST_SQL`, and an API-key runner's spend.

let seeded = 0;

function jobId(): string {
  seeded += 1;
  return `01M6YSNJ0000000000CS${String(seeded).padStart(6, '0')}`;
}

interface Job {
  readonly kind: string;
  readonly role: string;
  readonly state?: string;
  readonly payload?: unknown;
  readonly cost?: number | null;
  readonly parent?: string;
  readonly startedAt?: string | null;
  readonly finishedAt?: string | null;
  readonly runner?: string | null;
}

async function seedJob(slug: string, job: Job): Promise<string> {
  const id = jobId();
  const state = job.state ?? 'finished';
  const live = state === 'claimed' || state === 'running';
  await env.DB.prepare(
    `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, payload, created_at, started_at,
       finished_at, result, parent_job_id, runner_id, lease_until, token_hash)
     VALUES (?1, ?2, ?3, ?4, ?5, 'owner', ?6, ?7, '2026-12-01T10:00:00.000Z', ?8, ?9, ?10, ?11, ?12, ?13, ?14)`,
  )
    .bind(
      id,
      OWNER_ACCOUNT_ID,
      slug,
      job.kind,
      job.role,
      state,
      JSON.stringify(job.payload ?? {}),
      job.startedAt === undefined ? '2026-12-01T10:00:00.000Z' : job.startedAt,
      job.finishedAt === undefined ? (live ? null : '2026-12-01T11:00:00.000Z') : job.finishedAt,
      job.cost === undefined || job.cost === null
        ? null
        : JSON.stringify({ metrics: { total_cost_usd: job.cost } }),
      job.parent ?? null,
      job.runner ?? null,
      live ? '2026-12-01T12:00:00.000Z' : null,
      live ? seeded.toString(16).padStart(64, '0') : null,
    )
    .run();
  return id;
}

async function seedRunner(): Promise<string> {
  seeded += 1;
  const id = `01M6YSNJ0000000000CR${String(seeded).padStart(6, '0')}`;
  await env.DB.prepare(
    `INSERT INTO runners (id, account_id, name, public_key_jwk, capabilities, isolation, version, enrolled_at)
     VALUES (?1, ?2, 'ci', ?3, '{"local":false,"maxConcurrency":2}', 'user', '0.3.0', '2026-12-01T00:00:00.000Z')`,
  )
    .bind(
      id,
      OWNER_ACCOUNT_ID,
      JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: String(seeded).padStart(43, 'c') }),
    )
    .run();
  return id;
}

describe('AnalyticsRepo.costOf', () => {
  it('sums an item’s task jobs and its linked pull request’s reviews, counting missing and running jobs', async () => {
    const { slug } = await seedTrackerProject();
    const itemId = await seedTrackerItem(slug, 7, { kind: 'feature' });
    await env.DB.prepare(
      `INSERT INTO item_events (item_id, at, actor_kind, actor, kind, before, after)
       VALUES (?1, '2026-12-01T10:30:00.000Z', 'job', 'dev', 'pr-linked', NULL, '{"number":41,"url":"u","headRef":"h"}')`,
    )
      .bind(itemId)
      .run();
    await seedJob(slug, { kind: 'task', role: 'dev', payload: { items: [7] }, cost: 4 });
    await seedJob(slug, { kind: 'task', role: 'dev', payload: { items: [7] }, cost: null });
    await seedJob(slug, {
      kind: 'task',
      role: 'dev',
      payload: { items: [7] },
      state: 'queued',
      startedAt: null,
    });
    await seedJob(slug, { kind: 'review', role: 'qa', payload: { pr: 41 }, cost: 1.5 });
    await seedJob(slug, { kind: 'review', role: 'qa', payload: { pr: 99 }, cost: 50 });
    await seedJob(slug, { kind: 'task', role: 'dev', payload: { items: [8] }, cost: 50 });

    const facts = await new AnalyticsRepo(env.DB).costOf(slug, { item: 7 });
    expect(facts.accessSource).toBe('subscription');
    expect(facts.roles).toEqual([
      { role: 'dev', usd: 4, jobs: 2, missing: 1, running: 0 },
      { role: 'qa', usd: 1.5, jobs: 1, missing: 0, running: 0 },
    ]);
  });

  it('sums a run’s step and its children, the running ones as so far', async () => {
    const { slug } = await seedTrackerProject();
    const run = '01M6YSNJ00000000000000RRN1';
    const step = await seedJob(slug, { kind: 'slot-pm', role: 'orchestrator', payload: { run }, cost: 0.5 });
    await seedJob(slug, { kind: 'slot-dev', role: 'dev', parent: step, cost: 2 });
    const runner = await seedRunner();
    await seedJob(slug, { kind: 'slot-dev', role: 'dev', parent: step, state: 'running', runner });
    await seedJob(slug, {
      kind: 'slot-dev',
      role: 'dev',
      payload: { run: '01M6YSNJ00000000000000RRN2' },
      cost: 9,
    });

    const facts = await new AnalyticsRepo(env.DB).costOf(slug, { run });
    expect(facts.roles).toEqual([
      { role: 'dev', usd: 2, jobs: 2, missing: 0, running: 1 },
      { role: 'orchestrator', usd: 0.5, jobs: 1, missing: 0, running: 0 },
    ]);
  });

  it('answers nothing for an item with no jobs', async () => {
    const { slug } = await seedTrackerProject();
    expect((await new AnalyticsRepo(env.DB).costOf(slug, { item: 1 })).roles).toEqual([]);
  });
});

describe('AnalyticsRepo.runnerCostsOf', () => {
  it('reads the account’s runners’ finished jobs with a cost since the start', async () => {
    const { slug } = await seedTrackerProject();
    const runner = await seedRunner();
    await seedJob(slug, {
      kind: 'slot-dev',
      role: 'dev',
      runner,
      cost: 3,
      finishedAt: '2026-12-05T10:00:00.000Z',
    });
    await seedJob(slug, {
      kind: 'slot-dev',
      role: 'dev',
      runner,
      cost: 7,
      finishedAt: '2026-11-01T10:00:00.000Z',
    });
    await seedJob(slug, {
      kind: 'slot-dev',
      role: 'dev',
      runner,
      cost: null,
      finishedAt: '2026-12-05T11:00:00.000Z',
    });
    const repo = new AnalyticsRepo(env.DB);
    expect(await repo.runnerCostsOf(OWNER_ACCOUNT_ID, [runner], '2026-12-01T00:00:00.000Z')).toEqual([
      { runnerId: runner, finishedAt: '2026-12-05T10:00:00.000Z', usd: 3 },
    ]);
    expect(
      await repo.runnerCostsOf('01M6YSNJ0000000000000OTHER', [runner], '2026-12-01T00:00:00.000Z'),
    ).toEqual([]);
    expect(await repo.runnerCostsOf(OWNER_ACCOUNT_ID, [], '2026-12-01T00:00:00.000Z')).toEqual([]);
  });
});
