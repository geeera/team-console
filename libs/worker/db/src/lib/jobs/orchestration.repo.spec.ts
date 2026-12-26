import { env } from 'cloudflare:test';
import { ORCHESTRATE_MAX_STEPS, WORKABLE_STATUSES } from '@shared/contracts';
import type { NewAuditEvent } from '../accounts/audit.repo';
import { JobsRepo, type NewJob } from './jobs.repo';
import { OrchestrationRepo, runChildrenFit } from './orchestration.repo';
import { TeamStateRepo } from './team-state.repo';

// #1039 (ADR 0010 decisions 1–3): the run lock and the job writes that move with it, directly against D1.

const ACCOUNT = '01M6YSNJ00000000000000RCA1';
const T0 = '2026-11-26T10:00:00.000Z';
const T1 = '2026-11-26T10:05:00.000Z';
const LEASE = '2026-11-26T10:30:00.000Z';

let counter = 0;
const ulid = (tag: string): string => {
  counter += 1;
  return `01M6YSNJ0000000000${tag}${String(counter).padStart(6, '0')}`.slice(0, 26);
};
const audit = (kind: NewAuditEvent['kind'], target: string | null = null): NewAuditEvent => ({
  accountId: ACCOUNT,
  at: T0,
  actorKind: 'system',
  actor: 'spec',
  kind,
  target,
});

const repo = new OrchestrationRepo(env.DB);
const jobs = new JobsRepo(env.DB);
const teamState = new TeamStateRepo(env.DB);

beforeAll(async () => {
  await env.DB.prepare(
    `INSERT INTO accounts (id, slug, name, entitlements, created_at) VALUES (?1, 'rc-a', 'A', '{"max_concurrency":32}', ?2)`,
  )
    .bind(ACCOUNT, T0)
    .run();
});

async function project(): Promise<string> {
  counter += 1;
  const slug = `rc-${String(counter)}`;
  await env.DB.prepare(
    `INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at, account_id) VALUES (?1, ?2, ?1, 0, ?3, ?4)`,
  )
    .bind(slug, `acme/${slug}`, T0, ACCOUNT)
    .run();
  return slug;
}

async function runner(slug: string): Promise<string> {
  const id = ulid('RN');
  await env.DB.prepare(
    `INSERT INTO runners (id, account_id, name, public_key_jwk, capabilities, isolation, allowed_projects, version, enrolled_at, project_scope)
     VALUES (?1, ?2, 'r', ?3, '{"local":true,"maxConcurrency":8}', 'user', ?4, '0.1.0', ?5, 'selected')`,
  )
    .bind(
      id,
      ACCOUNT,
      JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'x'.repeat(43) }),
      JSON.stringify([slug]),
      T0,
    )
    .run();
  return id;
}

function newJob(slug: string, overrides: Partial<NewJob> = {}): NewJob {
  return {
    id: ulid('JB'),
    accountId: ACCOUNT,
    projectSlug: slug,
    kind: 'task',
    role: 'dev',
    payload: { items: [] },
    priority: 2,
    requestedBy: 'spec',
    dedupeKey: null,
    needsLocal: false,
    maxMinutes: 90,
    at: T0,
    ...overrides,
  };
}

async function enqueued(slug: string, overrides: Partial<NewJob> = {}): Promise<string> {
  const job = newJob(slug, overrides);
  expect(await jobs.enqueue(job, audit('job.dispatched', job.id))).toBe('ok');
  return job.id;
}

let tokens = 0;
/** As the claim leaves a job: its runner, a lease and a token hash (0022's CHECK asks for all three). */
async function claimed(
  jobId: string,
  runnerId: string,
  state: 'claimed' | 'running' = 'running',
): Promise<void> {
  tokens += 1;
  await env.DB.prepare(
    `UPDATE jobs SET state = ?2, runner_id = ?3, lease_until = ?4, token_hash = ?5, claimed_at = ?6 WHERE id = ?1`,
  )
    .bind(jobId, state, runnerId, LEASE, `ab${tokens.toString(16)}`.padEnd(64, '0'), T0)
    .run();
}

interface Row {
  readonly state: string;
  readonly token_hash: string | null;
  readonly lease_until: string | null;
  readonly result: string | null;
}

async function rowOf(id: string): Promise<Row> {
  const row = await env.DB.prepare(`SELECT state, token_hash, lease_until, result FROM jobs WHERE id = ?1`)
    .bind(id)
    .first<Row>();
  if (row === null) {
    throw new Error(`no job ${id}`);
  }
  return row;
}

async function auditCount(kind: string, target: string): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE kind = ?1 AND target = ?2`)
    .bind(kind, target)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

async function jobCount(slug: string): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE project_slug = ?1`)
    .bind(slug)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

function step(slug: string, runId: string, n: number, overrides: Partial<NewJob> = {}): NewJob {
  return newJob(slug, {
    kind: 'orchestrate',
    role: 'orchestrator',
    payload: { items: [], run: runId, step: n },
    priority: 1,
    requestedBy: 'system:orchestration',
    dedupeKey: `${slug}:orchestrator`,
    ...overrides,
  });
}

/** A started run: the lock taken and step 1 queued. */
async function started(slug: string): Promise<{ runId: string; stepId: string }> {
  const runId = ulid('RR');
  const first = step(slug, runId, 1);
  expect(
    await repo.start(
      slug,
      runId,
      first,
      audit('orchestration.started', slug),
      audit('job.dispatched', first.id),
    ),
  ).toBe('started');
  return { runId, stepId: first.id };
}

