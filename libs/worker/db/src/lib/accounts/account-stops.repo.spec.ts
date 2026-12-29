import { env } from 'cloudflare:test';
import { roleOfJobKind } from '@shared/contracts';
import { JobsRepo, type NewJob } from '../jobs/jobs.repo';
import { OrchestrationRepo } from '../jobs/orchestration.repo';
import { AccountStopsRepo, type AccountStopOutcome } from './account-stops.repo';
import type { NewAuditEvent } from './audit.repo';

// #1559, "Stop everything": what a stop cancels and what it holds, in every write that hands out work, against D1.

const T0 = '2026-12-25T10:00:00.000Z';
const T1 = '2026-12-25T10:05:00.000Z';
const LEASE = '2026-12-25T10:30:00.000Z';

let counter = 0;
const ulid = (tag: string): string => {
  counter += 1;
  return `01M6YSNJ0000000000${tag}${String(counter).padStart(6, '0')}`.slice(0, 26);
};

const stops = new AccountStopsRepo(env.DB);
const jobs = new JobsRepo(env.DB);
const runs = new OrchestrationRepo(env.DB);

interface World {
  readonly account: string;
  readonly slug: string;
  readonly runner: string;
}

async function project(account: string, dispatch: 'pull' | 'actions' = 'pull'): Promise<string> {
  const slug = `st-${String((counter += 1))}`;
  await env.DB.prepare(
    `INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at, account_id, dispatch)
     VALUES (?1, ?2, ?1, 0, ?3, ?4, ?5)`,
  )
    .bind(slug, `acme/${slug}`, T0, account, dispatch)
    .run();
  if (dispatch === 'actions') {
    // 0032: the access source follows the stored document, so the document comes first.
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO team_configs (project_slug, revision, config, updated_at, updated_by)
         VALUES (?1, 1, '{"schema":"team-config/v1","access":{"source":"api_key"}}', ?2, 'spec')`,
      ).bind(slug, T0),
      env.DB.prepare(`UPDATE projects SET access_source = 'api_key' WHERE slug = ?1`).bind(slug),
    ]);
  }
  return slug;
}

async function world(): Promise<World> {
  const account = ulid('AC');
  await env.DB.prepare(
    `INSERT INTO accounts (id, slug, name, entitlements, created_at) VALUES (?1, ?2, 'A', '{"max_concurrency":32}', ?3)`,
  )
    .bind(account, `st-acct-${String(counter)}`, T0)
    .run();
  const runner = ulid('RN');
  await env.DB.prepare(
    `INSERT INTO runners (id, account_id, name, public_key_jwk, capabilities, isolation, version, enrolled_at, project_scope)
     VALUES (?1, ?2, 'r', ?3, '{"local":true,"maxConcurrency":8}', 'user', '0.1.0', ?4, 'all')`,
  )
    .bind(runner, account, JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'x'.repeat(43) }), T0)
    .run();
  return { account, slug: await project(account), runner };
}

const audit = (account: string, kind: NewAuditEvent['kind'], target: string): NewAuditEvent => ({
  accountId: account,
  at: T0,
  actorKind: 'system',
  actor: 'spec',
  kind,
  target,
});

function newJob(w: World, overrides: Partial<NewJob> = {}): NewJob {
  return {
    id: ulid('JB'),
    accountId: w.account,
    projectSlug: w.slug,
    kind: 'slot-dev',
    role: roleOfJobKind('slot-dev', null),
    payload: {},
    priority: 2,
    requestedBy: 'spec',
    dedupeKey: null,
    needsLocal: false,
    maxMinutes: 90,
    at: T0,
    ...overrides,
  };
}

async function queued(w: World, overrides: Partial<NewJob> = {}): Promise<string> {
  const job = newJob(w, overrides);
  expect(await jobs.enqueue(job, audit(w.account, 'job.dispatched', job.id))).toBe('ok');
  return job.id;
}

const claim = (w: World) =>
  jobs.claim({
    runnerId: w.runner,
    accountId: w.account,
    local: true,
    tokenHash: crypto.randomUUID().replace(/-/g, '').padEnd(64, '0'),
    now: T0,
    leaseUntil: LEASE,
    runnerCap: null,
  });

const stop = (w: World, at = T1): Promise<AccountStopOutcome> =>
  stops.stop({ id: ulid('ST'), accountId: w.account, at, by: 'owner-1' }, { actorKind: 'user' });

async function resume(w: World): Promise<void> {
  await env.DB.prepare(
    `UPDATE account_stops SET resumed_at = ?2, resumed_by = 'owner-1' WHERE account_id = ?1 AND resumed_at IS NULL`,
  )
    .bind(w.account, T1)
    .run();
}

const rowOf = (id: string) =>
  env.DB.prepare(`SELECT state, token_hash, lease_until, result, stop_id, runner_id FROM jobs WHERE id = ?1`)
    .bind(id)
    .first<Record<string, unknown>>();

async function auditsOf(w: World): Promise<unknown[]> {
  const { results } = await env.DB.prepare(
    `SELECT actor_kind, actor, target, details FROM audit_events WHERE account_id = ?1 AND kind = 'account.stopped' ORDER BY id`,
  )
    .bind(w.account)
    .all<{ actor_kind: string; actor: string; target: string; details: string }>();
  return results.map((row) => ({ ...row, details: JSON.parse(row.details) as unknown }));
}

const step = (w: World, run: string, n: number): NewJob =>
  newJob(w, {
    kind: 'orchestrate',
    role: 'orchestrator',
    payload: { items: [], run, step: n },
    dedupeKey: `${w.slug}:orchestrator`,
  });

function startRun(w: World, run: string) {
  const first = step(w, run, 1);
  return runs.start(
    w.slug,
    run,
    first,
    audit(w.account, 'orchestration.started', w.slug),
    audit(w.account, 'job.dispatched', first.id),
  );
}

describe('AccountStopsRepo.stop', () => {
  it('cancels the work under way with its token and lease, names the stop, and audits it once', async () => {
    const w = await world();
    const id = await queued(w);
    expect((await claim(w))?.id).toBe(id);

    const outcome = await stop(w);
    expect(outcome).toMatchObject({
      opened: true,
      cancelled: 1,
      stop: { stoppedBy: 'owner-1', stoppedAt: T1 },
    });
    expect(await rowOf(id)).toEqual({
      state: 'cancelled',
      token_hash: null,
      lease_until: null,
      result: '{"reason":"account-stopped"}',
      stop_id: outcome.stop.id,
      runner_id: w.runner,
    });
    expect(await auditsOf(w)).toEqual([
      { actor_kind: 'user', actor: 'owner-1', target: w.account, details: { stopId: outcome.stop.id } },
    ]);
  });

  it('cancels the queued children of a running job and holds every other queued job', async () => {
    const w = await world();
    const parent = await queued(w, { priority: 1 });
    await claim(w);
    const child = await queued(w, { parentJobId: parent });
    const other = await queued(w);
    expect((await stop(w)).cancelled).toBe(2);
    expect(await rowOf(child)).toMatchObject({ state: 'cancelled', result: '{"reason":"account-stopped"}' });
    expect(await rowOf(other)).toMatchObject({ state: 'queued', stop_id: null });
  });

  it('cancels an Actions job GitHub was asked to run, and holds one it was not', async () => {
    const w = await world();
    const actions = { ...w, slug: await project(w.account, 'actions') };
    const [sent, waiting] = [await queued(actions), await queued(actions)];
    expect(await jobs.markDispatched(sent, T0)).toBe(true);
    expect((await stop(w)).cancelled).toBe(1);
    expect(await rowOf(sent)).toMatchObject({ state: 'cancelled', runner_id: null });
    expect(await rowOf(waiting)).toMatchObject({ state: 'queued' });
  });

  it('touches no other account', async () => {
    const [w, other] = [await world(), await world()];
    const theirs = await queued(other);
    await claim(other);
    const theirQueued = await queued(other);
    await stop(w);
    expect(await rowOf(theirs)).toMatchObject({ state: 'claimed', stop_id: null });
    expect((await claim(other))?.id).toBe(theirQueued);
  });

  it('answers the open stop to a repeat, writing nothing', async () => {
    const w = await world();
    const first = await stop(w);
    const again = await stop(w, '2026-12-25T11:00:00.000Z');
    expect(again).toEqual({ stop: first.stop, opened: false, cancelled: 0 });
    expect(await auditsOf(w)).toHaveLength(1);
  });

  it('cancels on a repeat a job that became live meanwhile, and audits that', async () => {
    const w = await world();
    const { stop: open } = await stop(w);
    const id = await queued(w);
    // No write of the product can do this while the stop is open; the repeat must still catch it.
    await env.DB.prepare(
      `UPDATE jobs SET state = 'running', runner_id = ?2, lease_until = ?3, token_hash = ?4, claimed_at = ?5 WHERE id = ?1`,
    )
      .bind(id, w.runner, LEASE, 'cd'.padEnd(64, String(counter)), T0)
      .run();
    expect(await stop(w)).toEqual({ stop: open, opened: false, cancelled: 1 });
    expect(await rowOf(id)).toMatchObject({ state: 'cancelled', token_hash: null, stop_id: open.id });
    expect((await auditsOf(w)).at(-1)).toMatchObject({ details: { stopId: open.id, again: true } });
  });

  it('answers one stop to two first presses at once', async () => {
    const w = await world();
    const [a, b] = await Promise.all([stop(w), stop(w)]);
    expect(a.stop.id).toBe(b.stop.id);
    expect([a.opened, b.opened].sort()).toEqual([false, true]);
    expect(await auditsOf(w)).toHaveLength(1);
  });

  it('opens a new stop when the open one is resumed under the press', async () => {
    const w = await world();
    const first = await stop(w);
    const openOf = vi.spyOn(AccountStopsRepo.prototype, 'openOf').mockImplementationOnce(async () => {
      await resume(w);
      return first.stop;
    });
    const second = await stop(w);
    openOf.mockRestore();
    expect(second.opened).toBe(true);
    expect(second.stop.id).not.toBe(first.stop.id);
    expect(await stops.openOf(w.account)).toMatchObject({ id: second.stop.id });
  });

  it('gives up with an error, never a false stop, when every round loses to a resume', async () => {
    const w = await world();
    await stop(w);
    const read = vi.spyOn(AccountStopsRepo.prototype, 'openOf').mockResolvedValue(null);
    try {
      await expect(stop(w)).rejects.toThrow('resumed while it was being stopped');
      expect(read).toHaveBeenCalledTimes(3);
    } finally {
      read.mockRestore();
    }
  });

  it('leaves neither a stop nor an audit row nor a cancelled job when the batch fails', async () => {
    const w = await world();
    const id = await queued(w);
    await claim(w);
    await env.DB.prepare(
      `CREATE TRIGGER spec_cancel_fails BEFORE UPDATE OF stop_id ON jobs BEGIN SELECT RAISE(ABORT, 'spec'); END`,
    ).run();
    try {
      await expect(stop(w)).rejects.toThrow(/spec/);
    } finally {
      await env.DB.prepare('DROP TRIGGER spec_cancel_fails').run();
    }
    expect(await stops.openOf(w.account)).toBeNull();
    expect(await auditsOf(w)).toEqual([]);
    expect(await rowOf(id)).toMatchObject({ state: 'claimed' });
  });

  it('keeps a closed stop closed, and one open stop per account', async () => {
    const w = await world();
    const { stop: open } = await stop(w);
    await expect(
      env.DB.prepare(
        `INSERT INTO account_stops (id, account_id, stopped_at, stopped_by) VALUES (?1, ?2, ?3, 'x')`,
      )
        .bind(ulid('ST'), w.account, T1)
        .run(),
    ).rejects.toThrow(/UNIQUE/);
    await resume(w);
    await expect(
      env.DB.prepare(`UPDATE account_stops SET resumed_at = NULL, resumed_by = NULL WHERE id = ?1`)
        .bind(open.id)
        .run(),
    ).rejects.toThrow(/only ever closed/);
  });
});

describe('AccountStopsRepo.resume', () => {
  const lift = (w: World, stopId: string) =>
    stops.resume({ accountId: w.account, stopId, at: T1, by: 'owner-1' }, { actorKind: 'user' });
  const resumedAudits = async (w: World): Promise<number> =>
    (await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM audit_events WHERE account_id = ?1 AND kind = 'account.resumed'`,
    )
      .bind(w.account)
      .first<number>('n')) ?? 0;

  it('closes the named stop once: of two at a time, one resumes and one audit row is written', async () => {
    const w = await world();
    const { stop: open } = await stop(w);
    const kinds = (await Promise.all([lift(w, open.id), lift(w, open.id)])).map((outcome) => outcome.kind);
    expect(kinds.sort()).toEqual(['already-resumed', 'resumed']);
    expect(await resumedAudits(w)).toBe(1);
    expect(await stops.openOf(w.account)).toBeNull();
  });

  it('writes nothing for an older stop, another account’s, or an unknown one', async () => {
    const [w, other] = [await world(), await world()];
    const { stop: old } = await stop(w);
    await lift(w, old.id);
    const { stop: open } = await stop(w);
    expect(await lift(w, old.id)).toEqual({ kind: 'stop-superseded' });
    expect(await lift(other, open.id)).toEqual({ kind: 'stop-not-found' });
    expect(await lift(w, ulid('ST'))).toEqual({ kind: 'stop-not-found' });
    expect((await stops.openOf(w.account))?.id).toBe(open.id);
    expect([await resumedAudits(w), await resumedAudits(other)]).toEqual([1, 0]);
  });

  it('requeues no job the stop cancelled', async () => {
    const w = await world();
    const id = await queued(w);
    await claim(w);
    const { stop: open } = await stop(w);
    await lift(w, open.id);
    expect(await rowOf(id)).toMatchObject({ state: 'cancelled', token_hash: null, stop_id: open.id });
    expect(await claim(w)).toBeNull();
  });

  it('names the account’s active projects with a run, and no other account’s', async () => {
    const [w, other] = [await world(), await world()];
    const idle = await project(w.account);
    await startRun(w, ulid('RR'));
    await startRun(other, ulid('RR'));
    expect(await runs.runProjectsOfAccount(w.account, 10)).toEqual([w.slug]);
    expect(await runs.runProjectsOfAccount(w.account, 0)).toEqual([]);
    expect(idle).not.toBe(w.slug);
  });
});

