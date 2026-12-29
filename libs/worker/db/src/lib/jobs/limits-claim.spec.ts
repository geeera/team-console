import { env } from 'cloudflare:test';
import { TEAM_CONFIG_SCHEMA } from '@shared/contracts';
import type { NewAuditEvent } from '../accounts/audit.repo';
import { RunnersRepo } from '../runners/runners.repo';
import { runnerCapAdmittedSql } from '../team-config/claim-admission';
import { TeamConfigRepo } from '../team-config/team-config.repo';
import { JobsRepo, type JobRecord } from './jobs.repo';

// #1326 S3 directly against D1: the runner cap term with the limits policy folded in (§4.2), the job-side hold facts
// (§4.3) and `limited` (§4.4). Every case has an account of its own.

const T0 = '2026-12-10T10:00:00.000Z';
const T1 = '2026-12-10T10:05:00.000Z';
const LEASE = '2026-12-10T10:30:00.000Z';
const RESET = '2026-12-10T15:00:00.000Z';

const jobs = new JobsRepo(env.DB);
const runners = new RunnersRepo(env.DB);
const configs = new TeamConfigRepo(env.DB);

let counter = 0;
const ulid = (tag: string): string => {
  counter += 1;
  return `01M7YSNJ00000000000${tag}${String(counter).padStart(5, '0')}`.slice(0, 26);
};

const auditOf = (
  accountId: string,
  kind: NewAuditEvent['kind'],
  target: string | null = null,
): NewAuditEvent => ({
  accountId,
  at: T0,
  actorKind: 'system',
  actor: 'spec',
  kind,
  target,
});

async function account(): Promise<string> {
  const id = ulid('QA');
  await env.DB.prepare(
    `INSERT INTO accounts (id, slug, name, plan, entitlements, created_at)
     VALUES (?1, ?2, 'L', 'team', '{"max_concurrency":32}', ?3)`,
  )
    .bind(id, `lc-${String(counter)}`, T0)
    .run();
  return id;
}

async function project(accountId: string): Promise<string> {
  counter += 1;
  const slug = `lc-${String(counter)}`;
  await env.DB.prepare(
    `INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at, account_id) VALUES (?1, ?2, ?1, 0, ?3, ?4)`,
  )
    .bind(slug, `acme/${slug}`, T0, accountId)
    .run();
  const saved = await configs.save({
    projectSlug: slug,
    expectedRevision: 0,
    config: { schema: TEAM_CONFIG_SCHEMA, access: { source: 'api_key' } },
    diff: [{ path: 'access.source' }],
    reason: null,
    id: ulid('RV'),
    at: T0,
    by: 'owner',
    audit: { ...auditOf(accountId, 'team-config.changed', slug), actorKind: 'user', actor: 'owner' },
  });
  expect(saved.kind).toBe('saved');
  return slug;
}

/** A local runner of the account serving `allowed`, seen at T1 (online), declaring `maxConcurrency`. */
async function runner(
  accountId: string,
  allowed: readonly string[],
  maxConcurrency: number,
): Promise<string> {
  const id = ulid('RN');
  await env.DB.prepare(
    `INSERT INTO runners (id, account_id, name, public_key_jwk, capabilities, isolation, allowed_projects, version,
       enrolled_at, last_seen_at)
     VALUES (?1, ?2, 'r', ?3, ?4, 'user', ?5, '0.1.0', ?6, ?7)`,
  )
    .bind(
      id,
      accountId,
      JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'x'.repeat(43) }),
      JSON.stringify({ local: true, maxConcurrency }),
      JSON.stringify(allowed),
      T0,
      T1,
    )
    .run();
  return id;
}