describe('TeamStateRepo.orchestrationOf', () => {
  it('reads idle for a project without a team_state row, and the run once one starts', async () => {
    const slug = await project();
    expect(await teamState.orchestrationOf(slug)).toEqual({
      runId: null,
      steps: 0,
      stoppingAt: null,
      pausedAt: null,
      pausedBy: null,
    });
    const { runId } = await started(slug);
    expect(await teamState.orchestrationOf(slug)).toEqual({
      runId,
      steps: 1,
      stoppingAt: null,
      pausedAt: null,
      pausedBy: null,
    });
  });
});

describe('OrchestrationRepo.start', () => {
  it('takes the lock and queues the first step, with both audit rows, in one batch', async () => {
    const slug = await project();
    const { runId, stepId } = await started(slug);
    const job = await jobs.findById(stepId);
    expect(job).toMatchObject({
      kind: 'orchestrate',
      role: 'orchestrator',
      state: 'queued',
      dedupeKey: `${slug}:orchestrator`,
      payload: { items: [], run: runId, step: 1 },
    });
    expect(await auditCount('orchestration.started', slug)).toBe(1);
    expect(await auditCount('job.dispatched', stepId)).toBe(1);
  });

  it('refuses a second run while one holds the lock, writing nothing', async () => {
    const slug = await project();
    const { runId } = await started(slug);
    const other = ulid('RR');
    const second = step(slug, other, 1, { dedupeKey: null });
    const before = await jobCount(slug);
    expect(
      await repo.start(
        slug,
        other,
        second,
        audit('orchestration.started', 'second'),
        audit('job.dispatched', second.id),
      ),
    ).toBe('orchestration-active');
    expect(await jobCount(slug)).toBe(before);
    expect(await auditCount('orchestration.started', 'second')).toBe(0);
    expect(await auditCount('job.dispatched', second.id)).toBe(0);
    expect((await teamState.orchestrationOf(slug)).runId).toBe(runId);
  });

  it('is all or nothing: a live orchestrator job holding the key leaves the lock free', async () => {
    const slug = await project();
    await enqueued(slug, { kind: 'slot-dev', role: 'orchestrator', dedupeKey: `${slug}:orchestrator` });
    const runId = ulid('RR');
    const first = step(slug, runId, 1);
    expect(
      await repo.start(
        slug,
        runId,
        first,
        audit('orchestration.started', slug),
        audit('job.dispatched', first.id),
      ),
    ).toBe('job-exists');
    expect(await teamState.orchestrationOf(slug)).toEqual({
      runId: null,
      steps: 0,
      stoppingAt: null,
      pausedAt: null,
      pausedBy: null,
    });
    expect(await auditCount('orchestration.started', slug)).toBe(0);
    expect(await jobs.findById(first.id)).toBeNull();
  });

  it('keeps the pause and the streak of an existing team_state row', async () => {
    const slug = await project();
    await env.DB.prepare(
      `INSERT INTO team_state (project_slug, failed_streak, updated_at) VALUES (?1, 2, ?2)`,
    )
      .bind(slug, T0)
      .run();
    await started(slug);
    expect((await teamState.get(slug)).failedStreak).toBe(2);
  });
});

describe('OrchestrationRepo.stop', () => {
  it('clears the run and cancels its live step, children and step reviews in one batch, tokens cleared', async () => {
    const slug = await project();
    const runnerId = await runner(slug);
    const { runId, stepId } = await started(slug);
    await claimed(stepId, runnerId);
    const child = (n: number) =>
      enqueued(slug, {
        payload: { items: [n], run: runId },
        parentJobId: stepId,
        dedupeKey: `${slug}:task:${String(n)}`,
      });
    const queuedChild = await child(1);
    const claimedChild = await child(2);
    const runningChild = await child(3);
    const finishedChild = await child(4);
    await claimed(claimedChild, runnerId, 'claimed');
    await claimed(runningChild, runnerId, 'running');
    await env.DB.prepare(`UPDATE jobs SET state = 'finished', finished_at = ?2 WHERE id = ?1`)
      .bind(finishedChild, T0)
      .run();
    const review = await enqueued(slug, {
      kind: 'review',
      role: 'qa',
      payload: { pr: 5 },
      parentJobId: stepId,
    });
    const unrelated = await enqueued(slug, { kind: 'chat', role: 'pm' });

    const outcome = await repo.stop(slug, runId, T1, audit('orchestration.stopped', slug));
    expect(outcome).toEqual({ stopped: true, cancelled: 5 });
    for (const id of [stepId, queuedChild, claimedChild, runningChild, review]) {
      expect(await rowOf(id), id).toEqual({
        state: 'cancelled',
        token_hash: null,
        lease_until: null,
        result: '{"reason":"orchestration-stopped"}',
      });
    }
    expect((await rowOf(finishedChild)).state).toBe('finished');
    expect((await rowOf(unrelated)).state).toBe('queued');
    expect(await teamState.orchestrationOf(slug)).toEqual({
      runId: null,
      steps: 0,
      stoppingAt: null,
      pausedAt: null,
      pausedBy: null,
    });
    expect(await auditCount('orchestration.stopped', slug)).toBe(1);
  });

  it('writes nothing for a run that is no longer the project’s', async () => {
    const slug = await project();
    const { runId, stepId } = await started(slug);
    expect((await repo.stop(slug, ulid('RR'), T1, audit('orchestration.stopped', 'stale'))).stopped).toBe(
      false,
    );
    expect((await rowOf(stepId)).state).toBe('queued');
    expect(await auditCount('orchestration.stopped', 'stale')).toBe(0);
    expect((await teamState.orchestrationOf(slug)).runId).toBe(runId);
  });
});

