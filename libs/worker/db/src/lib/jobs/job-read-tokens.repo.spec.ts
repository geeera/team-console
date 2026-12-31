import { env } from 'cloudflare:test';
import {
  JOB_READ_PENDING_SECONDS,
  JOB_READ_SETTLE_GRACE_SECONDS,
  JOB_READ_TOKENS_PER_HOUR,
  JOB_READ_UNKNOWN_TOKENS_MAX,
  type JobReadOutcome,
} from '@shared/contracts';
import type { NewAuditEvent } from '../accounts/audit.repo';
import { JobReadTokensRepo, type JobReadRequest, type JobReadSettleOutcome } from './job-read-tokens.repo';
import { JobsRepo, type NewJob } from './jobs.repo';

// #1695 (migration 0084): the read-token rows, directly against D1. The rules a race could break are judged inside the
// INSERT, so these cases race requests, change the project under them and check the triggers.

const ACCOUNT = '01M6YSNJ00000000000000RTA1';
const T0 = '2026-12-29T10:00:00.000Z';
const NOW = '2026-12-29T10:05:00.000Z';
const LEASE = '2026-12-29T18:00:00.000Z';
const INSTALLATION = 4343;

let counter = 0;
const ulid = (tag: string): string => {
  counter += 1;
  return `01M6YSNJ0000000000${tag}${String(counter).padStart(6, '0')}`;
};
const plus = (iso: string, seconds: number): string =>
  new Date(Date.parse(iso) + seconds * 1000).toISOString();
const EXPIRY = plus(NOW, 3600);
const audit = (kind: NewAuditEvent['kind'], target: string): NewAuditEvent => ({
  accountId: ACCOUNT,
  at: NOW,
  actorKind: 'runner',
  actor: 'spec',
  kind,
  target,
});

const repo = new JobReadTokensRepo(env.DB);
const jobs = new JobsRepo(env.DB);

