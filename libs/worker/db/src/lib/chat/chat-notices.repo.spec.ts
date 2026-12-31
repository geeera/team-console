import { env } from 'cloudflare:test';
import {
  BUDGET_PAUSER,
  CHAT_NOTICE_LIST_MAX,
  CHAT_NOTICES_PER_HOUR,
  TEAM_CONFIG_SCHEMA,
  isChatNoticeDto,
  type ChatNoticeMode,
} from '@shared/contracts';
import { noticePlacementDb } from '../../testing/notice-placement';
import { JOB_ACTOR, OWNER_ACTOR } from '../../testing/tracker-kit';
import type { NewAuditEvent } from '../accounts/audit.repo';
import { JobsRepo, type JobRecord } from '../jobs/jobs.repo';
import { OrchestrationRepo } from '../jobs/orchestration.repo';
import { FAILURE_STREAK_PAUSER, TeamStateRepo } from '../jobs/team-state.repo';
import { TeamConfigRepo } from '../team-config/team-config.repo';
import { AsksRepo } from '../tracker/asks.repo';
import { ItemsRepo } from '../tracker/items.repo';
import { ChatNoticesRepo } from './chat-notices.repo';

// #1553 slice 5a (ADR 0011 "As built (slice 5a)", threat model N1-N9): the team's notices, directly against D1. Each
// host is run with and without its notice (S1), and every refusal leaves the host's own effect committed (S2).

const T0 = '2026-12-31T10:00:00.000Z';
const LEASE = '2026-12-31T23:00:00.000Z';
const minutes = (n: number, from = T0): string => new Date(Date.parse(from) + n * 60_000).toISOString();

let counter = 0;
const ulid = (tag: string): string => {
  counter += 1;
  return `01M6YSNJ0000000000${tag}${String(counter).padStart(6, '0')}`.slice(0, 26);
};
const LETTERS = 'ABCDEFGHJKMNPQRSTVWXYZ';
const prefixOf = (n: number): string =>
  `N${LETTERS[Math.floor(n / 484) % 22] ?? 'A'}${LETTERS[Math.floor(n / 22) % 22] ?? 'A'}${LETTERS[n % 22] ?? 'A'}`;

const notices = new ChatNoticesRepo(env.DB);
const jobs = new JobsRepo(env.DB);
const orchestration = new OrchestrationRepo(env.DB);

interface Seeded {
  readonly slug: string;
  readonly accountId: string;
}

/** A fresh account and console-tracker project per case: an account stop or a mode never leaks into another case. */
async function project(mode: ChatNoticeMode = 'on'): Promise<Seeded> {
  counter += 1;
  const accountId = ulid('AC');
  const slug = `cn-${String(counter)}`;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO accounts (id, slug, name, entitlements, created_at) VALUES (?1, ?2, 'A', '{"max_concurrency":32}', ?3)`,
    ).bind(accountId, `a-${slug}`, T0),
    env.DB.prepare(
      `INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at, account_id, tracker, key_prefix, chat_notices)
       VALUES (?1, ?2, ?1, 0, ?3, ?4, 'console', ?5, ?6)`,
    ).bind(slug, `acme/${slug}`, T0, accountId, prefixOf(counter), mode),
  ]);
  return { slug, accountId };
}

const auditOf = (p: Seeded, kind: NewAuditEvent['kind'], at = T0): NewAuditEvent => ({
  accountId: p.accountId,
  at,
  actorKind: 'system',
  actor: 'spec',
  kind,
  target: p.slug,
});

interface NoticeRow {
  id: string;
  account_id: string;
  kind: string;
  group_key: string;
  payload: string;
  created_at: string;
  updated_at: string;
}
type ReadRow = Omit<NoticeRow, 'payload'> & { payload: Record<string, unknown> };

async function rowsOf(slug: string): Promise<ReadRow[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, account_id, kind, group_key, payload, created_at, updated_at FROM chat_notices
     WHERE project_slug = ?1 ORDER BY id`,
  )
    .bind(slug)
    .all<NoticeRow>();
  return results.map((row) => ({ ...row, payload: JSON.parse(row.payload) as Record<string, unknown> }));
}