describe('OrchestrationRepo.wake', () => {
  it('queues the next step and counts it, in one batch', async () => {
    const slug = await project();
    const { runId, stepId } = await started(slug);
    await env.DB.prepare(`UPDATE jobs SET state = 'finished', finished_at = ?2 WHERE id = ?1`)
      .bind(stepId, T0)
      .run();
    const next = step(slug, runId, 2);
    expect(await repo.wake(slug, runId, next, audit('job.dispatched', next.id))).toBe('enqueued');
    expect(await teamState.orchestrationOf(slug)).toEqual({
      runId,
      steps: 2,
      stoppingAt: null,
      pausedAt: null,
      pausedBy: null,
    });
    expect(await auditCount('job.dispatched', next.id)).toBe(1);
    expect(await repo.lastStepOf(slug, runId)).toMatchObject({ id: next.id, state: 'queued' });
  });

  it('meets a racing wake at the dedupe index: one step, one count', async () => {
    const slug = await project();
    const { runId, stepId } = await started(slug);
    await env.DB.prepare(`UPDATE jobs SET state = 'finished', finished_at = ?2 WHERE id = ?1`)
      .bind(stepId, T0)
      .run();
    const [a, b] = [step(slug, runId, 2), step(slug, runId, 2)];
    const outcomes = await Promise.all([
      repo.wake(slug, runId, a, audit('job.dispatched', a.id)),
      repo.wake(slug, runId, b, audit('job.dispatched', b.id)),
    ]);
    expect([...outcomes].sort()).toEqual(['enqueued', 'job-exists']);
    expect(await teamState.orchestrationOf(slug)).toEqual({
      runId,
      steps: 2,
      stoppingAt: null,
      pausedAt: null,
      pausedBy: null,
    });
    expect((await auditCount('job.dispatched', a.id)) + (await auditCount('job.dispatched', b.id))).toBe(1);
  });

  it('enqueues nothing for a run that moved, and nothing past the cap', async () => {
    const slug = await project();
    const { runId, stepId } = await started(slug);
    await env.DB.prepare(`UPDATE jobs SET state = 'finished', finished_at = ?2 WHERE id = ?1`)
      .bind(stepId, T0)
      .run();
    const stale = step(slug, ulid('RR'), 2);
    expect(
      await repo.wake(slug, stale.payload['run'] as string, stale, audit('job.dispatched', stale.id)),
    ).toBe('run-moved');
    await env.DB.prepare(`UPDATE team_state SET orchestrate_steps = ?2 WHERE project_slug = ?1`)
      .bind(slug, ORCHESTRATE_MAX_STEPS)
      .run();
    const capped = step(slug, runId, ORCHESTRATE_MAX_STEPS + 1);
    expect(await repo.wake(slug, runId, capped, audit('job.dispatched', capped.id))).toBe('run-moved');
    expect(await jobs.findById(capped.id)).toBeNull();
    expect(await auditCount('job.dispatched', capped.id)).toBe(0);
    expect((await teamState.orchestrationOf(slug)).steps).toBe(ORCHESTRATE_MAX_STEPS);
  });
});

describe('OrchestrationRepo.end', () => {
  it('clears the run once, with its audit row', async () => {
    const slug = await project();
    const { runId } = await started(slug);
    expect(await repo.end(slug, runId, T1, 'done', audit('orchestration.stopped', `${slug}:end`))).toBe(true);
    expect(await repo.end(slug, runId, T1, 'cap', audit('orchestration.stopped', `${slug}:end`))).toBe(false);
    expect(await auditCount('orchestration.stopped', `${slug}:end`)).toBe(1);
    expect(await teamState.orchestrationOf(slug)).toEqual({
      runId: null,
      steps: 0,
      stoppingAt: null,
      pausedAt: null,
      pausedBy: null,
    });
    // #1036: the losing end does not overwrite how the run ended.
    expect(await teamState.lastRunOf(slug)).toEqual({ runId, reason: 'done', endedAt: T1, steps: 1 });
  });

  it('records the last run on a hard Stop and replaces it with the next end (#1036)', async () => {
    const slug = await project();
    expect(await teamState.lastRunOf(slug)).toBeNull();
    const first = await started(slug);
    expect(
      (await repo.stop(slug, first.runId, T1, audit('orchestration.stopped', `${slug}:stop`))).stopped,
    ).toBe(true);
    expect(await teamState.lastRunOf(slug)).toEqual({
      runId: first.runId,
      reason: 'stopped',
      endedAt: T1,
      steps: 1,
    });
    const second = await started(slug);
    // A new run keeps the record until it ends itself.
    expect((await teamState.lastRunOf(slug))?.runId).toBe(first.runId);
    await env.DB.prepare(`UPDATE team_state SET orchestrate_steps = ?2 WHERE project_slug = ?1`)
      .bind(slug, ORCHESTRATE_MAX_STEPS)
      .run();
    expect(await repo.end(slug, second.runId, T0, 'cap', audit('orchestration.stopped', `${slug}:cap`))).toBe(
      true,
    );
    expect(await teamState.lastRunOf(slug)).toEqual({
      runId: second.runId,
      reason: 'cap',
      endedAt: T0,
      steps: ORCHESTRATE_MAX_STEPS,
    });
  });

  it('refuses a reason or a time the schema does not know', async () => {
    const slug = await project();
    await started(slug);
    await expect(
      env.DB.prepare(`UPDATE team_state SET orchestrate_last_reason = 'paused' WHERE project_slug = ?1`)
        .bind(slug)
        .run(),
    ).rejects.toThrow(/CHECK/);
    await expect(
      env.DB.prepare(
        `UPDATE team_state SET orchestrate_last_ended_at = '2026-11-26 10:00' WHERE project_slug = ?1`,
      )
        .bind(slug)
        .run(),
    ).rejects.toThrow(/CHECK/);
  });
});

