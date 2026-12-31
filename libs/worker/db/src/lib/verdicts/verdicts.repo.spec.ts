import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID, OWNER_USER_ID } from '@shared/contracts';
import type { NewAuditEvent } from '../accounts/audit.repo';
import { RoleKeysRepo } from '../runners/role-keys.repo';
import { AT, seedGitHubProject } from '../../testing/tracker-kit';
import { verdict as verdictRow } from '../../testing/verdict-rows';
import { verdictsInForceSql } from './verdict-in-force';
import { VerdictsRepo, isVerdictCurrent, type NewVerdict } from './verdicts.repo';

// #1102 (2-C S1): migration 0055's guards on `verdicts`, `role_keys.thumbprint`, `projects.gate_source` and
// `pull_requests.head_fork` against a fresh D1, and `VerdictsRepo.record`'s in-batch judgements.

const HEAD = 'a'.repeat(40);
// `jobs.token_hash` is unique among live jobs: each case's job gets its own.
let TOKEN_HASH = '';
const TOKENS = new Map<string, string>();
const LEASE = '2026-11-04T11:00:00.000Z';
const repo = new VerdictsRepo(env.DB);
const keys = new RoleKeysRepo(env.DB);

let counter = 0;
const ulid = (tag: string): string => {
  counter += 1;
  return `01M6YSNJ00000000000${tag}${String(counter).padStart(5, '0')}`.slice(0, 26);
};
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
/** Random base64url text: keys, thumbprints, nonces and signatures never collide between cases. */
const randomBase64url = (length: number): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(length)), (byte) => ALPHABET.charAt(byte % 64)).join('');
const randomHex = (length: number): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(length)), (byte) => (byte % 16).toString(16)).join('');

const audit: NewAuditEvent = {
  accountId: OWNER_ACCOUNT_ID,
  at: AT,
  actorKind: 'job',
  actor: 'job',
  kind: 'verdict.recorded',
  target: 'verdict',
  details: {},
};

async function runner(): Promise<string> {
  const id = ulid('RN');
  await env.DB.prepare(
    `INSERT INTO runners (id, account_id, name, public_key_jwk, isolation, version, enrolled_at)
     VALUES (?1, ?2, 'r', ?3, 'user', '0.1.0', ?4)`,
  )
    .bind(id, OWNER_ACCOUNT_ID, JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'x'.repeat(43) }), AT)
    .run();
  return id;
}

async function roleKey(runnerId: string, role: 'qa' | 'reviewer' | 'security' = 'reviewer'): Promise<number> {
  const outcome = await keys.register(
    {
      runnerId,
      role,
      publicKeyJwk: { kty: 'OKP', crv: 'Ed25519', x: randomBase64url(43) },
      thumbprint: randomBase64url(43),
      at: AT,
    },
    { ...audit, kind: 'runner.role-key-registered' },
  );
  if (outcome.kind !== 'created') {
    throw new Error(`no role key: ${outcome.kind}`);
  }
  return outcome.id;
}

async function job(
  slug: string,
  kind: string,
  runnerId: string | null,
  parent: string | null = null,
  role: 'qa' | 'reviewer' | 'security' = 'reviewer',
  requestedBy = 'owner',
): Promise<string> {
  const id = ulid('JB');
  const live = runnerId !== null;
  if (live) {
    TOKEN_HASH = randomHex(64);
  }
  await env.DB.prepare(
    `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, runner_id, lease_until, token_hash,
       created_at, parent_job_id)
     VALUES (?1, ?2, ?3, ?4, ?11, ?12, ?5, ?6, ?7, ?8, ?9, ?10)`,
  )
    .bind(
      id,
      OWNER_ACCOUNT_ID,
      slug,
      kind,
      live ? 'running' : 'finished',
      runnerId,
      live ? LEASE : null,
      live ? TOKEN_HASH : null,
      AT,
      parent,
      role,
      requestedBy,
    )
    .run();
  if (live) {
    TOKENS.set(id, TOKEN_HASH);
  }
  return id;
}