async function reading(
  runnerId: string,
  accountId: string,
  status: string,
  utilization: number | null,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO runner_limit_readings
       (runner_id, account_id, limit_window, status, utilization, resets_at, limiting, observed_at, received_at)
     VALUES (?1, ?2, 'five_hour', ?3, ?4, ?5, 1, ?6, ?6)`,
  )
    .bind(runnerId, accountId, status, utilization, RESET, T0)
    .run();
}

/** A job of an unknown role, so the preset's `max_parallel` falls to the bound's top and never binds here. */
async function enqueue(accountId: string, slug: string, role = `r${String(counter)}`): Promise<string> {
  const id = ulid('JB');
  const outcome = await jobs.enqueue(
    {
      id,
      accountId,
      projectSlug: slug,
      kind: 'slot-dev',
      role,
      payload: {},
      priority: 0,
      requestedBy: 'owner',
      dedupeKey: null,
      needsLocal: false,
      maxMinutes: 90,
      at: T0,
    },
    auditOf(accountId, 'job.dispatched', slug),
  );
  expect(outcome).toBe('ok');
  return id;
}

let token = 0;
const claimAs = (
  accountId: string,
  runnerId: string,
  runnerCap: number | null,
): Promise<JobRecord | null> => {
  token += 1;
  return jobs.claim({
    runnerId,
    accountId,
    local: true,
    tokenHash: `c${token.toString(16)}`.padEnd(64, '0'),
    now: T1,
    leaseUntil: LEASE,
    runnerCap,
  });
};

describe('the claim’s runner term with the limits policy (#1326 §4.2)', () => {
  it('a cap of 2 with two live jobs claims nothing, while another runner of the account claims', async () => {
    const acct = await account();
    const slug = await project(acct);
    const capped = await runner(acct, [slug], 8);
    const other = await runner(acct, [slug], 8);
    for (let n = 0; n < 3; n += 1) {
      await enqueue(acct, slug);
    }
    expect(await claimAs(acct, capped, 2)).not.toBeNull();
    expect(await claimAs(acct, capped, 2)).not.toBeNull();
    expect(await claimAs(acct, capped, 2)).toBeNull();
    expect(await claimAs(acct, other, null)).not.toBeNull();
  });

  it('never raises the runner’s own cap: maxConcurrency 1 under a policy of 4 takes one', async () => {
    const acct = await account();
    const slug = await project(acct);
    const mac = await runner(acct, [slug], 1);
    await enqueue(acct, slug);
    await enqueue(acct, slug);
    expect(await claimAs(acct, mac, 4)).not.toBeNull();
    expect(await claimAs(acct, mac, 4)).toBeNull();
  });

  it('a cap of 0 writes nothing: the job keeps its attempt count and stays unclaimed', async () => {
    const acct = await account();
    const slug = await project(acct);
    const mac = await runner(acct, [slug], 4);
    const id = await enqueue(acct, slug);
    expect(await claimAs(acct, mac, 0)).toBeNull();
    expect(await jobs.findById(id)).toMatchObject({ state: 'queued', runnerId: null, attempt: 0 });
  });

  it('the term counts claimed and running jobs only and binds the cap through MIN, so NULL means no policy', () => {
    const sql = runnerCapAdmittedSql('me', '?1', '?13');
    expect(sql).toContain(`held.state IN ('claimed', 'running')`);
    expect(sql).toContain('COALESCE(MIN(');
    expect(sql).not.toMatch(/UPDATE|DELETE|cancel/i);
  });
});

describe('hold facts and limited availability (#1326 §4.3, §4.4)', () => {
  it('heldJobFactsOf reads the role, account and admission terms of queued pull jobs only', async () => {
    const acct = await account();
    const slug = await project(acct);
    const mac = await runner(acct, [slug], 4);
    const queued = await enqueue(acct, slug, 'dev');
    const claimedId = await enqueue(acct, slug, 'dev');
    // Higher priority so the claim takes this one.
    await env.DB.prepare(`UPDATE jobs SET priority = 5 WHERE id = ?1`).bind(claimedId).run();
    expect((await claimAs(acct, mac, null))?.id).toBe(claimedId);
    const facts = await jobs.heldJobFactsOf(slug, [queued, claimedId], T1);
    expect(facts).toEqual([
      {
        id: queued,
        needsLocal: false,
        isAccountStopped: false,
        isAdmitted: true,
        roleLive: 1,
        roleMaxParallel: expect.any(Number) as unknown,
        accountInFlight: 1,
        entitledConcurrency: 32,
      },
    ]);
    await env.DB.prepare(
      `INSERT INTO team_state (project_slug, paused_at, paused_by, updated_at) VALUES (?1, ?2, 'owner', ?2)`,
    )
      .bind(slug, T0)
      .run();
    expect((await jobs.heldJobFactsOf(slug, [queued], T1))[0]?.isAdmitted).toBe(false);
  });

  it('eligibleRunnersOf lists the online, unpaused runners serving the project with their live jobs', async () => {
    const acct = await account();
    const slug = await project(acct);
    const mac = await runner(acct, [slug], 3);
    const paused = await runner(acct, [slug], 3);
    await env.DB.prepare(`UPDATE runners SET paused_until = ?2, pause_reason = 'manual' WHERE id = ?1`)
      .bind(paused, RESET)
      .run();
    const away = await runner(acct, [slug], 3);
    await env.DB.prepare(`UPDATE runners SET last_seen_at = ?2 WHERE id = ?1`).bind(away, T0).run();
    await enqueue(acct, slug);
    await claimAs(acct, mac, null);
    // One minute after T1: `away` was last seen six minutes before, past the five-minute online window.
    const later = '2026-12-10T10:06:00.000Z';
    expect(await runners.eligibleRunnersOf(slug, later)).toEqual([
      { id: mac, accountId: acct, isLocal: true, maxConcurrency: 3, live: 1 },
    ]);
  });

  it('limited only when every eligible runner is at zero, until the earliest known reset; a nonzero cap stays ready', async () => {
    const acct = await account();
    const slug = await project(acct);
    const a = await runner(acct, [slug], 2);
    const b = await runner(acct, [slug], 2);
    expect(await runners.availabilityDetailOf(slug, T1)).toEqual({
      availability: 'ready',
      limitedUntil: null,
    });
    await reading(a, acct, 'rejected', 1);
    expect(await runners.availabilityDetailOf(slug, T1)).toEqual({
      availability: 'ready',
      limitedUntil: null,
    });
    // 80 %: the default policy allows 1 — fewer, never `limited` (TD-2).
    await reading(b, acct, 'allowed_warning', 0.8);
    expect(await runners.availabilityDetailOf(slug, T1)).toEqual({
      availability: 'ready',
      limitedUntil: null,
    });
    await reading(b, acct, 'allowed', 0.95);
    expect(await runners.availabilityDetailOf(slug, T1)).toEqual({
      availability: 'limited',
      limitedUntil: RESET,
    });
    expect(await runners.availabilityOf(slug, T1)).toBe('limited');
    // After the reset the readings are stale and cap nothing.
    expect(await runners.availabilityOf(slug, '2026-12-10T15:00:01.000Z')).not.toBe('limited');
  });
});