describe('an open stop holds all work', () => {
  it('claims nothing until it is resumed', async () => {
    const w = await world();
    const id = await queued(w);
    await stop(w);
    expect(await claim(w)).toBeNull();
    const facts = async () => (await jobs.heldJobFactsOf(w.slug, [id], T0))[0];
    expect(await facts()).toMatchObject({ isAdmitted: false, isAccountStopped: true });
    await resume(w);
    expect(await facts()).toMatchObject({ isAdmitted: true, isAccountStopped: false });
    expect((await claim(w))?.id).toBe(id);
  });

  it('dispatches nothing to GitHub Actions', async () => {
    const w = await world();
    const actions = { ...w, slug: await project(w.account, 'actions') };
    const id = await queued(actions);
    await stop(w);
    expect((await jobs.findDispatchTarget(id, T0))?.admitted).toBe(false);
    expect(await jobs.listDispatchable(T0, 10, { accountId: w.account })).toEqual([]);
    expect(await jobs.markDispatched(id, T0)).toBe(false);
    await resume(w);
    expect(await jobs.listDispatchable(T0, 10, { accountId: w.account })).toEqual([id]);
    expect(await jobs.markDispatched(id, T0)).toBe(true);
  });

  it('starts no run, with or without an earlier one on the project', async () => {
    const w = await world();
    await stop(w);
    expect(await startRun(w, ulid('RR'))).toBe('account-stopped');
    await env.DB.prepare(`INSERT INTO team_state (project_slug, updated_at) VALUES (?1, ?2)`)
      .bind(w.slug, T0)
      .run();
    expect(await startRun(w, ulid('RR'))).toBe('account-stopped');
    expect(
      await env.DB.prepare(`SELECT 1 FROM jobs WHERE project_slug = ?1`).bind(w.slug).first(),
    ).toBeNull();
    await resume(w);
    expect(await startRun(w, ulid('RR'))).toBe('started');
  });

  it('takes no next step and is no stalled run, and keeps the run', async () => {
    const w = await world();
    const run = ulid('RR');
    expect(await startRun(w, run)).toBe('started');
    await claim(w);
    await stop(w);
    const next = step(w, run, 2);
    expect(await runs.wake(w.slug, run, next, audit(w.account, 'job.dispatched', next.id))).toBe('run-moved');
    const stalled = async () => (await runs.stalledRunsOf(100)).map((row) => row.runId);
    expect(await stalled()).not.toContain(run);
    await resume(w);
    expect(await stalled()).toContain(run);
    expect(await runs.wake(w.slug, run, next, audit(w.account, 'job.dispatched', next.id))).toBe('enqueued');
  });
});

describe('OrchestrationRepo.start judges the pause in its own write', () => {
  it('starts nothing on a paused team', async () => {
    const w = await world();
    await env.DB.prepare(
      `INSERT INTO team_state (project_slug, paused_at, paused_by, updated_at) VALUES (?1, ?2, 'owner', ?2)`,
    )
      .bind(w.slug, T0)
      .run();
    expect(await startRun(w, ulid('RR'))).toBe('team-paused');
    expect(
      await env.DB.prepare(`SELECT 1 FROM jobs WHERE project_slug = ?1`).bind(w.slug).first(),
    ).toBeNull();
  });
});