beforeAll(async () => {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO accounts (id, slug, name, entitlements, created_at) VALUES (?1, 'rt-a', 'A', '{"max_concurrency":32}', ?2)`,
    ).bind(ACCOUNT, T0),
    env.DB.prepare(
      `INSERT INTO installations (provider, installation_id, account_id, account_login, linked_at)
       VALUES ('github', ?1, ?2, 'acme', ?3)`,
    ).bind(String(INSTALLATION), ACCOUNT, T0),
  ]);
});

interface World {
  readonly slug: string;
  readonly runnerId: string;
  readonly jobId: string;
  readonly repoId: number;
}

/** A project on a linked installation and a `user` runner that holds its live chat job. */
async function world(): Promise<World> {
  counter += 1;
  const slug = `rt-${String(counter)}`;
  const repoId = 800_000 + counter;
  await env.DB.prepare(
    `INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at, account_id, repo_id, installation_id)
     VALUES (?1, ?2, ?1, 0, ?3, ?4, ?5, ?6)`,
  )
    .bind(slug, `acme/${slug}`, T0, ACCOUNT, repoId, INSTALLATION)
    .run();
  const runnerId = ulid('RN');
  await env.DB.prepare(
    `INSERT INTO runners (id, account_id, name, public_key_jwk, capabilities, isolation, allowed_projects, version, enrolled_at, project_scope)
     VALUES (?1, ?2, 'r', ?3, '{"local":true,"maxConcurrency":8}', 'user', ?4, '0.1.0', ?5, 'selected')`,
  )
    .bind(
      runnerId,
      ACCOUNT,
      JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'x'.repeat(43) }),
      JSON.stringify([slug]),
      T0,
    )
    .run();
  const job: NewJob = {
    id: ulid('JB'),
    accountId: ACCOUNT,
    projectSlug: slug,
    kind: 'task',
    role: 'dev',
    payload: { items: [1], role: 'dev', base: 'dev', branchPrefix: 'feature', pr: null, run: ulid('RX') },
    priority: 2,
    requestedBy: 'spec',
    dedupeKey: null,
    needsLocal: false,
    maxMinutes: 90,
    at: T0,
  };
  expect(await jobs.enqueue(job, audit('job.dispatched', job.id))).toBe('ok');
  await env.DB.prepare(
    `UPDATE jobs SET state = 'running', attempt = 1, runner_id = ?2, lease_until = ?3, token_hash = ?4, claimed_at = ?5
     WHERE id = ?1`,
  )
    .bind(job.id, runnerId, LEASE, `cd${counter.toString(16).padStart(62, '0')}`, T0)
    .run();
  return { slug, runnerId, jobId: job.id, repoId };
}

const requestOf = (w: World, overrides: Partial<JobReadRequest> = {}): JobReadRequest => ({
  tokenId: ulid('TK'),
  jobId: w.jobId,
  attempt: 1,
  accountId: ACCOUNT,
  projectSlug: w.slug,
  runnerId: w.runnerId,
  installationId: INSTALLATION,
  repoId: w.repoId,
  now: NOW,
  ...overrides,
});

/** A token handed out at `now`, for an hour. */
async function issued(w: World, now = NOW): Promise<string> {
  const request = requestOf(w, { now });
  expect(await repo.request(request)).toEqual({ kind: 'pending' });
  const minted = audit('job.read-token-minted', w.jobId);
  expect(await repo.markIssued(request.tokenId, plus(now, 3600), now, minted)).toBe(true);
  return request.tokenId;
}

const settle = (
  w: World,
  tokenId: string,
  outcome: JobReadOutcome,
  now = plus(NOW, 60),
): Promise<JobReadSettleOutcome> =>
  repo.settle({
    tokenId,
    jobId: w.jobId,
    runnerId: w.runnerId,
    outcome,
    revoked: outcome !== 'unknown',
    now,
    audit: audit('job.read-token-settled', w.jobId),
  });

const mintedAudits = async (w: World): Promise<number> =>
  (await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM audit_events WHERE target = ?1 AND kind = 'job.read-token-minted'`,
  )
    .bind(w.jobId)
    .first<number>('n')) ?? -1;

const archive = (w: World) =>
  env.DB.prepare(`UPDATE projects SET archived_at = ?2 WHERE slug = ?1`).bind(w.slug, NOW).run();