describe('OrchestrationRepo.cancel', () => {
  it('cancels a live job and its queued children, its token dead, a running child kept', async () => {
    const slug = await project();
    const runnerId = await runner(slug);
    const parent = await enqueued(slug, { kind: 'orchestrate', role: 'orchestrator' });
    await claimed(parent, runnerId);
    const queuedChild = await enqueued(slug, { parentJobId: parent });
    const runningChild = await enqueued(slug, { parentJobId: parent });
    await claimed(runningChild, runnerId);

    expect(await repo.cancel(slug, parent, T1, audit('job.cancelled', parent))).toEqual({
      cancelled: true,
      children: 1,
    });
    expect(await rowOf(parent)).toEqual({
      state: 'cancelled',
      token_hash: null,
      lease_until: null,
      result: '{"reason":"owner-cancelled"}',
    });
    expect(await rowOf(queuedChild)).toMatchObject({
      state: 'cancelled',
      result: '{"reason":"parent-cancelled"}',
    });
    expect((await rowOf(runningChild)).state).toBe('running');
    expect(await auditCount('job.cancelled', parent)).toBe(1);
  });

  it('refuses a job that already ended, or another project’s, writing nothing', async () => {
    const slug = await project();
    const other = await project();
    const done = await enqueued(slug);
    await env.DB.prepare(`UPDATE jobs SET state = 'finished', finished_at = ?2 WHERE id = ?1`)
      .bind(done, T0)
      .run();
    const child = await enqueued(slug, { parentJobId: done });
    expect((await repo.cancel(slug, done, T1, audit('job.cancelled', done))).cancelled).toBe(false);
    const theirs = await enqueued(other);
    expect((await repo.cancel(slug, theirs, T1, audit('job.cancelled', theirs))).cancelled).toBe(false);
    expect((await rowOf(child)).state).toBe('queued');
    expect((await rowOf(theirs)).state).toBe('queued');
    expect(await auditCount('job.cancelled', done)).toBe(0);
  });
});

describe('OrchestrationRepo.cancelQueued (#1263)', () => {
  it('cancels a queued job with its reason and one audit row, its token dead', async () => {
    const slug = await project();
    const queued = await enqueued(slug, { kind: 'design-revision', role: 'ui-designer' });
    expect(
      await repo.cancelQueued(slug, queued, T1, 'revision-withdrawn', audit('job.cancelled', queued)),
    ).toBe(true);
    expect(await rowOf(queued)).toEqual({
      state: 'cancelled',
      token_hash: null,
      lease_until: null,
      result: '{"reason":"revision-withdrawn"}',
    });
    expect(await auditCount('job.cancelled', queued)).toBe(1);
  });

  it.each(['claimed', 'running'] as const)(
    'leaves a %s job, or another project’s queued one, as it was, writing nothing',
    async (state) => {
      const slug = await project();
      const other = await project();
      const runnerId = await runner(slug);
      const held = await enqueued(slug, { kind: 'design-revision', role: 'ui-designer' });
      await claimed(held, runnerId, state);
      const before = await rowOf(held);
      expect(
        await repo.cancelQueued(slug, held, T1, 'revision-withdrawn', audit('job.cancelled', held)),
      ).toBe(false);
      expect(await rowOf(held)).toEqual(before);
      const theirs = await enqueued(other);
      expect(
        await repo.cancelQueued(slug, theirs, T1, 'revision-withdrawn', audit('job.cancelled', theirs)),
      ).toBe(false);
      expect((await rowOf(theirs)).state).toBe('queued');
      expect(await auditCount('job.cancelled', held)).toBe(0);
      expect(await auditCount('job.cancelled', theirs)).toBe(0);
    },
  );
});