async function pullRequest(slug: string, number = 5): Promise<number> {
  const row = await env.DB.prepare(
    `INSERT INTO pull_requests (project_slug, external_id, number, title, head_ref, head_sha, base_ref, state, url,
       updated_at, synced_at)
     VALUES (?1, ?2, ?3, 't', 'feature/x', ?4, 'dev', 'open', 'https://github.com/o/r/pull/5', ?5, ?5) RETURNING id`,
  )
    .bind(slug, String(number), number, HEAD, AT)
    .first<{ id: number }>();
  if (row === null) {
    throw new Error('no pull request row');
  }
  return row.id;
}

interface World {
  readonly slug: string;
  readonly pullRequestId: number;
  readonly runnerId: string;
  readonly roleKeyId: number;
  readonly jobId: string;
  readonly tokenHash: string;
}

async function world(): Promise<World> {
  const slug = await seedGitHubProject();
  const pullRequestId = await pullRequest(slug);
  const runnerId = await runner();
  const roleKeyId = await roleKey(runnerId);
  const jobId = await job(slug, 'review', runnerId);
  return { slug, pullRequestId, runnerId, roleKeyId, jobId, tokenHash: TOKEN_HASH };
}

function verdictOf(w: World, overrides: Partial<NewVerdict> = {}): NewVerdict {
  return {
    id: ulid('VD'),
    accountId: OWNER_ACCOUNT_ID,
    projectSlug: w.slug,
    pullRequestId: w.pullRequestId,
    prNumber: 5,
    headSha: HEAD,
    baseRef: 'dev',
    role: 'reviewer',
    verdict: 'approved',
    body: 'Looks right.',
    bodySha256: 'c'.repeat(64),
    jobId: w.jobId,
    runnerId: w.runnerId,
    roleKeyId: w.roleKeyId,
    payload: '{"v":1}',
    signature: randomBase64url(86),
    nonce: randomBase64url(22),
    env: 'team-console:local',
    issuedAt: AT,
    createdAt: AT,
    ...overrides,
  };
}

