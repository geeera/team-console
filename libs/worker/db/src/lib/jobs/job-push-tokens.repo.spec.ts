import { env } from 'cloudflare:test';
import {
  JOB_PUSH_PENDING_SECONDS,
  JOB_PUSH_SETTLE_GRACE_SECONDS,
  JOB_PUSH_TOKENS_PER_HOUR,
  JOB_PUSH_UNKNOWN_TOKENS_MAX,
  type JobPushOutcome,
} from '@shared/contracts';
import type { NewAuditEvent } from '../accounts/audit.repo';
import { JobPushTokensRepo, type JobPushRequest } from './job-push-tokens.repo';
import { JobsRepo, type NewJob } from './jobs.repo';

// #1371 token slice 1 (migration 0076): the push-token rows, directly against D1. The rules a race could break are
// judged inside the INSERT, so these cases race requests, cancel the job under them and check the triggers.

const ACCOUNT = '01M6YSNJ00000000000000PTA1';
const T0 = '2026-12-25T10:00:00.000Z';
const NOW = '2026-12-25T10:05:00.000Z';
const LEASE = '2026-12-25T12:30:00.000Z';
const INSTALLATION = 4242;
const SHA = 'c'.repeat(40);

let counter = 0;
const ulid = (tag: string): string => {
  counter += 1;
  return `01M6YSNJ0000000000${tag}${String(counter).padStart(6, '0')}`.slice(0, 26);
};
const audit = (kind: NewAuditEvent['kind'], target: string): NewAuditEvent => ({
  accountId: ACCOUNT,
  at: NOW,
  actorKind: 'runner',
  actor: 'spec',
  kind,
  target,
});
const plus = (iso: string, seconds: number): string =>
  new Date(Date.parse(iso) + seconds * 1000).toISOString();

const repo = new JobPushTokensRepo(env.DB);
const jobs = new JobsRepo(env.DB);

beforeAll(async () => {
  await env.DB.prepare(
    `INSERT INTO accounts (id, slug, name, entitlements, created_at) VALUES (?1, 'pt-a', 'A', '{"max_concurrency":32}', ?2)`,
  )
    .bind(ACCOUNT, T0)
    .run();
});

interface World {
  readonly slug: string;
  readonly runnerId: string;
  readonly jobId: string;
  readonly run: string;
  readonly repoId: number;
  readonly item: number;
}