// #1131: the cap count runs inside every children insert; the 0061 expression index keeps it a seek, not a scan of
// the project's jobs. The planner matches the index only on the exact expression, so this asks it about the real SQL.
describe('OrchestrationRepo.recordOwnerComment (#1131, #1211)', () => {
  const commentedAtOf = async (slug: string): Promise<string | null | undefined> =>
    (
      await env.DB.prepare('SELECT owner_commented_at AS at FROM team_state WHERE project_slug = ?1')
        .bind(slug)
        .first<{ at: string | null }>()
    )?.at;

  it('keeps the latest time whatever order the comments arrive in, GitHub’s format and ours compared as times', async () => {
    const slug = await project();
    await started(slug);
    await repo.recordOwnerComment(slug, '2026-11-26T10:05:00Z');
    await repo.recordOwnerComment(slug, T0);
    expect(await commentedAtOf(slug), 'an older comment arriving late').toBe('2026-11-26T10:05:00Z');
    await repo.recordOwnerComment(slug, '2026-11-26T10:05:00.001Z');
    expect(await commentedAtOf(slug)).toBe('2026-11-26T10:05:00.001Z');
  });

  it('writes nothing for a project without a team_state row', async () => {
    const slug = await project();
    await repo.recordOwnerComment(slug, T1);
    expect(await commentedAtOf(slug)).toBeUndefined();
  });

  it('refuses a time that is not ISO 8601 UTC (migration 0061)', async () => {
    const slug = await project();
    await started(slug);
    await expect(repo.recordOwnerComment(slug, '2026-11-26 10:05:00')).rejects.toThrow(
      /CHECK constraint failed/,
    );
    expect(await commentedAtOf(slug)).toBeNull();
  });

  it('is an answer after `since` only when strictly later, and only for its own project', async () => {
    const slug = await project();
    const other = await project();
    await started(slug);
    await started(other);
    await repo.recordOwnerComment(other, T1);
    expect(await repo.ownerAnsweredSince(slug, `acme/${slug}`, T0), 'another project’s comment').toBe(false);

    await repo.recordOwnerComment(slug, T0);
    expect(await repo.ownerAnsweredSince(slug, `acme/${slug}`, T0), 'at `since` itself').toBe(false);
    await repo.recordOwnerComment(slug, T1);
    expect(await repo.ownerAnsweredSince(slug, `acme/${slug}`, T0)).toBe(true);
  });
});