async function count(sql: string, ...params: unknown[]): Promise<number> {
  return (
    (
      await env.DB.prepare(sql)
        .bind(...params)
        .first<{ n: number }>()
    )?.n ?? 0
  );
}

async function stopAccount(p: Seeded): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO account_stops (id, account_id, stopped_at, stopped_by) VALUES (?1, ?2, ?3, 'owner')`,
  )
    .bind(ulid('ST'), p.accountId, T0)
    .run();
}

// --- question.opened ------------------------------------------------------------------------------------------------

let items = 0;
async function item(p: Seeded): Promise<{ id: number; number: number }> {
  items += 1;
  const number = items;
  const repo = new ItemsRepo(env.DB);
  await repo.create(
    p.slug,
    {
      number,
      kind: 'question',
      status: 'proposed',
      severity: null,
      tier: null,
      sprint: null,
      title: `Item ${String(number)}`,
      body: '',
      flags: [],
    },
    OWNER_ACTOR,
    T0,
  );
  const created = await repo.findByNumber(p.slug, number);
  if (created === null) {
    throw new Error('the seeded item is missing');
  }
  return { id: created.id, number };
}

/** The ask route's batch: the ask and its event, then (unless `bare`) the notice's two statements, last. */
function askBatch(
  db: D1Database,
  p: Seeded,
  itemId: number,
  at: string,
  bare = false,
): D1PreparedStatement[] {
  return [
    ...new AsksRepo(db).createStatements(
      p.slug,
      itemId,
      { category: 'scope', ask: 'Which one?', commands: ['approve', 'reject'], recommended: null },
      JOB_ACTOR,
      at,
      null,
    ),
    ...(bare ? [] : new ChatNoticesRepo(db).questionOpenedStatements({ slug: p.slug, itemId, at })),
  ];
}

async function ask(p: Seeded, at: string): Promise<{ itemNumber: number; askId: number }> {
  const target = await item(p);
  await env.DB.batch(askBatch(env.DB, p, target.id, at));
  const askId = await count(`SELECT max(id) AS n FROM asks WHERE item_id = ?1`, target.id);
  return { itemNumber: target.number, askId };
}

const asksOf = (p: Seeded): Promise<number> =>
  count(`SELECT count(*) AS n FROM asks WHERE project_slug = ?1`, p.slug);

describe('question.opened', () => {
  it('starts a group at the first question, keyed by its ask, account and project from the project row', async () => {
    const p = await project();
    const first = await ask(p, T0);
    const [row, ...rest] = await rowsOf(p.slug);
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      account_id: p.accountId,
      kind: 'question.opened',
      group_key: `question:${String(first.askId)}`,
      created_at: T0,
      updated_at: T0,
      payload: {
        events: [{ at: T0, item: first.itemNumber, ask: first.askId, category: 'scope' }],
        count: 1,
      },
    });
  });

  it('grows the open group in place: the same id, a later updated_at, the event and the count', async () => {
    const p = await project();
    await ask(p, T0);
    const [before] = await rowsOf(p.slug);
    const second = await ask(p, minutes(9));
    const rows = await rowsOf(p.slug);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(before?.id);
    expect(rows[0]?.updated_at).toBe(minutes(9));
    expect(rows[0]?.payload['count']).toBe(2);
    expect((rows[0]?.payload['events'] as unknown[])[1]).toMatchObject({
      item: second.itemNumber,
      ask: second.askId,
    });
  });

  it('starts a new group for a question past the window, counted from the group’s first question', async () => {
    const p = await project();
    await ask(p, T0);
    await ask(p, minutes(6));
    // Ten minutes after the first, though only four after the last: a steady trickle keeps no group open for ever.
    await ask(p, minutes(10));
    expect((await rowsOf(p.slug)).map((row) => row.payload['count'])).toEqual([2, 1]);
  });

  it('lists at most CHAT_NOTICE_LIST_MAX events and counts on past them, under the payload bound', async () => {
    const p = await project();
    for (let n = 0; n < CHAT_NOTICE_LIST_MAX + 3; n += 1) {
      await ask(p, minutes(n / 10));
    }
    const rows = await rowsOf(p.slug);
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row?.payload['events']).toHaveLength(CHAT_NOTICE_LIST_MAX);
    expect(row?.payload['count']).toBe(CHAT_NOTICE_LIST_MAX + 3);
    expect(
      isChatNoticeDto({
        id: row?.id,
        kind: row?.kind,
        payload: row?.payload,
        createdAt: row?.created_at,
        updatedAt: row?.updated_at,
      }),
    ).toBe(true);
    // Each event is numbers, an instant and an enum: twenty of them stay far under 0089's 4096-byte CHECK (S2).
    expect(new TextEncoder().encode(JSON.stringify(row?.payload)).byteLength).toBeLessThan(2048);
  });

  it('S2: writes no row while a run is on, on off, on a stopped account or past the hourly cap; the ask stands', async () => {
    const running = await project();
    await env.DB.prepare(
      `INSERT INTO team_state (project_slug, failed_streak, updated_at, orchestrate_run_id, orchestrate_steps)
       VALUES (?1, 0, ?2, ?3, 1)`,
    )
      .bind(running.slug, T0, ulid('RR'))
      .run();
    await ask(running, T0);

    const off = await project('off');
    await ask(off, T0);

    const stopped = await project();
    await stopAccount(stopped);
    await ask(stopped, T0);

    const capped = await project();
    for (let n = 0; n < CHAT_NOTICES_PER_HOUR; n += 1) {
      // Older than the group window and inside the hour: the cap holds whatever wrote them.
      await env.DB.prepare(
        `INSERT INTO chat_notices (id, account_id, project_slug, kind, group_key, payload, created_at, updated_at)
         VALUES (?1, ?2, ?3, 'question.opened', ?4, '{"events":[],"count":0}', ?5, ?5)`,
      )
        .bind(ulid('NT'), capped.accountId, capped.slug, `question:seed${String(n)}`, minutes(-58 + n * 4))
        .run();
    }
    await ask(capped, minutes(1));

    for (const p of [running, off, stopped]) {
      expect(await rowsOf(p.slug)).toEqual([]);
      expect(await asksOf(p)).toBe(1);
    }
    expect(await rowsOf(capped.slug)).toHaveLength(CHAT_NOTICES_PER_HOUR);
    expect(await asksOf(capped)).toBe(1);
  });

  it('writes on quiet: the switch mutes the push, not the line', async () => {
    const p = await project('quiet');
    await ask(p, T0);
    expect(await rowsOf(p.slug)).toHaveLength(1);
  });

  it('S2: an unknown project writes nothing and the batch beside it commits', async () => {
    const p = await project();
    const target = await item(p);
    await env.DB.batch([
      ...askBatch(env.DB, p, target.id, T0, true),
      ...notices.questionOpenedStatements({ slug: 'no-such-project', itemId: target.id, at: T0 }),
    ]);
    expect(await asksOf(p)).toBe(1);
    expect(await count(`SELECT count(*) AS n FROM chat_notices WHERE project_slug = 'no-such-project'`)).toBe(
      0,
    );
  });

  it('S1: the ask’s statements change exactly as many rows with and without the notice', async () => {
    const changesOf = async (drop: boolean): Promise<number[][]> => {
      const p = await project();
      const placement = noticePlacementDb(env.DB, { dropNotices: drop });
      for (const at of [T0, minutes(2), minutes(11)]) {
        const target = await item(p);
        await placement.db.batch(askBatch(placement.db, p, target.id, at));
      }
      expect(placement.noticeStatements()).toBe(6);
      expect(await rowsOf(p.slug)).toHaveLength(drop ? 0 : 2);
      return placement.hostChanges();
    };
    expect(await changesOf(false)).toEqual(await changesOf(true));
  });
});

// --- run.ended, run.waiting -----------------------------------------------------------------------------------------

async function runOf(p: Seeded, steps = 3): Promise<string> {
  const runId = ulid('RR');
  await env.DB.prepare(
    `INSERT INTO team_state (project_slug, failed_streak, updated_at, orchestrate_run_id, orchestrate_steps)
     VALUES (?1, 0, ?2, ?3, ?4)`,
  )
    .bind(p.slug, T0, runId, steps)
    .run();
  return runId;
}

let tokens = 0;
async function runner(p: Seeded, allowed: readonly string[] = []): Promise<string> {
  const id = ulid('RN');
  await env.DB.prepare(
    `INSERT INTO runners (id, account_id, name, public_key_jwk, capabilities, isolation, allowed_projects, version,
       enrolled_at, project_scope)
     VALUES (?1, ?2, 'r', ?3, '{"local":true,"maxConcurrency":8}', 'user', ?4, '0.1.0', ?5, ?6)`,
  )
    .bind(
      id,
      p.accountId,
      JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'x'.repeat(43) }),
      JSON.stringify(allowed),
      T0,
      allowed.length === 0 ? 'all' : 'selected',
    )
    .run();
  return id;
}

/** A job of the run in `state`; a live one with the runner, lease and token 0022 asks for. */
async function runJob(
  p: Seeded,
  runId: string,
  state: 'finished' | 'failed' | 'running',
  itemNumber: number,
  runnerId: string | null = null,
): Promise<string> {
  const id = ulid('JB');
  expect(
    await jobs.enqueue(
      {
        id,
        accountId: p.accountId,
        projectSlug: p.slug,
        kind: 'task',
        role: 'dev',
        payload: { items: [itemNumber], run: runId },
        priority: 1,
        requestedBy: 'spec',
        dedupeKey: null,
        needsLocal: false,
        maxMinutes: 30,
        at: T0,
      },
      auditOf(p, 'job.dispatched'),
    ),
  ).toBe('ok');
  if (state === 'running') {
    tokens += 1;
    await env.DB.prepare(
      `UPDATE jobs SET state = 'running', runner_id = ?2, lease_until = ?3, token_hash = ?4, claimed_at = ?5 WHERE id = ?1`,
    )
      .bind(id, runnerId, LEASE, `cd${tokens.toString(16)}`.padEnd(64, '0'), T0)
      .run();
  } else {
    await env.DB.prepare(`UPDATE jobs SET state = ?2, finished_at = ?3 WHERE id = ?1`)
      .bind(id, state, T0)
      .run();
  }
  return id;
}

const endRun = (
  repo: OrchestrationRepo,
  p: Seeded,
  runId: string,
  at: string,
  reason: 'done' | 'cap' | 'stopped',
) => repo.end(p.slug, runId, at, reason, auditOf(p, 'orchestration.stopped', at));

describe('run.ended', () => {
  it('rides the wake’s end of a run, with the items of the tasks it finished, read in the same statement', async () => {
    const p = await project();
    const runId = await runOf(p, 4);
    await runJob(p, runId, 'finished', 14);
    await runJob(p, runId, 'finished', 12);
    await runJob(p, runId, 'finished', 12);
    await runJob(p, runId, 'failed', 15);
    expect(await endRun(orchestration, p, runId, minutes(1), 'done')).toBe(true);
    const [row, ...rest] = await rowsOf(p.slug);
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      kind: 'run.ended',
      group_key: `run-ended:${runId}`,
      payload: { run: runId, reason: 'done', steps: 4, items: [12, 14], itemCount: 2 },
    });
    // A second end of the same run is no end at all: nothing is written.
    expect(await endRun(orchestration, p, runId, minutes(2), 'cap')).toBe(false);
    expect(await rowsOf(p.slug)).toHaveLength(1);
  });

  it('writes on the step cap, and none when the owner’s graceful stop ended the run (S13)', async () => {
    const capped = await project();
    await endRun(orchestration, capped, await runOf(capped), minutes(1), 'cap');
    expect((await rowsOf(capped.slug))[0]?.payload).toMatchObject({ reason: 'cap', items: [], itemCount: 0 });

    const stopped = await project();
    await endRun(orchestration, stopped, await runOf(stopped), minutes(1), 'stopped');
    expect(await rowsOf(stopped.slug)).toEqual([]);
  });

  it('S13: a run that ends while its account is stopped ends without a notice', async () => {
    const p = await project();
    await stopAccount(p);
    expect(await endRun(orchestration, p, await runOf(p), minutes(1), 'done')).toBe(true);
    expect(await rowsOf(p.slug)).toEqual([]);
  });

  it('S13: the hard Stop still cancels the run’s jobs and writes no notice', async () => {
    const p = await project();
    const runId = await runOf(p);
    const live = await runJob(p, runId, 'running', 7, await runner(p));
    expect(await orchestration.stop(p.slug, runId, minutes(1), auditOf(p, 'orchestration.stopped'))).toEqual({
      stopped: true,
      cancelled: 1,
    });
    expect((await jobs.findInProject(p.slug, live))?.state).toBe('cancelled');
    expect(await rowsOf(p.slug)).toEqual([]);
  });

  it('S2: off writes no row and the run still ends', async () => {
    const p = await project('off');
    expect(await endRun(orchestration, p, await runOf(p), minutes(1), 'done')).toBe(true);
    expect(await rowsOf(p.slug)).toEqual([]);
    expect((await new TeamStateRepo(env.DB).orchestrationOf(p.slug)).runId).toBeNull();
  });

  it('S1: the end’s statements change exactly as many rows with and without the notice', async () => {
    const changesOf = async (drop: boolean): Promise<number[][]> => {
      const p = await project();
      const runId = await runOf(p);
      await runJob(p, runId, 'finished', 3);
      const placement = noticePlacementDb(env.DB, { dropNotices: drop });
      const placed = new OrchestrationRepo(placement.db);
      expect(await endRun(placed, p, runId, minutes(1), 'done')).toBe(true);
      expect(await endRun(placed, p, runId, minutes(2), 'done')).toBe(false);
      expect(placement.noticeStatements()).toBe(2);
      expect(await rowsOf(p.slug)).toHaveLength(drop ? 0 : 1);
      return placement.hostChanges();
    };
    expect(await changesOf(false)).toEqual(await changesOf(true));
  });
});

describe('run.waiting', () => {
  it('writes one notice per wait: a repeated wake of the same step writes nothing, a later step a new row', async () => {
    const p = await project();
    const first = await ask(p, minutes(-30));
    const runId = await runOf(p, 2);
    const notice = { slug: p.slug, runId, step: 2, reason: 'owner' as const, at: minutes(1) };
    expect(await notices.recordRunWaiting(notice)).toBe(true);
    expect(await notices.recordRunWaiting({ ...notice, at: minutes(5) })).toBe(false);
    await env.DB.prepare(`UPDATE team_state SET orchestrate_steps = 3 WHERE project_slug = ?1`)
      .bind(p.slug)
      .run();
    expect(await notices.recordRunWaiting({ ...notice, step: 3, reason: 'step-lost', at: minutes(9) })).toBe(
      true,
    );
    const rows = (await rowsOf(p.slug)).filter((row) => row.kind === 'run.waiting');
    expect(rows.map((row) => [row.group_key, row.payload])).toEqual([
      [
        `run-waiting:${runId}:2`,
        { run: runId, step: 2, reason: 'owner', items: [first.itemNumber], itemCount: 1 },
      ],
      [`run-waiting:${runId}:3`, { run: runId, step: 3, reason: 'step-lost', items: [], itemCount: 0 }],
    ]);
  });

  it('writes none for a moved run, a paused or stopping one, a stopped account or off', async () => {
    const moved = await project();
    await runOf(moved);
    const paused = await project();
    const pausedRun = await runOf(paused);
    await env.DB.prepare(`UPDATE team_state SET paused_at = ?2, paused_by = 'owner' WHERE project_slug = ?1`)
      .bind(paused.slug, T0)
      .run();
    const stopping = await project();
    const stoppingRun = await runOf(stopping);
    await env.DB.prepare(`UPDATE team_state SET orchestrate_stopping_at = ?2 WHERE project_slug = ?1`)
      .bind(stopping.slug, T0)
      .run();
    const stopped = await project();
    const stoppedRun = await runOf(stopped);
    await stopAccount(stopped);
    const off = await project('off');
    const offRun = await runOf(off);
    const cases: [Seeded, string][] = [
      [moved, ulid('RR')],
      [paused, pausedRun],
      [stopping, stoppingRun],
      [stopped, stoppedRun],
      [off, offRun],
    ];
    for (const [p, runId] of cases) {
      const notice = { slug: p.slug, runId, step: 3, reason: 'owner' as const, at: minutes(1) };
      expect(await notices.recordRunWaiting(notice)).toBe(false);
      expect(await rowsOf(p.slug)).toEqual([]);
    }
  });
});

// --- team.paused --------------------------------------------------------------------------------------------------

describe('team.paused on the failure streak', () => {
  const streakOf = async (db: D1Database, p: Seeded, jobId: string): Promise<boolean> => {
    const state = new TeamStateRepo(db);
    let paused = false;
    for (const n of [1, 2, 3, 4]) {
      const at = minutes(n);
      const outcome = await state.recordOutcome(
        p.slug,
        'failed',
        at,
        auditOf(p, 'team.paused', at),
        undefined,
        jobId,
      );
      paused ||= outcome.paused;
    }
    return paused;
  };

  it('writes the pause the third failure made, naming its job, and nothing for the failures around it', async () => {
    const p = await project();
    const jobId = ulid('JB');
    expect(await streakOf(env.DB, p, jobId)).toBe(true);
    expect((await rowsOf(p.slug)).map((row) => [row.group_key, row.payload])).toEqual([
      [`team-paused:${minutes(3)}`, { pausedBy: FAILURE_STREAK_PAUSER, pausedAt: minutes(3), job: jobId }],
    ]);
  });

  it('S2: off pauses the team all the same, with its audit row, and writes no notice', async () => {
    const p = await project('off');
    expect(await streakOf(env.DB, p, ulid('JB'))).toBe(true);
    expect(await rowsOf(p.slug)).toEqual([]);
    expect(
      await count(
        `SELECT count(*) AS n FROM audit_events WHERE kind = 'team.paused' AND target = ?1`,
        p.slug,
      ),
    ).toBe(1);
  });

  it('S1: the outcome’s statements change exactly as many rows with and without the notice', async () => {
    const changesOf = async (drop: boolean): Promise<number[][]> => {
      const p = await project();
      const placement = noticePlacementDb(env.DB, { dropNotices: drop });
      expect(await streakOf(placement.db, p, ulid('JB'))).toBe(true);
      expect(placement.noticeStatements()).toBe(4);
      expect(await rowsOf(p.slug)).toHaveLength(drop ? 0 : 1);
      return placement.hostChanges();
    };
    expect(await changesOf(false)).toEqual(await changesOf(true));
  });
});

describe('team.paused on the budget', () => {
  async function budgeted(mode: ChatNoticeMode = 'on'): Promise<{ p: Seeded; mac: string }> {
    const p = await project(mode);
    const saved = await new TeamConfigRepo(env.DB).save({
      projectSlug: p.slug,
      expectedRevision: 0,
      config: { schema: TEAM_CONFIG_SCHEMA, budget: { monthly_usd: 1 }, access: { source: 'api_key' } },
      diff: [{ path: 'budget.monthly_usd' }],
      reason: null,
      id: ulid('RV'),
      at: T0,
      by: 'owner',
      audit: { ...auditOf(p, 'team-config.changed'), actorKind: 'user', actor: 'owner' },
    });
    expect(saved.kind).toBe('saved');
    return { p, mac: await runner(p, [p.slug]) };
  }

  /** One job claimed and finished at a cost over the month's budget, through `db`. */
  async function overBudget(db: D1Database, p: Seeded, mac: string): Promise<string> {
    const id = ulid('JB');
    await jobs.enqueue(
      {
        id,
        accountId: p.accountId,
        projectSlug: p.slug,
        kind: 'slot-dev',
        role: 'dev',
        payload: {},
        priority: 0,
        requestedBy: 'owner',
        dedupeKey: null,
        needsLocal: false,
        maxMinutes: 30,
        at: T0,
      },
      auditOf(p, 'job.dispatched'),
    );
    tokens += 1;
    const claimed: JobRecord | null = await jobs.claim({
      runnerId: mac,
      accountId: p.accountId,
      local: true,
      tokenHash: `ef${tokens.toString(16)}`.padEnd(64, '0'),
      now: minutes(1),
      leaseUntil: LEASE,
      runnerCap: null,
    });
    expect(claimed?.id).toBe(id);
    const finished = await new JobsRepo(db).finish(
      id,
      mac,
      { result: 'finished', summary: 's', metrics: { total_cost_usd: 2 }, acted: false },
      minutes(2),
      auditOf(p, 'job.finished', minutes(2)),
      { costUsd: 2, pauseAudit: auditOf(p, 'team.paused', minutes(2)) },
    );
    expect(finished).toBe(true);
    return id;
  }

  it('writes the budget stop the finish made, naming its job', async () => {
    const { p, mac } = await budgeted();
    const id = await overBudget(env.DB, p, mac);
    expect((await rowsOf(p.slug)).map((row) => row.payload)).toEqual([
      { pausedBy: BUDGET_PAUSER, pausedAt: minutes(2), job: id },
    ]);
  });

  it('S2: off stops the team on its budget all the same and writes no notice', async () => {
    const { p, mac } = await budgeted('off');
    await overBudget(env.DB, p, mac);
    expect(await rowsOf(p.slug)).toEqual([]);
    expect((await new TeamStateRepo(env.DB).get(p.slug)).pausedBy).toBe(BUDGET_PAUSER);
  });

  it('S1: the finish’s statements change exactly as many rows with and without the notice', async () => {
    const changesOf = async (drop: boolean): Promise<number[][]> => {
      const { p, mac } = await budgeted();
      const placement = noticePlacementDb(env.DB, { dropNotices: drop });
      await overBudget(placement.db, p, mac);
      expect(placement.noticeStatements()).toBe(1);
      expect(await rowsOf(p.slug)).toHaveLength(drop ? 0 : 1);
      return placement.hostChanges();
    };
    expect(await changesOf(false)).toEqual(await changesOf(true));
  });
});

// --- reads, the switch, the schema ----------------------------------------------------------------------------------

describe('reads and the switch', () => {
  it('pages the notices of a window, and says the newest notice, its newest change and the mode', async () => {
    const p = await project();
    await ask(p, T0);
    await ask(p, minutes(4));
    await ask(p, minutes(20));
    const all = await notices.pageOf(p.slug, {});
    expect(all.map((notice) => notice.createdAt)).toEqual([minutes(20), T0]);
    const [newest, oldest] = all;
    expect(await notices.pageOf(p.slug, { after: oldest?.id ?? '' })).toEqual([newest]);
    expect(await notices.pageOf(p.slug, { before: newest?.id ?? '' })).toEqual([oldest]);
    expect(await notices.pageOf(p.slug, { from: newest?.id ?? '' })).toEqual([newest]);
    expect(await notices.pageOf(p.slug, { after: '0'.repeat(26), through: oldest?.id ?? '' })).toEqual([
      oldest,
    ]);
    expect(await notices.statusOf(p.slug)).toEqual({
      mode: 'on',
      latestNoticeId: newest?.id,
      latestNoticeChangedAt: minutes(20),
    });
    expect(await notices.statusOf('no-such-project')).toBeNull();
  });

  it('writes and audits the switch only when it changes', async () => {
    const p = await project();
    const audits = (): Promise<number> =>
      count(`SELECT count(*) AS n FROM audit_events WHERE kind = 'project.updated' AND target = ?1`, p.slug);
    expect(await notices.setMode(p.slug, 'on', auditOf(p, 'project.updated'))).toEqual({
      changed: false,
      mode: 'on',
    });
    expect(await audits()).toBe(0);
    expect(await notices.setMode(p.slug, 'quiet', auditOf(p, 'project.updated'))).toEqual({
      changed: true,
      mode: 'quiet',
    });
    expect(await audits()).toBe(1);
    expect(await notices.setMode('no-such-project', 'off', auditOf(p, 'project.updated'))).toEqual({
      changed: false,
      mode: null,
    });
  });
});

describe('the 0089 guards', () => {
  const insert = (p: Seeded, id: string, kind: string, key: string, accountId = p.accountId) =>
    env.DB.prepare(
      `INSERT INTO chat_notices (id, account_id, project_slug, kind, group_key, payload, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, '{}', ?6, ?6)`,
    )
      .bind(id, accountId, p.slug, kind, key, T0)
      .run();

  it('keep a notice’s identity and admit a payload change whether or not the group is open', async () => {
    const p = await project();
    await ask(p, T0);
    const id = (await rowsOf(p.slug))[0]?.id ?? '';
    for (const set of [`group_key = 'other'`, `kind = 'run.ended'`, `created_at = '${minutes(1)}'`]) {
      await expect(
        env.DB.prepare(`UPDATE chat_notices SET ${set} WHERE id = ?1`).bind(id).run(),
      ).rejects.toThrow(/keeps its identity/);
    }
    await env.DB.prepare(
      `UPDATE chat_notices SET payload = '{"events":[],"count":0}', updated_at = ?2 WHERE id = ?1`,
    )
      .bind(id, minutes(90))
      .run();
    expect((await rowsOf(p.slug))[0]?.updated_at).toBe(minutes(90));
  });

  it('refuse a replace by id or group, an unknown kind, another account and an unknown mode', async () => {
    const p = await project();
    const id = ulid('NT');
    await insert(p, id, 'run.ended', 'run-ended:a');
    await expect(insert(p, id, 'run.ended', 'run-ended:b')).rejects.toThrow(/never replaced/);
    await expect(insert(p, ulid('NT'), 'run.ended', 'run-ended:a')).rejects.toThrow(/never replaced/);
    await expect(insert(p, ulid('NT'), 'run.skipped', 'run-skipped:a')).rejects.toThrow(/FOREIGN KEY/);
    const other = await project();
    await expect(insert(p, ulid('NT'), 'run.ended', 'run-ended:c', other.accountId)).rejects.toThrow(
      /its project's account/,
    );
    await expect(
      env.DB.prepare(`UPDATE projects SET chat_notices = 'loud' WHERE slug = ?1`).bind(p.slug).run(),
    ).rejects.toThrow(/CHECK/);
  });

  it('keep the notices of an account whose deletion is refused (it still holds its projects)', async () => {
    const p = await project();
    await insert(p, ulid('NT'), 'run.ended', 'run-ended:a');
    await expect(
      env.DB.prepare(`DELETE FROM accounts WHERE id = ?1`).bind(p.accountId).run(),
    ).rejects.toThrow(/an account with projects is not deleted/);
    expect(await rowsOf(p.slug)).toHaveLength(1);
  });
});