/** A project on the console tracker with a live run, an approved item and a runner holding the item's `task` job. */
async function world(): Promise<World> {
  counter += 1;
  const slug = `pt-${String(counter)}`;
  const repoId = 700_000 + counter;
  const run = ulid('RX');
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at, account_id, repo_id, tracker, key_prefix,
         next_item_number)
       VALUES (?1, ?2, ?1, 0, ?3, ?4, ?5, 'console', ?6, 2)`,
    ).bind(
      slug,
      `acme/${slug}`,
      T0,
      ACCOUNT,
      repoId,
      `P${String.fromCharCode(65 + (counter % 26))}${String.fromCharCode(65 + (Math.floor(counter / 26) % 26))}`,
    ),
    env.DB.prepare(
      `INSERT INTO items (project_slug, number, kind, status, title, created_by_kind, created_by, created_at, updated_at,
         approved_at)
       VALUES (?1, 1, 'feature', 'in-progress', 'Item', 'owner', 'owner', ?2, ?2, ?2)`,
    ).bind(slug, T0),
    env.DB.prepare(
      `INSERT INTO team_state (project_slug, updated_at, orchestrate_run_id) VALUES (?1, ?2, ?3)`,
    ).bind(slug, T0, run),
  ]);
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
    payload: { items: [1], role: 'dev', base: 'dev', branchPrefix: 'feature', pr: null, run },
    priority: 2,
    requestedBy: 'spec',
    dedupeKey: null,
    needsLocal: false,
    maxMinutes: 90,
    at: T0,
  };
  expect(await jobs.enqueue(job, audit('job.dispatched', job.id))).toBe('ok');
  await env.DB.prepare(
    `UPDATE jobs SET state = 'running', runner_id = ?2, lease_until = ?3, token_hash = ?4, claimed_at = ?5 WHERE id = ?1`,
  )
    .bind(job.id, runnerId, LEASE, `ab${counter.toString(16).padStart(62, '0')}`, T0)
    .run();
  return { slug, runnerId, jobId: job.id, run, repoId, item: 1 };
}

const archive = (w: World) =>
  env.DB.prepare(`UPDATE projects SET archived_at = ?2 WHERE slug = ?1`).bind(w.slug, NOW).run();

function requestOf(w: World, overrides: Partial<JobPushRequest> = {}): JobPushRequest {
  return {
    tokenId: ulid('TK'),
    jobId: w.jobId,
    accountId: ACCOUNT,
    projectSlug: w.slug,
    runnerId: w.runnerId,
    installationId: INSTALLATION,
    repoId: w.repoId,
    itemNumber: w.item,
    run: w.run,
    base: 'dev',
    branch: `feature/1-job-${w.jobId.toLowerCase()}`,
    now: NOW,
    ...overrides,
  };
}

/** A pending row issued with GitHub's expiry an hour on. */
async function issued(w: World, at = NOW): Promise<string> {
  const request = requestOf(w, { now: at });
  expect((await repo.request(request)).kind).toBe('pending');
  expect(
    await repo.markIssued(request.tokenId, plus(at, 3600), at, audit('job.push-token-minted', w.jobId)),
  ).toBe(true);
  return request.tokenId;
}

async function count(sql: string, ...params: unknown[]): Promise<number> {
  const row = await env.DB.prepare(sql)
    .bind(...params)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** Runs `body` under an open stop of the job's account (#1559), with the job itself left live. */
async function withAccountStopped(jobId: string, body: () => Promise<void>): Promise<void> {
  const stop = ulid('ST');
  await env.DB.prepare(
    `INSERT INTO account_stops (id, account_id, stopped_at, stopped_by)
     SELECT ?2, account_id, ?3, 'owner-1' FROM jobs WHERE id = ?1`,
  )
    .bind(jobId, stop, NOW)
    .run();
  try {
    await body();
  } finally {
    await env.DB.prepare(`UPDATE account_stops SET resumed_at = ?2, resumed_by = 'owner-1' WHERE id = ?1`)
      .bind(stop, NOW)
      .run();
  }
}

describe('request', () => {
  it('stores the branch once and a pending row whose expiry is the mint deadline', async () => {
    const w = await world();
    const request = requestOf(w);
    expect(await repo.request(request)).toEqual({
      kind: 'pending',
      branch: request.branch,
      expectedHead: 'absent',
    });
    expect(await repo.findToken(request.tokenId)).toMatchObject({
      status: 'pending',
      expiresAt: plus(NOW, JOB_PUSH_PENDING_SECONDS),
      repoId: w.repoId,
      branch: request.branch,
      expectedHead: 'absent',
    });
  });

  it('answers the stored branch on a later request, whatever branch that request computed', async () => {
    const w = await world();
    const first = requestOf(w);
    await repo.request(first);
    await repo.withhold(first.tokenId, 'github-error', NOW, audit('job.push-token-withheld', w.jobId));
    const second = await repo.request(requestOf(w, { branch: 'feature/1-other' }));
    expect(second).toMatchObject({ kind: 'pending', branch: first.branch });
  });

  it('lets one of two concurrent requests in and answers the other with the live token', async () => {
    const w = await world();
    const outcomes = await Promise.all([repo.request(requestOf(w)), repo.request(requestOf(w))]);
    expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(['live', 'pending']);
    expect(await count(`SELECT COUNT(*) AS n FROM job_push_tokens WHERE job_id = ?1`, w.jobId)).toBe(1);
  });

  it('frees the job once a pending request passes its deadline unanswered', async () => {
    const w = await world();
    await repo.request(requestOf(w));
    const later = plus(NOW, JOB_PUSH_PENDING_SECONDS + 1);
    expect((await repo.request(requestOf(w, { now: later }))).kind).toBe('pending');
  });

  it('frees the job at once when a token is withheld', async () => {
    const w = await world();
    const first = requestOf(w);
    await repo.request(first);
    expect(
      await repo.withhold(
        first.tokenId,
        'permission-missing',
        NOW,
        audit('job.push-token-withheld', w.jobId),
      ),
    ).toBe(true);
    expect((await repo.request(requestOf(w))).kind).toBe('pending');
  });

  it('refuses past the hourly cap, every attempt counted, and names when the oldest leaves the hour', async () => {
    const w = await world();
    const times: string[] = [];
    for (let n = 0; n < JOB_PUSH_TOKENS_PER_HOUR; n += 1) {
      const at = plus(NOW, n * 60);
      times.push(at);
      const request = requestOf(w, { now: at });
      expect((await repo.request(request)).kind).toBe('pending');
      await repo.withhold(
        request.tokenId,
        'github-unavailable',
        at,
        audit('job.push-token-withheld', w.jobId),
      );
    }
    const at = plus(NOW, JOB_PUSH_TOKENS_PER_HOUR * 60);
    expect(await repo.request(requestOf(w, { now: at }))).toEqual({
      kind: 'rate',
      retryAt: plus(times[0] ?? NOW, 3600),
    });
    expect((await repo.request(requestOf(w, { now: plus(times[0] ?? NOW, 3601) }))).kind).toBe('pending');
  });

  it.each([
    [
      'the job was cancelled',
      `UPDATE jobs SET state = 'cancelled', finished_at = ?2, token_hash = NULL, lease_until = NULL WHERE id = ?1`,
    ],
    ['the lease lapsed', `UPDATE jobs SET lease_until = '2026-12-25T10:01:00.000Z' WHERE id = ?1`],
    [
      'the run ended',
      `UPDATE team_state SET orchestrate_run_id = NULL WHERE project_slug = (SELECT project_slug FROM jobs WHERE id = ?1)`,
    ],
    [
      'the run is stopping',
      `UPDATE team_state SET orchestrate_stopping_at = ?2 WHERE project_slug = (SELECT project_slug FROM jobs WHERE id = ?1)`,
    ],
    [
      'the item was closed',
      `UPDATE items SET status = 'done', closed_at = ?2, closed_reason = 'done' WHERE project_slug = (SELECT project_slug FROM jobs WHERE id = ?1)`,
    ],
    [
      'the item is blocked',
      `UPDATE items SET status = 'blocked' WHERE project_slug = (SELECT project_slug FROM jobs WHERE id = ?1)`,
    ],
  ])('writes nothing when %s between the reads and the insert', async (_case, change) => {
    const w = await world();
    await env.DB.prepare(change.replace('?2', `'${NOW}'`))
      .bind(w.jobId)
      .run();
    expect(await repo.request(requestOf(w))).toEqual({ kind: 'not-admitted' });
    expect(await count(`SELECT COUNT(*) AS n FROM job_push_tokens WHERE job_id = ?1`, w.jobId)).toBe(0);
  });

  it('writes nothing while the account is stopped, and admits the job again once the stop is closed', async () => {
    const w = await world();
    await withAccountStopped(w.jobId, async () => {
      expect(await repo.request(requestOf(w))).toEqual({ kind: 'not-admitted' });
      expect((await repo.factsOf({ id: w.jobId, projectSlug: w.slug, itemNumber: 1 }))?.accountStopped).toBe(
        true,
      );
    });
    expect(await count(`SELECT COUNT(*) AS n FROM job_push_tokens WHERE job_id = ?1`, w.jobId)).toBe(0);
    expect((await repo.factsOf({ id: w.jobId, projectSlug: w.slug, itemNumber: 1 }))?.accountStopped).toBe(
      false,
    );
    expect((await repo.request(requestOf(w))).kind).toBe('pending');
  });

  it('admits nothing for an archived project', async () => {
    const w = await world();
    await archive(w);
    expect(await repo.factsOf({ id: w.jobId, projectSlug: w.slug, itemNumber: 1 })).toBeNull();
    expect(await repo.request(requestOf(w))).toEqual({ kind: 'not-admitted' });
    expect(await count(`SELECT COUNT(*) AS n FROM job_push_tokens WHERE job_id = ?1`, w.jobId)).toBe(0);
  });

  it('refuses another runner, even of the same account', async () => {
    const w = await world();
    const other = await world();
    expect(await repo.request(requestOf(w, { runnerId: other.runnerId }))).toEqual({ kind: 'not-admitted' });
  });

  it('refuses a stored branch of another repository, and a branch name another job holds', async () => {
    const w = await world();
    await repo.request(requestOf(w));
    expect(await repo.request(requestOf(w, { repoId: w.repoId + 1, now: plus(NOW, 120) }))).toEqual({
      kind: 'branch-conflict',
    });
    const other = await world();
    // The repository id is the request's (the project row's): the same name in the same repository is refused.
    const taken = await repo.request(
      requestOf(other, { repoId: w.repoId, branch: `feature/1-job-${w.jobId.toLowerCase()}` }),
    );
    expect(taken).toEqual({ kind: 'branch-conflict' });
    expect((await repo.request(requestOf(other))).kind).toBe('pending');
  });
});

describe('markIssued', () => {
  it('refuses while the account is stopped, though the job is still live, and the row can be withheld', async () => {
    const w = await world();
    const request = requestOf(w);
    await repo.request(request);
    await withAccountStopped(w.jobId, async () => {
      expect(
        await repo.markIssued(request.tokenId, plus(NOW, 3600), NOW, audit('job.push-token-minted', w.jobId)),
      ).toBe(false);
      expect(
        await repo.withhold(
          request.tokenId,
          'account-stopped',
          NOW,
          audit('job.push-token-withheld', w.jobId),
        ),
      ).toBe(true);
    });
    expect(await repo.findToken(request.tokenId)).toMatchObject({
      status: 'withheld',
      failure: 'account-stopped',
    });
  });

  it('refuses while the operator stop is set, and writes no audit row', async () => {
    const w = await world();
    const request = requestOf(w);
    await repo.request(request);
    await env.DB.prepare(
      `INSERT INTO operator_stops (name, stopped_at, reason) VALUES ('job-push-token', '2026-12-25T10:00:00Z', 'drill')`,
    ).run();
    try {
      expect(
        await repo.markIssued(request.tokenId, plus(NOW, 3600), NOW, audit('job.push-token-minted', w.jobId)),
      ).toBe(false);
      expect(
        await repo.withhold(request.tokenId, 'stopped', NOW, audit('job.push-token-withheld', w.jobId)),
      ).toBe(true);
      expect(await repo.findToken(request.tokenId)).toMatchObject({ status: 'withheld', failure: 'stopped' });
    } finally {
      await env.DB.prepare(`DELETE FROM operator_stops`).run();
    }
  });

  it('issues the pending row with GitHub expiry and writes its audit row with it', async () => {
    const w = await world();
    const tokenId = await issued(w);
    expect(await repo.findToken(tokenId)).toMatchObject({ status: 'issued', expiresAt: plus(NOW, 3600) });
    expect(
      await count(
        `SELECT COUNT(*) AS n FROM audit_events WHERE kind = 'job.push-token-minted' AND target = ?1`,
        w.jobId,
      ),
    ).toBe(1);
  });

  it('refuses when the job was cancelled while GitHub minted, and writes no audit row', async () => {
    const w = await world();
    const request = requestOf(w);
    await repo.request(request);
    await env.DB.prepare(
      `UPDATE jobs SET state = 'cancelled', finished_at = ?2, token_hash = NULL, lease_until = NULL WHERE id = ?1`,
    )
      .bind(w.jobId, NOW)
      .run();
    expect(
      await repo.markIssued(request.tokenId, plus(NOW, 3600), NOW, audit('job.push-token-minted', w.jobId)),
    ).toBe(false);
    expect(
      await count(
        `SELECT COUNT(*) AS n FROM audit_events WHERE kind = 'job.push-token-minted' AND target = ?1`,
        w.jobId,
      ),
    ).toBe(0);
    expect(
      await repo.withhold(request.tokenId, 'job-ended', NOW, audit('job.push-token-withheld', w.jobId)),
    ).toBe(true);
    expect(await repo.findToken(request.tokenId)).toMatchObject({ status: 'withheld', failure: 'job-ended' });
  });

  it('refuses when the project was archived while GitHub minted, and writes no audit row', async () => {
    const w = await world();
    const request = requestOf(w);
    await repo.request(request);
    await archive(w);
    expect(
      await repo.markIssued(request.tokenId, plus(NOW, 3600), NOW, audit('job.push-token-minted', w.jobId)),
    ).toBe(false);
    expect(
      await count(
        `SELECT COUNT(*) AS n FROM audit_events WHERE kind = 'job.push-token-minted' AND target = ?1`,
        w.jobId,
      ),
    ).toBe(0);
  });

  it('refuses once the mint deadline passed, so a second request could not have overlapped it unseen', async () => {
    const w = await world();
    const request = requestOf(w);
    await repo.request(request);
    const late = plus(NOW, JOB_PUSH_PENDING_SECONDS + 1);
    expect(
      await repo.markIssued(request.tokenId, plus(NOW, 3600), late, audit('job.push-token-minted', w.jobId)),
    ).toBe(false);
  });
});

describe('settle', () => {
  const settleOf = (
    w: World,
    tokenId: string,
    overrides: Partial<Parameters<JobPushTokensRepo['settle']>[0]> = {},
  ) =>
    repo.settle({
      tokenId,
      jobId: w.jobId,
      runnerId: w.runnerId,
      outcome: 'pushed',
      sha: SHA,
      revoked: true,
      now: plus(NOW, 60),
      audit: audit('job.push-token-settled', w.jobId),
      ...overrides,
    });

  it('records the push, answers the same report again from the row, and refuses a different one', async () => {
    const w = await world();
    const tokenId = await issued(w);
    const first = await settleOf(w, tokenId);
    expect(first).toMatchObject({
      kind: 'settled',
      record: { outcome: 'pushed', pushedSha: SHA, revoked: true },
    });
    expect(await settleOf(w, tokenId)).toMatchObject({ kind: 'replayed' });
    expect(await settleOf(w, tokenId, { outcome: 'unused', sha: null })).toMatchObject({ kind: 'conflict' });
    expect(await settleOf(w, tokenId, { revoked: false })).toMatchObject({ kind: 'conflict' });
    expect(
      await count(
        `SELECT COUNT(*) AS n FROM audit_events WHERE kind = 'job.push-token-settled' AND target = ?1`,
        w.jobId,
      ),
    ).toBe(1);
  });

  it('frees the job for its next token once settled', async () => {
    const w = await world();
    const tokenId = await issued(w);
    expect((await repo.request(requestOf(w, { now: plus(NOW, 30) }))).kind).toBe('live');
    await settleOf(w, tokenId, { now: plus(NOW, 40) });
    expect((await repo.request(requestOf(w, { now: plus(NOW, 50) }))).kind).toBe('pending');
  });

  it('takes the report after the job finished, until the grace after the token expiry', async () => {
    const w = await world();
    const tokenId = await issued(w);
    await env.DB.prepare(
      `UPDATE jobs SET state = 'finished', finished_at = ?2, token_hash = NULL, lease_until = NULL WHERE id = ?1`,
    )
      .bind(w.jobId, plus(NOW, 30))
      .run();
    expect(
      await settleOf(w, tokenId, { now: plus(NOW, 3600 + JOB_PUSH_SETTLE_GRACE_SECONDS) }),
    ).toMatchObject({
      kind: 'settled',
    });
  });

  it('refuses a report later than the grace after the expiry', async () => {
    const w = await world();
    const tokenId = await issued(w);
    expect(await settleOf(w, tokenId, { now: plus(NOW, 3600 + JOB_PUSH_SETTLE_GRACE_SECONDS + 1) })).toEqual({
      kind: 'late',
    });
  });

  it('answers another runner or another job as no token at all, and a withheld row as never issued', async () => {
    const w = await world();
    const tokenId = await issued(w);
    const other = await world();
    expect(await settleOf(w, tokenId, { runnerId: other.runnerId })).toEqual({ kind: 'not-found' });
    expect(await settleOf(w, tokenId, { jobId: other.jobId })).toEqual({ kind: 'not-found' });
    const request = requestOf(other, { now: plus(NOW, 10) });
    await repo.request(request);
    await repo.withhold(request.tokenId, 'github-error', NOW, audit('job.push-token-withheld', other.jobId));
    expect(await settleOf(other, request.tokenId)).toEqual({ kind: 'not-issued' });
  });
});

describe('the expected head of a later push', () => {
  const OTHER_SHA = 'd'.repeat(40);

  async function report(
    w: World,
    tokenId: string,
    outcome: JobPushOutcome,
    at: string,
    sha: string | null = outcome === 'pushed' ? SHA : null,
  ): Promise<void> {
    const settled = await repo.settle({
      tokenId,
      jobId: w.jobId,
      runnerId: w.runnerId,
      outcome,
      sha,
      revoked: outcome !== 'unknown',
      now: at,
      audit: audit('job.push-token-settled', w.jobId),
    });
    expect(settled.kind).toBe('settled');
  }

  it("names the sha of the job's latest reported push, stored in the row as the insert computed it", async () => {
    const w = await world();
    await report(w, await issued(w), 'pushed', plus(NOW, 60));
    const second = requestOf(w, { now: plus(NOW, 120) });
    expect(await repo.request(second)).toMatchObject({ kind: 'pending', expectedHead: SHA });
    expect(await repo.findToken(second.tokenId)).toMatchObject({ expectedHead: SHA });
    expect(
      await repo.markIssued(
        second.tokenId,
        plus(NOW, 3720),
        plus(NOW, 121),
        audit('job.push-token-minted', w.jobId),
      ),
    ).toBe(true);
    await report(w, second.tokenId, 'pushed', plus(NOW, 180), OTHER_SHA);
    expect(await repo.request(requestOf(w, { now: plus(NOW, 240) }))).toMatchObject({
      expectedHead: OTHER_SHA,
    });
  });

  it('keeps the expectation through refused, unused and withheld rows', async () => {
    const w = await world();
    await report(w, await issued(w), 'pushed', plus(NOW, 10));
    await report(w, await issued(w, plus(NOW, 20)), 'refused', plus(NOW, 30));
    await report(w, await issued(w, plus(NOW, 40)), 'unused', plus(NOW, 50));
    const withheld = requestOf(w, { now: plus(NOW, 60) });
    await repo.request(withheld);
    await repo.withhold(
      withheld.tokenId,
      'github-unavailable',
      plus(NOW, 61),
      audit('job.push-token-withheld', w.jobId),
    );
    expect(await repo.request(requestOf(w, { now: plus(NOW, 70) }))).toMatchObject({ expectedHead: SHA });
  });

  it('takes an unknown token as possibly used: the expectation stays, so the remote lease judges the next push', async () => {
    const w = await world();
    await report(w, await issued(w), 'pushed', plus(NOW, 10));
    const lost = await issued(w, plus(NOW, 20));
    await report(w, lost, 'unknown', plus(NOW, 30));
    expect(await repo.findToken(lost)).toMatchObject({ outcome: 'unknown', pushedSha: null, revoked: false });
    expect(await repo.request(requestOf(w, { now: plus(NOW, 60) }))).toMatchObject({ expectedHead: SHA });
  });

  it('counts an unknown token towards the hourly cap', async () => {
    const w = await world();
    for (let n = 0; n < JOB_PUSH_TOKENS_PER_HOUR; n += 1) {
      const outcome = n === 0 ? 'unknown' : 'unused';
      await report(w, await issued(w, plus(NOW, n * 20)), outcome, plus(NOW, n * 20 + 10));
    }
    expect((await repo.request(requestOf(w, { now: plus(NOW, 600) }))).kind).toBe('rate');
  });

  it('gives no further token while two unknown ones have not expired, and one again after the first has', async () => {
    const w = await world();
    for (let n = 0; n < JOB_PUSH_UNKNOWN_TOKENS_MAX; n += 1) {
      await report(w, await issued(w, plus(NOW, n * 60)), 'unknown', plus(NOW, n * 60 + 10));
    }
    expect(await repo.request(requestOf(w, { now: plus(NOW, 600) }))).toEqual({
      kind: 'live',
      until: plus(NOW, 3600),
      tokenId: null,
    });
    expect((await repo.request(requestOf(w, { now: plus(NOW, 3601) }))).kind).toBe('pending');
  });

  it('keeps it too when a push was never reported, so the remote lease refuses the next push', async () => {
    const w = await world();
    await report(w, await issued(w), 'pushed', plus(NOW, 10));
    // Issued, never settled, expired: whatever it did, the next token still expects the last reported sha.
    await issued(w, plus(NOW, 20));
    expect(await repo.request(requestOf(w, { now: plus(NOW, 20 + 3601) }))).toMatchObject({
      expectedHead: SHA,
    });
  });

  it("never counts another job's pushes", async () => {
    const pushed = await world();
    await report(pushed, await issued(pushed), 'pushed', plus(NOW, 10));
    const fresh = await world();
    expect(await repo.request(requestOf(fresh, { now: plus(NOW, 20) }))).toMatchObject({
      expectedHead: 'absent',
    });
  });
});

describe('a live token the runner never received', () => {
  it('names the issued token to the runner that holds the job and owns it', async () => {
    const w = await world();
    const tokenId = await issued(w);
    expect(await repo.request(requestOf(w, { now: plus(NOW, 10) }))).toEqual({
      kind: 'live',
      until: plus(NOW, 3600),
      tokenId,
    });
  });

  it('does not name a pending row: it clears by itself at its deadline', async () => {
    const w = await world();
    await repo.request(requestOf(w));
    expect(await repo.request(requestOf(w, { now: plus(NOW, 10) }))).toMatchObject({
      kind: 'live',
      tokenId: null,
    });
  });

  it('never names the token to another runner, even one that holds the job now', async () => {
    const w = await world();
    await issued(w);
    const other = await world();
    await env.DB.prepare(`UPDATE jobs SET runner_id = ?2 WHERE id = ?1`).bind(w.jobId, other.runnerId).run();
    await env.DB.prepare(`UPDATE runners SET allowed_projects = ?2 WHERE id = ?1`)
      .bind(other.runnerId, JSON.stringify([other.slug, w.slug]))
      .run();
    expect(await repo.request(requestOf(w, { runnerId: other.runnerId, now: plus(NOW, 10) }))).toMatchObject({
      kind: 'live',
      tokenId: null,
    });
    expect(await repo.request(requestOf(w, { now: plus(NOW, 10) }))).toEqual({ kind: 'not-admitted' });
  });

  it('frees the job once the runner settles that token unused and unrevoked', async () => {
    const w = await world();
    const tokenId = await issued(w);
    const settled = await repo.settle({
      tokenId,
      jobId: w.jobId,
      runnerId: w.runnerId,
      outcome: 'unused',
      sha: null,
      revoked: false,
      now: plus(NOW, 20),
      audit: audit('job.push-token-settled', w.jobId),
    });
    expect(settled.kind).toBe('settled');
    expect((await repo.request(requestOf(w, { now: plus(NOW, 30) }))).kind).toBe('pending');
  });
});

describe('migration 0076 guards', () => {
  it('stores no column a token could live in', async () => {
    const { results } = await env.DB.prepare(`SELECT name FROM pragma_table_info('job_push_tokens')`).all<{
      name: string;
    }>();
    expect(results.map((row) => row.name).sort()).toEqual(
      [
        'account_id',
        'branch',
        'expected_head',
        'expires_at',
        'failure',
        'id',
        'installation_id',
        'job_id',
        'outcome',
        'pushed_sha',
        'repo_id',
        'requested_at',
        'revoked',
        'runner_id',
        'settled_at',
        'status',
      ].sort(),
    );
  });

  it('keeps a branch and never deletes a token row', async () => {
    const w = await world();
    const tokenId = await issued(w);
    await expect(
      env.DB.prepare(`UPDATE job_push_branches SET branch = 'feature/1-x' WHERE job_id = ?1`)
        .bind(w.jobId)
        .run(),
    ).rejects.toThrow(/never changes/);
    await expect(
      env.DB.prepare(`DELETE FROM job_push_tokens WHERE id = ?1`).bind(tokenId).run(),
    ).rejects.toThrow(/never deleted/);
    await expect(
      env.DB.prepare(`DELETE FROM job_push_branches WHERE job_id = ?1`).bind(w.jobId).run(),
    ).rejects.toThrow(/never deleted/);
  });

  it('moves a row forward only: a settled report never changes, the request columns never change', async () => {
    const w = await world();
    const tokenId = await issued(w);
    await settleOf0(w, tokenId);
    await expect(
      env.DB.prepare(`UPDATE job_push_tokens SET pushed_sha = ?2 WHERE id = ?1`)
        .bind(tokenId, 'd'.repeat(40))
        .run(),
    ).rejects.toThrow(/only moves forward/);
    const other = await world();
    const pending = requestOf(other);
    await repo.request(pending);
    await expect(
      env.DB.prepare(`UPDATE job_push_tokens SET branch = 'feature/9-x' WHERE id = ?1`)
        .bind(pending.tokenId)
        .run(),
    ).rejects.toThrow(/only moves forward/);
    await expect(
      env.DB.prepare(
        `UPDATE job_push_tokens SET outcome = 'unused', revoked = 1, settled_at = ?2 WHERE id = ?1`,
      )
        .bind(pending.tokenId, NOW)
        .run(),
    ).rejects.toThrow();
  });

  it('refuses a branch outside the gitflow pairs or under the reserved prefix', async () => {
    const w = await world();
    const insert = (base: string, branch: string) =>
      env.DB.prepare(
        `INSERT INTO job_push_branches (job_id, account_id, project_slug, repo_id, item_number, kind, base, branch, created_at)
         VALUES (?1, ?2, ?3, ?4, 1, 'new', ?5, ?6, ?7)`,
      )
        .bind(w.jobId, ACCOUNT, w.slug, w.repoId, base, branch, NOW)
        .run();
    await expect(insert('main', 'feature/1-x')).rejects.toThrow(/CHECK/);
    await expect(insert('dev', 'chore/product-team-1')).rejects.toThrow(/CHECK/);
    await expect(insert('dev', 'feature/1 x')).rejects.toThrow(/CHECK/);
    await expect(insert('dev', 'dev')).rejects.toThrow(/CHECK/);
  });

  it('admits the job-push-token stop beside the setup write, and nothing else', async () => {
    await env.DB.prepare(
      `INSERT INTO operator_stops (name, stopped_at, reason) VALUES ('job-push-token', ?1, 'drill')`,
    )
      .bind('2026-12-25T10:00:00Z')
      .run();
    await expect(
      env.DB.prepare(`INSERT INTO operator_stops (name, stopped_at, reason) VALUES ('anything', ?1, 'drill')`)
        .bind('2026-12-25T10:00:00Z')
        .run(),
    ).rejects.toThrow(/CHECK/);
    await env.DB.prepare(`DELETE FROM operator_stops`).run();
  });
});

async function settleOf0(w: World, tokenId: string): Promise<void> {
  const settled = await repo.settle({
    tokenId,
    jobId: w.jobId,
    runnerId: w.runnerId,
    outcome: 'pushed',
    sha: SHA,
    revoked: true,
    now: plus(NOW, 60),
    audit: audit('job.push-token-settled', w.jobId),
  });
  expect(settled.kind).toBe('settled');
}