describe('request', () => {
  it('stores a pending row whose expiry is the mint deadline', async () => {
    const w = await world();
    const request = requestOf(w);
    expect(await repo.request(request)).toEqual({ kind: 'pending' });
    expect(await repo.findToken(request.tokenId)).toMatchObject({
      status: 'pending',
      repoId: w.repoId,
      expiresAt: plus(NOW, JOB_READ_PENDING_SECONDS),
    });
  });

  it('lets one of two concurrent requests in', async () => {
    const w = await world();
    const answers = await Promise.all([repo.request(requestOf(w)), repo.request(requestOf(w))]);
    expect(answers.map((answer) => answer.kind).sort()).toEqual(['live', 'pending']);
  });

  it.each<JobReadOutcome>(['fetched', 'failed', 'unused'])(
    'gives an attempt no second token once one was reported %s, and the next attempt one of its own',
    async (outcome) => {
      const w = await world();
      expect((await settle(w, await issued(w), outcome)).kind).toBe('settled');
      expect(await repo.request(requestOf(w, { now: plus(NOW, 120) }))).toEqual({ kind: 'used' });
      await env.DB.prepare(`UPDATE jobs SET attempt = 2 WHERE id = ?1`).bind(w.jobId).run();
      expect(await repo.request(requestOf(w, { attempt: 2, now: plus(NOW, 120) }))).toEqual({
        kind: 'pending',
      });
    },
  );

  it('counts a token never reported: live until its expiry, used from then on', async () => {
    const w = await world();
    const tokenId = await issued(w);
    expect(await repo.request(requestOf(w, { now: plus(NOW, 3599) }))).toEqual({
      kind: 'live',
      until: EXPIRY,
      tokenId,
    });
    expect(await repo.request(requestOf(w, { now: EXPIRY }))).toEqual({ kind: 'used' });
    expect(await repo.request(requestOf(w, { now: plus(EXPIRY, 7200) }))).toEqual({ kind: 'used' });
  });

  it('frees the attempt when an expired token is still reported lost within the grace', async () => {
    const w = await world();
    const tokenId = await issued(w);
    const late = plus(EXPIRY, JOB_READ_SETTLE_GRACE_SECONDS - 1);
    expect((await settle(w, tokenId, 'unknown', late)).kind).toBe('settled');
    expect(await repo.request(requestOf(w, { now: late }))).toEqual({ kind: 'pending' });
  });

  it('gives no further token while the most lost ones allowed have not expired', async () => {
    const w = await world();
    for (let lost = 0; lost < JOB_READ_UNKNOWN_TOKENS_MAX; lost += 1) {
      await settle(w, await issued(w), 'unknown');
    }
    expect(await repo.request(requestOf(w))).toEqual({ kind: 'live', until: EXPIRY, tokenId: null });
    expect(await repo.request(requestOf(w, { now: plus(EXPIRY, 1) }))).toEqual({ kind: 'pending' });
  });

  it('refuses past the hourly cap, withheld requests counted', async () => {
    const w = await world();
    for (let asked = 0; asked < JOB_READ_TOKENS_PER_HOUR; asked += 1) {
      const request = requestOf(w);
      expect(await repo.request(request)).toEqual({ kind: 'pending' });
      const withheld = audit('job.read-token-withheld', w.jobId);
      expect(await repo.withhold(request.tokenId, 'github-error', NOW, withheld)).toBe(true);
    }
    expect(await repo.request(requestOf(w))).toEqual({ kind: 'rate', retryAt: EXPIRY });
  });

  it('admits nothing for an archived project, though its job is still live', async () => {
    const w = await world();
    await archive(w);
    expect(await repo.factsOf(ACCOUNT, w.slug)).toBeNull();
    expect(await repo.request(requestOf(w))).toEqual({ kind: 'not-admitted' });
  });

  it('admits neither another runner, another repository, another installation nor another attempt', async () => {
    const w = await world();
    const other = await world();
    for (const overrides of [
      { runnerId: other.runnerId },
      { repoId: other.repoId },
      { installationId: INSTALLATION + 1 },
      { attempt: 2 },
    ]) {
      expect(await repo.request(requestOf(w, overrides))).toEqual({ kind: 'not-admitted' });
    }
  });
});

describe('markIssued', () => {
  it('writes the audit row with the token', async () => {
    const w = await world();
    await issued(w);
    expect(await mintedAudits(w)).toBe(1);
  });

  it('refuses and writes no audit row when the project was archived while GitHub minted', async () => {
    const w = await world();
    const request = requestOf(w);
    await repo.request(request);
    await archive(w);
    const minted = audit('job.read-token-minted', w.jobId);
    expect(await repo.markIssued(request.tokenId, EXPIRY, NOW, minted)).toBe(false);
    expect(await mintedAudits(w)).toBe(0);
  });

  it('refuses while the operator stop is set', async () => {
    const w = await world();
    const request = requestOf(w);
    await repo.request(request);
    await env.DB.prepare(
      `INSERT INTO operator_stops (name, stopped_at, reason) VALUES ('job-read-token', ?1, 'drill')`,
    )
      .bind(T0)
      .run();
    try {
      const minted = audit('job.read-token-minted', w.jobId);
      expect(await repo.markIssued(request.tokenId, EXPIRY, NOW, minted)).toBe(false);
      expect(await mintedAudits(w)).toBe(0);
    } finally {
      await env.DB.prepare(`DELETE FROM operator_stops`).run();
    }
  });

  it('refuses once the mint deadline passed', async () => {
    const w = await world();
    const request = requestOf(w);
    await repo.request(request);
    const late = plus(NOW, JOB_READ_PENDING_SECONDS + 1);
    const minted = audit('job.read-token-minted', w.jobId);
    expect(await repo.markIssued(request.tokenId, EXPIRY, late, minted)).toBe(false);
  });
});