describe('the run-wide cap count (#1127, #1131)', () => {
  it('seeks the run through jobs_project_payload_run', async () => {
    const condition = runChildrenFit(ulid('RP'), 1, 100);
    const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN SELECT ${condition.sql(4)} AS fits`)
      .bind(null, null, 'plan-slug', ...condition.extra)
      .all<{ detail: string }>();
    const plan = results.map((row) => row.detail).join('\n');
    expect(plan).toMatch(/USING (COVERING )?INDEX jobs_project_payload_run/);
    expect(plan).not.toMatch(/SCAN jobs\b/);
  });
});

describe('OrchestrationRepo.enqueueChildren (#1127)', () => {
  const entriesOf = (slug: string, runId: string, stepId: string, items: readonly number[]) =>
    items.map((n) => {
      const job = newJob(slug, {
        payload: { items: [n], run: runId },
        parentJobId: stepId,
        dedupeKey: `${slug}:task:${String(n)}`,
      });
      return { job, audit: audit('job.dispatched', job.id) };
    });

  it('mints up to the run-wide cap, counting every state and this run only, and refuses past it whole', async () => {
    const slug = await project();
    const { runId, stepId } = await started(slug);
    const run = { runId, max: 3 };
    expect(await repo.enqueueChildren(entriesOf(slug, runId, stepId, [1, 2]), run)).toBe('ok');
    await env.DB.prepare(
      `UPDATE jobs SET state = 'finished', finished_at = ?2 WHERE project_slug = ?1 AND kind = 'task'`,
    )
      .bind(slug, T0)
      .run();
    // Another run's task children are not this run's.
    await enqueued(slug, { payload: { items: [9], run: ulid('RR') } });

    expect(await repo.enqueueChildren(entriesOf(slug, runId, stepId, [3, 4]), run)).toEqual({
      kind: 'run-children-cap',
      used: 2,
    });
    expect(await repo.taskChildrenOf(slug, runId)).toBe(2);
    expect(await repo.enqueueChildren(entriesOf(slug, runId, stepId, [3]), run)).toBe('ok');
    expect(await repo.enqueueChildren(entriesOf(slug, runId, stepId, [4]), run)).toEqual({
      kind: 'run-children-cap',
      used: 3,
    });
    expect(await repo.taskChildrenOf(slug, runId)).toBe(3);
  });

  // #1131: the route refuses a stopping run's children; one that raced a graceful stop past it is refused here.
  it('refuses a batch whole once the run is stopping or no longer the project run, even under the cap', async () => {
    const slug = await project();
    const { runId, stepId } = await started(slug);
    const run = { runId, max: 10 };
    await env.DB.prepare('UPDATE team_state SET orchestrate_stopping_at = ?2 WHERE project_slug = ?1')
      .bind(slug, T0)
      .run();
    expect(await repo.enqueueChildren(entriesOf(slug, runId, stepId, [1, 2]), run)).toEqual({
      kind: 'run-stopping',
    });
    expect(await repo.taskChildrenOf(slug, runId)).toBe(0);
    await env.DB.prepare(
      'UPDATE team_state SET orchestrate_stopping_at = NULL, orchestrate_run_id = ?2 WHERE project_slug = ?1',
    )
      .bind(slug, ulid('RX'))
      .run();
    expect(await repo.enqueueChildren(entriesOf(slug, runId, stepId, [1]), run)).toEqual({
      kind: 'run-stopping',
    });
    expect(await repo.taskChildrenOf(slug, runId)).toBe(0);
  });

  it('still answers job-exists for a live item, and writes nothing for an empty request', async () => {
    const slug = await project();
    const { runId, stepId } = await started(slug);
    const run = { runId, max: 10 };
    expect(await repo.enqueueChildren(entriesOf(slug, runId, stepId, [1]), run)).toBe('ok');
    expect(await repo.enqueueChildren(entriesOf(slug, runId, stepId, [2, 1]), run)).toBe('job-exists');
    expect(await repo.enqueueChildren([], run)).toBe('ok');
    expect(await repo.taskChildrenOf(slug, runId)).toBe(1);
  });

  it('judges a job-token hold in the same guard: a held step mints, a dead token mints nothing', async () => {
    const slug = await project();
    const runnerId = await runner(slug);
    const { runId, stepId } = await started(slug);
    await claimed(stepId, runnerId);
    const { token_hash: tokenHash } = await rowOf(stepId);
    const run = { runId, max: 10 };
    const hold = { tokenHash: tokenHash ?? '', jobId: stepId, at: T1 };
    expect(await repo.enqueueChildren(entriesOf(slug, runId, stepId, [1]), run, hold)).toBe('ok');
    await expect(
      repo.enqueueChildren(entriesOf(slug, runId, stepId, [2]), run, { ...hold, tokenHash: 'f'.repeat(64) }),
    ).rejects.toThrow();
    expect(await repo.taskChildrenOf(slug, runId)).toBe(1);
  });

  it('rethrows a lost token hold even when the run is also full, so the caller answers the hold', async () => {
    const slug = await project();
    const runnerId = await runner(slug);
    const { runId, stepId } = await started(slug);
    await claimed(stepId, runnerId);
    const { token_hash: tokenHash } = await rowOf(stepId);
    const hold = { tokenHash: tokenHash ?? '', jobId: stepId, at: T1 };
    const run = { runId, max: 1 };
    expect(await repo.enqueueChildren(entriesOf(slug, runId, stepId, [1]), run, hold)).toBe('ok');
    expect(await repo.enqueueChildren(entriesOf(slug, runId, stepId, [2]), run, hold)).toEqual({
      kind: 'run-children-cap',
      used: 1,
    });
    await expect(
      repo.enqueueChildren(entriesOf(slug, runId, stepId, [2]), run, { ...hold, tokenHash: 'f'.repeat(64) }),
    ).rejects.toThrow();
  });
  // #1567: a child is accepted only for an item approved for work, judged by the batch's first insert.
  interface ItemSeed {
    readonly status: string;
    readonly closed?: boolean;
    readonly ownerWait?: boolean;
    readonly prs?: readonly number[];
    /** The request's pull request as the console holds it: open, own and naming the item unless said (#1567). */
    readonly pull?: {
      readonly state?: 'open' | 'merged' | 'closed';
      readonly fork?: boolean;
      readonly absent?: boolean;
      readonly unnamed?: boolean;
    };
  }

  const PULL_HEAD = 'feature/5-work';

  /** The `pull_requests` row of pull request `number`, as a webhook delivery writes it. */
  async function pullRow(slug: string, number: number, state: string, fork: boolean): Promise<void> {
    await env.DB.prepare(
      `INSERT INTO pull_requests (project_slug, external_id, number, title, head_ref, head_sha, base_ref, state, url,
         updated_at, synced_at, head_fork)
       VALUES (?1, ?2, ?3, 'PR', ?4, ?5, 'dev', ?6, 'https://github.com/acme/x/pull/1', ?7, ?7, ?8)`,
    )
      .bind(slug, `pr-${String(number)}`, number, PULL_HEAD, 'a'.repeat(40), state, T0, fork ? 1 : 0)
      .run();
  }

  async function prCheckOf(slug: string, pr: number | null, seed: ItemSeed) {
    if (pr === null) {
      return null;
    }
    const pull = seed.pull ?? {};
    if (pull.absent !== true) {
      await pullRow(slug, pr, pull.state ?? 'open', pull.fork === true);
    }
    return {
      number: pr,
      headRef: pull.absent === true ? null : PULL_HEAD,
      namedItems: pull.unnamed === true ? [] : [5],
    };
  }

  async function item(slug: string, number: number, seed: ItemSeed): Promise<void> {
    const closedReason = seed.status === 'done' ? 'done' : seed.closed === true ? 'not-planned' : null;
    // The schema sets an approval only as an item enters a workable status.
    const approvedAt = (WORKABLE_STATUSES as readonly string[]).includes(seed.status) ? T0 : null;
    const row = await env.DB.prepare(
      `INSERT INTO items (project_slug, number, kind, status, title, closed_at, closed_reason, approved_at,
         created_by_kind, created_by, created_at, updated_at)
       VALUES (?1, ?2, 'feature', ?3, 'Item', ?4, ?5, ?6, 'owner', 'owner', ?7, ?7) RETURNING id`,
    )
      .bind(slug, number, seed.status, closedReason === null ? null : T0, closedReason, approvedAt, T0)
      .first<{ id: number }>();
    if (seed.ownerWait === true) {
      await env.DB.batch([
        env.DB.prepare(
          `INSERT OR IGNORE INTO labels (project_slug, name, color, builtin) VALUES (?1, 'needs:owner', 'b60205', 1)`,
        ).bind(slug),
        env.DB.prepare(
          `INSERT INTO item_labels (item_id, project_slug, name) VALUES (?1, ?2, 'needs:owner')`,
        ).bind(row?.id, slug),
      ]);
    }
    for (const pr of seed.prs ?? []) {
      await env.DB.prepare(
        `INSERT INTO item_events (item_id, at, actor_kind, actor, kind, after) VALUES (?1, ?2, 'job', 'dev', 'pr-linked', ?3)`,
      )
        .bind(row?.id, T0, JSON.stringify({ number: pr, url: 'https://x', headRef: 'f' }))
        .run();
    }
  }

  it.each<[string, ItemSeed, number | null, string | null]>([
    ['new work for an approved item', { status: 'approved' }, null, null],
    ['an approved item with its linked pull request', { status: 'approved', prs: [40] }, 40, null],
    [
      'rework of an item in progress with its linked pull request',
      { status: 'in-progress', prs: [7, 40] },
      40,
      null,
    ],
    ['a proposed item', { status: 'proposed' }, null, 'status'],
    ['an item in qa', { status: 'qa', prs: [40] }, 40, 'status'],
    ['a blocked item', { status: 'blocked' }, null, 'status'],
    ['a done item', { status: 'done' }, null, 'closed'],
    ['an approved item closed as not planned', { status: 'approved', closed: true }, null, 'closed'],
    [
      'an approved item that waits for the owner',
      { status: 'approved', ownerWait: true },
      null,
      'needs-owner',
    ],
    [
      'an item in progress without its pull request',
      { status: 'in-progress', prs: [40] },
      null,
      'rework-without-pr',
    ],
    ['an approved item with another pull request', { status: 'approved', prs: [41] }, 40, 'pr-not-linked'],
    [
      'an item in progress with another pull request',
      { status: 'in-progress', prs: [41] },
      40,
      'pr-not-linked',
    ],
    [
      'a merged pull request',
      { status: 'in-progress', prs: [40], pull: { state: 'merged' } },
      40,
      'pr-not-open',
    ],
    [
      'a closed pull request',
      { status: 'in-progress', prs: [40], pull: { state: 'closed' } },
      40,
      'pr-not-open',
    ],
    ['a fork’s pull request', { status: 'in-progress', prs: [40], pull: { fork: true } }, 40, 'pr-not-open'],
    [
      'a pull request the console holds no row of',
      { status: 'in-progress', prs: [40], pull: { absent: true } },
      40,
      'pr-not-open',
    ],
    [
      'a pull request whose head names another item',
      { status: 'in-progress', prs: [40], pull: { unnamed: true } },
      40,
      'pr-not-item',
    ],
  ])('judges %s in the insert and in the diagnosis alike', async (_, seed, pr, reason) => {
    const slug = await project();
    const { runId, stepId } = await started(slug);
    await item(slug, 5, seed);
    const check = { items: [5], pr: await prCheckOf(slug, pr, seed) };
    const outcome = await repo.enqueueChildren(
      entriesOf(slug, runId, stepId, [5]),
      { runId, max: 10 },
      undefined,
      check,
    );
    if (reason === null) {
      expect(outcome).toBe('ok');
      expect(await repo.childItemRefusalOf(slug, check)).toBeNull();
      expect(await repo.taskChildrenOf(slug, runId)).toBe(1);
      return;
    }
    const refused = { kind: 'child-item', item: 5, reason, status: seed.status };
    expect(outcome).toEqual(refused);
    expect(await repo.childItemRefusalOf(slug, check)).toEqual(refused);
    expect(await repo.taskChildrenOf(slug, runId)).toBe(0);
  });

  it('refuses the whole batch for one refused item, naming the first in request order', async () => {
    const slug = await project();
    const other = await project();
    const { runId, stepId } = await started(slug);
    await item(slug, 1, { status: 'approved' });
    await item(slug, 2, { status: 'blocked' });
    // The same number in another project is not this project's item.
    await item(other, 3, { status: 'approved' });
    const run = { runId, max: 10 };
    expect(
      await repo.enqueueChildren(entriesOf(slug, runId, stepId, [1, 3, 2]), run, undefined, {
        items: [1, 3, 2],
        pr: null,
      }),
    ).toEqual({ kind: 'child-item', item: 3, reason: 'unknown', status: null });
    expect(await repo.taskChildrenOf(slug, runId)).toBe(0);
  });

  it('takes a status change made before the batch: an item blocked since the step read it is refused', async () => {
    const slug = await project();
    const { runId, stepId } = await started(slug);
    await item(slug, 1, { status: 'approved' });
    const check = { items: [1], pr: null };
    expect(await repo.childItemRefusalOf(slug, check)).toBeNull();
    await env.DB.prepare(`UPDATE items SET status = 'blocked' WHERE project_slug = ?1 AND number = 1`)
      .bind(slug)
      .run();
    expect(
      await repo.enqueueChildren(entriesOf(slug, runId, stepId, [1]), { runId, max: 10 }, undefined, check),
    ).toEqual({ kind: 'child-item', item: 1, reason: 'status', status: 'blocked' });
    expect(await repo.taskChildrenOf(slug, runId)).toBe(0);
  });
});

describe('the run reads', () => {
  it('lists the run’s live jobs, its last step, its child counts and a job’s children by page', async () => {
    const slug = await project();
    const runnerId = await runner(slug);
    const { runId, stepId } = await started(slug);
    const child = (n: number) =>
      enqueued(slug, {
        payload: { items: [n], run: runId },
        parentJobId: stepId,
        dedupeKey: `${slug}:task:${String(n)}`,
      });
    const ids = [await child(1), await child(2), await child(3), await child(4)];
    await claimed(ids[1] ?? '', runnerId, 'claimed');
    await env.DB.prepare(`UPDATE jobs SET state = 'finished', finished_at = ?2 WHERE id = ?1`)
      .bind(ids[2], T0)
      .run();
    await env.DB.prepare(`UPDATE jobs SET state = 'failed', finished_at = ?2 WHERE id = ?1`)
      .bind(ids[3], T0)
      .run();
    await enqueued(slug, { kind: 'chat', role: 'pm' });

    expect((await repo.liveOfRun(slug, runId)).map((job) => job.id)).toEqual([stepId, ids[0], ids[1]]);
    expect((await repo.lastStepOf(slug, runId))?.id).toBe(stepId);
    expect(await repo.childCountsOf(slug, runId)).toEqual({ queued: 1, running: 1, finished: 1, failed: 1 });
    expect(await repo.childCountsOf(slug, ulid('RR'))).toEqual({
      queued: 0,
      running: 0,
      finished: 0,
      failed: 0,
    });

    const first = await repo.childrenOf(slug, stepId, { limit: 2 });
    expect(first.map((job) => job.id)).toEqual(ids.slice(0, 3));
    const rest = await repo.childrenOf(slug, stepId, { limit: 2, after: ids[1] ?? null });
    expect(rest.map((job) => job.id)).toEqual(ids.slice(2));
    expect(
      (await repo.childrenOf(slug, stepId, { limit: 10, state: 'failed' })).map((job) => job.id),
    ).toEqual([ids[3]]);
    expect(await repo.childrenOf(await project(), stepId, { limit: 10 })).toEqual([]);
  });

  it('reads a run’s steps, its children capped per step, its newest move, tally and pr links (#1036)', async () => {
    const slug = await project();
    const runnerId = await runner(slug);
    const { runId, stepId } = await started(slug);
    const kids: string[] = [];
    for (const n of [1, 2, 3]) {
      kids.push(
        await enqueued(slug, {
          payload: { items: [n], run: runId },
          parentJobId: stepId,
          dedupeKey: `${slug}:task:${String(n)}`,
        }),
      );
    }
    await env.DB.prepare(`UPDATE jobs SET state = 'finished', finished_at = ?2 WHERE id = ?1`)
      .bind(stepId, T1)
      .run();
    await env.DB.prepare(`UPDATE jobs SET state = 'cancelled', finished_at = ?2 WHERE id = ?1`)
      .bind(kids[0], T0)
      .run();
    await env.DB.prepare(`UPDATE jobs SET state = 'lost', finished_at = ?2 WHERE id = ?1`)
      .bind(kids[1], T0)
      .run();
    await claimed(kids[2] ?? '', runnerId);
    const second = step(slug, runId, 2);
    expect(await repo.wake(slug, runId, second, audit('job.dispatched', second.id))).toBe('enqueued');

    expect((await repo.stepsOfRun(slug, runId)).map((job) => job.id)).toEqual([second.id, stepId]);
    const two = await repo.childrenOfSteps(slug, [stepId, second.id], 2);
    // One more than asked for, so the caller tells a step that has more.
    expect(two.map((job) => job.id)).toEqual(kids);
    expect((await repo.childrenOfSteps(slug, [stepId], 1)).map((job) => job.id)).toEqual(kids.slice(0, 2));
    expect(await repo.childrenOfSteps(slug, [], 5)).toEqual([]);
    expect(await repo.childrenOfSteps(await project(), [stepId], 5)).toEqual([]);
    expect(await repo.lastMovedAtOf(slug, runId)).toBe(T1);
    expect(await repo.lastMovedAtOf(slug, ulid('RR'))).toBeNull();
    expect(await repo.childTallyOf(slug, runId)).toEqual({ finished: 0, failed: 1, cancelled: 1 });

    const item = await env.DB.prepare(
      `INSERT INTO items (project_slug, number, kind, status, title, created_by_kind, created_by, created_at, updated_at)
       VALUES (?1, 7, 'feature', 'proposed', 't', 'owner', 'owner', ?2, ?2) RETURNING id`,
    )
      .bind(slug, T0)
      .first<{ id: number }>();
    const link = (job: string, number: number) =>
      env.DB.prepare(
        `INSERT INTO item_events (item_id, at, actor_kind, actor, job_id, kind, after)
         VALUES (?1, ?2, 'job', 'dev', ?3, 'pr-linked', ?4)`,
      )
        .bind(
          item?.id,
          T0,
          job,
          JSON.stringify({ number, url: 'https://github.com/acme/x/pull/1', headRef: 'f' }),
        )
        .run();
    await link(kids[2] ?? '', 455);
    await link(kids[0] ?? '', 456);
    const links = await repo.linkedPullRequestsOf(slug, [kids[2] ?? '']);
    expect([...links]).toEqual([[kids[2], 455]]);
    expect((await repo.linkedPullRequestsOf(await project(), kids)).size).toBe(0);
  });

  it('binds every value: a hostile requester is stored as written, never run', async () => {
    const slug = await project();
    const hostile = `job:x'); DELETE FROM jobs; --`;
    const id = await enqueued(slug, { requestedBy: hostile });
    expect((await jobs.findById(id))?.requestedBy).toBe(hostile);
    expect(await jobCount(slug)).toBe(1);
  });
});