async function verdictCount(slug: string): Promise<number> {
  const row = await env.DB.prepare(`SELECT count(*) AS n FROM verdicts WHERE project_slug = ?1`)
    .bind(slug)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

async function auditCount(target: string): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT count(*) AS n FROM audit_events WHERE kind = 'verdict.recorded' AND target = ?1`,
  )
    .bind(target)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

describe('VerdictsRepo.record', () => {
  it('records a verdict with its audit row', async () => {
    const w = await world();
    const verdict = verdictOf(w);
    expect(
      await repo.record(verdict, TOKENS.get(verdict.jobId) ?? '', { ...audit, target: verdict.id }),
    ).toBe('recorded');
    expect(await repo.findById(verdict.id)).toMatchObject({
      prNumber: 5,
      role: 'reviewer',
      verdict: 'approved',
    });
    expect(await auditCount(verdict.id)).toBe(1);
    expect(await repo.listForPullRequest(w.pullRequestId)).toHaveLength(1);
  });

  it('answers replay for a nonce used before, writing nothing', async () => {
    const w = await world();
    const first = verdictOf(w);
    expect(await repo.record(first, TOKENS.get(first.jobId) ?? '', { ...audit, target: first.id })).toBe(
      'recorded',
    );
    const again = verdictOf(w, { nonce: first.nonce, jobId: await job(w.slug, 'review', w.runnerId) });
    expect(await repo.record(again, TOKENS.get(again.jobId) ?? '', { ...audit, target: again.id })).toBe(
      'replay',
    );
    expect(await verdictCount(w.slug)).toBe(1);
    expect(await auditCount(again.id)).toBe(0);
  });

  it('answers given for a second verdict of the same job, writing nothing', async () => {
    const w = await world();
    const first = verdictOf(w);
    expect(await repo.record(first, w.tokenHash, { ...audit, target: first.id })).toBe('recorded');
    const second = verdictOf(w, { verdict: 'changes-requested' });
    expect(await repo.record(second, w.tokenHash, { ...audit, target: second.id })).toBe('given');
    expect(await verdictCount(w.slug)).toBe(1);
    expect(await auditCount(second.id)).toBe(0);
    expect(await repo.findByJob(w.jobId)).toMatchObject({ id: first.id, baseRef: 'dev' });
    expect(await repo.findByJob(await job(w.slug, 'review', w.runnerId))).toBeNull();
  });

  it('answers stale when the pull request has another base than the review was given', async () => {
    const w = await world();
    const verdict = verdictOf(w, { baseRef: 'main' });
    expect(await repo.record(verdict, w.tokenHash, { ...audit, target: verdict.id })).toBe('stale');
    expect(await verdictCount(w.slug)).toBe(0);
    expect(await auditCount(verdict.id)).toBe(0);
  });

  it('answers key for a key rotated before the insert', async () => {
    const w = await world();
    await env.DB.prepare(`UPDATE role_keys SET revoked_at = ?2 WHERE id = ?1`).bind(w.roleKeyId, AT).run();
    const verdict = verdictOf(w);
    expect(
      await repo.record(verdict, TOKENS.get(verdict.jobId) ?? '', { ...audit, target: verdict.id }),
    ).toBe('key');
    expect(await verdictCount(w.slug)).toBe(0);
    expect(await auditCount(verdict.id)).toBe(0);
  });

  it('answers key for another role’s key of the same runner', async () => {
    const w = await world();
    const verdict = verdictOf(w, { role: 'qa' });
    expect(
      await repo.record(verdict, TOKENS.get(verdict.jobId) ?? '', { ...audit, target: verdict.id }),
    ).toBe('key');
  });

  it('answers stale when the head moved, binding when the job stopped running', async () => {
    const w = await world();
    await env.DB.prepare(`UPDATE pull_requests SET head_sha = ?2 WHERE id = ?1`)
      .bind(w.pullRequestId, 'd'.repeat(40))
      .run();
    const stale = verdictOf(w);
    expect(await repo.record(stale, TOKENS.get(stale.jobId) ?? '', { ...audit, target: stale.id })).toBe(
      'stale',
    );

    const v = await world();
    await env.DB.prepare(
      `UPDATE jobs SET state = 'finished', finished_at = ?2, token_hash = NULL, lease_until = NULL WHERE id = ?1`,
    )
      .bind(v.jobId, AT)
      .run();
    const finished = verdictOf(v);
    expect(
      await repo.record(finished, TOKENS.get(finished.jobId) ?? '', { ...audit, target: finished.id }),
    ).toBe('binding');
    expect(await verdictCount(w.slug)).toBe(0);
    expect(await verdictCount(v.slug)).toBe(0);
    expect(await auditCount(stale.id)).toBe(0);
    expect(await auditCount(finished.id)).toBe(0);
  });

  it('records nothing on a fork head', async () => {
    const w = await world();
    await env.DB.prepare(`UPDATE pull_requests SET head_fork = 1 WHERE id = ?1`).bind(w.pullRequestId).run();
    const verdict = verdictOf(w);
    expect(
      await repo.record(verdict, TOKENS.get(verdict.jobId) ?? '', { ...audit, target: verdict.id }),
    ).toBe('binding');
    expect(await verdictCount(w.slug)).toBe(0);
  });
});

describe('VerdictsRepo.inForcePerRole', () => {
  it('answers the newest verdict of each role, an older one of the same role left out', async () => {
    const w = await world();
    const older = verdictOf(w, { createdAt: '2026-11-04T10:00:00.000Z' });
    const newer = verdictOf(w, {
      jobId: await job(w.slug, 'review', w.runnerId),
      verdict: 'changes-requested',
      createdAt: '2026-11-04T10:05:00.000Z',
    });
    for (const verdict of [older, newer]) {
      expect(
        await repo.record(verdict, TOKENS.get(verdict.jobId) ?? '', { ...audit, target: verdict.id }),
      ).toBe('recorded');
    }
    const qaKey = await roleKey(w.runnerId, 'qa');
    const qaJob = await job(w.slug, 'review', w.runnerId, null, 'qa');
    const qa = verdictOf(w, { role: 'qa', jobId: qaJob, roleKeyId: qaKey });
    expect(await repo.record(qa, TOKENS.get(qaJob) ?? '', { ...audit, target: qa.id })).toBe('recorded');

    const latest = await repo.inForcePerRole(w.pullRequestId);
    expect(latest.map((v) => [v.role, v.id])).toEqual([
      ['qa', qa.id],
      ['reviewer', newer.id],
    ]);
  });

  it('answers nothing for a pull request without verdicts', async () => {
    const w = await world();
    expect(await repo.inForcePerRole(w.pullRequestId)).toEqual([]);
  });

  // #1567: "changes requested" holds on its commit in every pull request of the project.
  it('answers changes requested of another pull request with the same head, until its head moves', async () => {
    const w = await world();
    const other = await pullRequest(w.slug, 6);
    const by = { runnerId: w.runnerId, keyId: w.roleKeyId };
    const approval = await verdictRow(w.slug, w.pullRequestId, by, '2026-11-04T10:05:00.000Z', 'approved', {
      askedBy: 'run',
    });
    const refusal = await verdictRow(w.slug, other, by, AT, 'changes-requested', { askedBy: 'run' });
    const last = await pullRequest(w.slug, 7);
    const inForce = async (id: number) => (await repo.inForcePerRole(id)).map((v) => v.id);
    for (const id of [w.pullRequestId, other, last]) {
      expect(await inForce(id)).toEqual([refusal]);
    }
    const graph = await repo.inForcePerRoleOfProject(w.slug, AT);
    expect(graph.map((pull) => pull.verdicts.map((v) => [v.verdict, v.current]))).toEqual(
      Array.from({ length: 3 }, () => [['changes-requested', true]]),
    );
    await env.DB.prepare(`UPDATE pull_requests SET head_sha = ?1 WHERE id IN (?2, ?3)`)
      .bind('d'.repeat(40), w.pullRequestId, last)
      .run();
    expect(await inForce(w.pullRequestId)).toEqual([approval]);
    expect(await inForce(last)).toEqual([]);
  });

  it('reads them by commit and by pull request, never the whole table', async () => {
    const { results } = await env.DB.prepare(
      `EXPLAIN QUERY PLAN SELECT v.id FROM pull_requests p CROSS JOIN verdicts v ON v.id IN ${verdictsInForceSql('p')}
       WHERE p.id = 1`,
    ).all<{ detail: string }>();
    const plan = results.map((row) => row.detail).join('\n');
    expect(plan).toContain('verdicts_commit');
    expect(plan).not.toMatch(/SCAN (v|r|w|o)\b/);
  });
});

describe('VerdictsRepo.newestIdOf', () => {
  it('answers the verdict recorded last, whatever its time and role, of that pull request alone', async () => {
    const w = await world();
    expect(await repo.newestIdOf(w.slug, 5)).toBeNull();
    await repo.record(verdictOf(w, { createdAt: '2026-12-02T10:00:00.000Z' }), w.tokenHash, audit);
    const jobId = await job(w.slug, 'review', w.runnerId);
    const last = verdictOf(w, { jobId, createdAt: '2026-12-02T09:00:00.000Z' });
    expect(await repo.record(last, TOKENS.get(jobId) ?? '', audit)).toBe('recorded');
    expect(await repo.newestIdOf(w.slug, 5)).toBe(last.id);
    await pullRequest(w.slug, 6);
    expect(await repo.newestIdOf(w.slug, 6)).toBeNull();
  });
});

describe('VerdictsRepo.inForcePerRoleOfProject', () => {
  it('counts a verdict as current on the head and the base it was given for', async () => {
    const w = await world();
    const verdict = verdictOf(w);
    await repo.record(verdict, w.tokenHash, { ...audit, target: verdict.id });
    const current = async () =>
      (await repo.inForcePerRoleOfProject(w.slug, AT)).flatMap((pull) => pull.verdicts.map((v) => v.current));
    expect(await current()).toEqual([true]);
    await env.DB.prepare(`UPDATE pull_requests SET base_ref = 'main' WHERE id = ?1`)
      .bind(w.pullRequestId)
      .run();
    expect(await current()).toEqual([false]);
  });

  it('answers the changes requested in force, as the gate does, not a later approval of a run', async () => {
    const w = await world();
    const refused = verdictOf(w, { verdict: 'changes-requested', createdAt: '2026-11-04T10:00:00.000Z' });
    const later = verdictOf(w, {
      jobId: await job(w.slug, 'review', w.runnerId, null, 'reviewer', 'job:step'),
      createdAt: '2026-11-04T10:05:00.000Z',
    });
    for (const verdict of [refused, later]) {
      expect(
        await repo.record(verdict, TOKENS.get(verdict.jobId) ?? '', { ...audit, target: verdict.id }),
      ).toBe('recorded');
    }
    const [pull] = await repo.inForcePerRoleOfProject(w.slug, AT);
    expect(pull?.verdicts).toEqual([
      { role: 'reviewer', verdict: 'changes-requested', current: true, createdAt: refused.createdAt },
    ]);
    expect((await repo.inForcePerRole(w.pullRequestId)).map((v) => v.id)).toEqual([refused.id]);
  });

  it('never counts an approval without a base as current', async () => {
    const w = await world();
    const verdict = verdictOf(w);
    await repo.record(verdict, w.tokenHash, { ...audit, target: verdict.id });
    // A Worker from before 0080 writes the column's default.
    await env.DB.prepare(
      `INSERT INTO verdicts (id, account_id, project_slug, pull_request_id, pr_number, head_sha, role, verdict, body,
         body_sha256, job_id, runner_id, role_key_id, payload, signature, nonce, env, issued_at, created_at)
       SELECT ?2, account_id, project_slug, pull_request_id, pr_number, head_sha, role, verdict, body,
         body_sha256, ?3, runner_id, role_key_id, payload, signature, ?4, env, issued_at, '2099-01-01T00:00:00.000Z'
       FROM verdicts WHERE id = ?1`,
    )
      .bind(verdict.id, ulid('VD'), await job(w.slug, 'review', null), 'z'.repeat(22))
      .run();
    const [pull] = await repo.inForcePerRoleOfProject(w.slug, AT);
    expect(pull?.verdicts).toMatchObject([{ createdAt: '2099-01-01T00:00:00.000Z', current: false }]);
  });
});

describe('isVerdictCurrent', () => {
  it.each([
    ['the head and the base', { headSha: HEAD, baseRef: 'dev' }, true],
    ['another head', { headSha: 'd'.repeat(40), baseRef: 'dev' }, false],
    ['another base', { headSha: HEAD, baseRef: 'main' }, false],
    ['no recorded base (a row before 0080)', { headSha: HEAD, baseRef: null }, false],
  ])('judges an approval given for %s', (_name, given, expected) => {
    expect(isVerdictCurrent({ ...given, verdict: 'approved' }, { headSha: HEAD, baseRef: 'dev' })).toBe(
      expected,
    );
  });

  it.each([
    ['its commit onto another base', { headSha: HEAD, baseRef: 'main' }, true],
    ['its commit without a recorded base', { headSha: HEAD, baseRef: null }, true],
    ['another commit', { headSha: 'd'.repeat(40), baseRef: 'dev' }, false],
  ])('judges changes requested on %s', (_name, given, expected) => {
    expect(
      isVerdictCurrent({ ...given, verdict: 'changes-requested' }, { headSha: HEAD, baseRef: 'dev' }),
    ).toBe(expected);
  });
});

describe('VerdictsRepo.ancestorsOf', () => {
  it('walks parent_job_id to the root, nearest first, within the project', async () => {
    const slug = await seedGitHubProject();
    const root = await job(slug, 'orchestrate', null);
    const task = await job(slug, 'task', null, root);
    const review = await job(slug, 'review', null, task);
    expect(await repo.ancestorsOf(slug, review)).toEqual([
      { id: task, kind: 'task' },
      { id: root, kind: 'orchestrate' },
    ]);
    expect(await repo.ancestorsOf(slug, root)).toEqual([]);
    expect(await repo.ancestorsOf(await seedGitHubProject(), review)).toEqual([]);
  });
});

describe('0055 guards', () => {
  it('keeps verdicts append-only: no update, no delete, no replace', async () => {
    const w = await world();
    const verdict = verdictOf(w);
    await repo.record(verdict, TOKENS.get(verdict.jobId) ?? '', { ...audit, target: verdict.id });
    await expect(
      env.DB.prepare(`UPDATE verdicts SET verdict = 'changes-requested' WHERE id = ?1`)
        .bind(verdict.id)
        .run(),
    ).rejects.toThrow(/append-only/);
    await expect(env.DB.prepare(`DELETE FROM verdicts WHERE id = ?1`).bind(verdict.id).run()).rejects.toThrow(
      /append-only/,
    );
    await expect(
      env.DB.prepare(`INSERT OR REPLACE INTO verdicts SELECT * FROM verdicts WHERE id = ?1`)
        .bind(verdict.id)
        .run(),
    ).rejects.toThrow(/append-only|used once|gives one verdict/);
    expect(await verdictCount(w.slug)).toBe(1);
  });

  it('refuses a verdict outside the enum, a body over 16384 bytes and a role that does not review', async () => {
    const w = await world();
    const insert = (verdict: NewVerdict) =>
      repo.record(verdict, TOKENS.get(verdict.jobId) ?? '', { ...audit, target: verdict.id });
    await expect(insert(verdictOf(w, { verdict: 'approve' as 'approved' }))).rejects.toThrow(/CHECK/);
    await expect(insert(verdictOf(w, { body: 'é'.repeat(8193) }))).rejects.toThrow(/CHECK/);
    expect(await insert(verdictOf(w, { body: 'x'.repeat(16384) }))).toBe('recorded');
    // `dev` is no verdict role: no key of it can be live, so the 0055 key trigger refuses it ahead of the CHECK.
    const next = await job(w.slug, 'review', w.runnerId);
    expect(await insert(verdictOf(w, { jobId: next, role: 'dev' as 'qa' }))).toBe('key');
  });

  it('holds gate_source to github or console, github by default, and head_fork to 0, 1 or unknown', async () => {
    const slug = await seedGitHubProject();
    const row = await env.DB.prepare(`SELECT gate_source FROM projects WHERE slug = ?1`)
      .bind(slug)
      .first<{ gate_source: string }>();
    expect(row?.gate_source).toBe('github');
    await env.DB.prepare(`UPDATE projects SET gate_source = 'console' WHERE slug = ?1`).bind(slug).run();
    await expect(
      env.DB.prepare(`UPDATE projects SET gate_source = 'other' WHERE slug = ?1`).bind(slug).run(),
    ).rejects.toThrow(/CHECK/);
    const pr = await pullRequest(slug, 9);
    await env.DB.prepare(`UPDATE pull_requests SET head_fork = 0 WHERE id = ?1`).bind(pr).run();
    await expect(
      env.DB.prepare(`UPDATE pull_requests SET head_fork = 2 WHERE id = ?1`).bind(pr).run(),
    ).rejects.toThrow(/CHECK/);
  });
});