describe('settle', () => {
  it('answers the same report again from the row and refuses a different one', async () => {
    const w = await world();
    const tokenId = await issued(w);
    expect((await settle(w, tokenId, 'fetched')).kind).toBe('settled');
    expect((await settle(w, tokenId, 'fetched')).kind).toBe('replayed');
    expect((await settle(w, tokenId, 'failed')).kind).toBe('conflict');
  });

  it('refuses a report past the grace, one of a token never issued, and another runner', async () => {
    const w = await world();
    const tokenId = await issued(w);
    const late = plus(EXPIRY, JOB_READ_SETTLE_GRACE_SECONDS + 1);
    expect((await settle(w, tokenId, 'fetched', late)).kind).toBe('late');
    const other = await world();
    expect((await settle({ ...w, runnerId: other.runnerId }, tokenId, 'fetched')).kind).toBe('not-found');
    const pending = requestOf(other);
    await repo.request(pending);
    expect((await settle(other, pending.tokenId, 'fetched')).kind).toBe('not-issued');
  });
});

describe('migration 0084 guards', () => {
  const update = (tokenId: string, set: string) =>
    env.DB.prepare(`UPDATE job_read_tokens SET ${set} WHERE id = ?1`).bind(tokenId).run();

  it('stores no column a token could live in', async () => {
    const { results } = await env.DB.prepare(`SELECT name FROM pragma_table_info('job_read_tokens')`).all<{
      name: string;
    }>();
    expect(results.map((row) => row.name).sort()).toEqual([
      'account_id',
      'attempt',
      'expires_at',
      'failure',
      'id',
      'installation_id',
      'job_id',
      'outcome',
      'repo_id',
      'requested_at',
      'revoked',
      'runner_id',
      'settled_at',
      'status',
    ]);
  });

  it('never deletes a row', async () => {
    const tokenId = await issued(await world());
    await expect(
      env.DB.prepare(`DELETE FROM job_read_tokens WHERE id = ?1`).bind(tokenId).run(),
    ).rejects.toThrow(/never deleted/);
  });

  it.each([
    `repo_id = repo_id + 1`,
    `attempt = 2`,
    `installation_id = 1`,
    `requested_at = '2026-12-29T09:00:00.000Z'`,
    `expires_at = '2027-01-01T00:00:00.000Z'`,
    `status = 'pending'`,
  ])('refuses to change an issued row by %s', async (set) => {
    await expect(update(await issued(await world()), set)).rejects.toThrow(/only moves forward/);
  });

  it('never changes a settled row', async () => {
    const w = await world();
    const tokenId = await issued(w);
    await settle(w, tokenId, 'fetched');
    await expect(update(tokenId, `outcome = 'unused'`)).rejects.toThrow(/only moves forward/);
  });

  it('takes no row for a repository that is not of the project of the job, nor one that does not start pending', async () => {
    const w = await world();
    const insert = (repoId: number, status: string) =>
      env.DB.prepare(
        `INSERT INTO job_read_tokens (id, job_id, attempt, account_id, runner_id, installation_id, repo_id,
           requested_at, status, expires_at)
         VALUES (?1, ?2, 1, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
      )
        .bind(ulid('TK'), w.jobId, ACCOUNT, w.runnerId, INSTALLATION, repoId, NOW, status, EXPIRY)
        .run();
    await expect(insert(w.repoId + 1, 'pending')).rejects.toThrow(/repository of its job/);
    await expect(insert(w.repoId, 'issued')).rejects.toThrow(/starts pending/);
  });
});
