import { env } from 'cloudflare:test';
import {
  isDecisionLogEntryDto,
  isDecisionLogLinkDto,
  type DecisionLogEntryDto,
  type DecisionLogLinkDto,
} from '@shared/contracts';
import { DecisionLogRepo } from '@worker/db';
import {
  decisionWorld,
  listAs,
  seedDecision,
  seedLink,
  type Caller,
  type DecisionWorld,
} from '../testing/decision-log-kit';
import { enrolRunner, sendAsRunner } from '../testing/runner-kit';
import {
  seedAccount,
  seedAccountProject,
  seedMembership,
  seedSession,
  seedUser,
  sendAsSession,
} from '../testing/session-kit';
import { jobActor, send, sendAsService, slugOf } from '../testing/tracker-kit';

// #1327 S5: «Заменено» — the owner links a decision to the later one that replaces it; nothing is edited or deleted.

const at = (day: number): string => `2026-12-${String(day).padStart(2, '0')}T10:00:00Z`;

function supersedePath(id: number): string {
  return `/api/v1/decisions/${String(id)}/supersede`;
}

function mark(caller: Caller, id: number, supersededBy: unknown, key?: string): Promise<Response> {
  return sendAsSession(
    caller,
    'POST',
    supersedePath(id),
    { supersededBy },
    key === undefined ? {} : { headers: { 'Idempotency-Key': key } },
  );
}

interface Pair {
  readonly world: DecisionWorld;
  readonly earlier: number;
  readonly later: number;
}

/** Two scope decisions of one project, a week apart. */
async function pair(): Promise<Pair> {
  const world = await decisionWorld();
  const earlier = await seedDecision(world.account, world.slug, {
    kind: 'scope',
    decidedAt: at(3),
    number: 7,
  });
  const later = await seedDecision(world.account, world.slug, {
    kind: 'scope',
    decidedAt: at(10),
    number: 7,
  });
  return { world, earlier, later };
}

/** The account's links: storage is shared across this file's tests. */
async function linkCount(accountId: string): Promise<number> {
  const row = await env.DB.prepare('SELECT count(*) AS n FROM decision_log_links WHERE account_id = ?1')
    .bind(accountId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

async function auditRows(
  accountId: string,
): Promise<{ actor_kind: string; target: string; details: string }[]> {
  const { results } = await env.DB.prepare(
    `SELECT actor_kind, target, details FROM audit_events WHERE account_id = ?1 AND kind = 'decision.superseded'`,
  )
    .bind(accountId)
    .all<{ actor_kind: string; target: string; details: string }>();
  return results;
}

/** Every stored column of the two entries, to prove the mark never touches them. */
async function entryRows(ids: readonly number[]): Promise<unknown[]> {
  const { results } = await env.DB.prepare(
    'SELECT * FROM decision_log WHERE id IN (SELECT value FROM json_each(?1)) ORDER BY id',
  )
    .bind(JSON.stringify(ids))
    .all();
  return results;
}

async function problemOf(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

describe('POST /api/v1/decisions/:id/supersede', () => {
  it('links the earlier decision to the later one, audits it, and leaves both entries as they were', async () => {
    const { world, earlier, later } = await pair();
    const before = await entryRows([earlier, later]);
    const response = await mark(world.owner, earlier, later);
    expect(response.status).toBe(201);
    const body: unknown = await response.json();
    expect(isDecisionLogLinkDto(body)).toBe(true);
    expect(body).toMatchObject({ decisionId: earlier, supersededBy: later, reason: '' });
    expect(await entryRows([earlier, later])).toEqual(before);

    const audits = await auditRows(world.account.id);
    expect(audits).toHaveLength(1);
    expect(audits[0]?.actor_kind).toBe('user');
    expect(audits[0]?.target).toBe(String(earlier));
    expect(JSON.parse(audits[0]?.details ?? '{}')).toEqual({ decisionId: earlier, supersededBy: later });

    const entries = (await listAs(world.owner)).decisions;
    const old = entries.find((entry) => entry.id === earlier);
    const replacement = entries.find((entry) => entry.id === later);
    expect(old?.supersededBy).toEqual([
      { id: later, decidedAt: '2026-12-10T10:00:00.000Z', ownerSaid: 'Берём' },
    ]);
    expect(old?.supersededByHidden).toBe(false);
    expect(replacement?.supersedes).toEqual([
      { id: earlier, decidedAt: '2026-12-03T10:00:00.000Z', ownerSaid: 'Берём' },
    ]);
  });

  it('replays the same Idempotency-Key with the first link (200) and writes nothing twice', async () => {
    const { world, earlier, later } = await pair();
    const key = 'supersede-replay-0001';
    const first = await mark(world.owner, earlier, later, key);
    expect(first.status).toBe(201);
    const created = (await first.json()) as DecisionLogLinkDto;
    const again = await mark(world.owner, earlier, later, key);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(created);
    expect(await linkCount(world.account.id)).toBe(1);
    expect(await auditRows(world.account.id)).toHaveLength(1);
    // The key on another mark is refused, never replayed.
    const third = await seedDecision(world.account, world.slug, { kind: 'scope', decidedAt: at(12) });
    const reused = await mark(world.owner, later, third, key);
    expect(reused.status).toBe(422);
    expect(await slugOf(reused)).toBe('idempotency-key-reused');
  });

  it('refuses a second mark on an entry already replaced with 409 and names the replacement', async () => {
    const { world, earlier, later } = await pair();
    const newest = await seedDecision(world.account, world.slug, { kind: 'scope', decidedAt: at(12) });
    expect((await mark(world.owner, earlier, later)).status).toBe(201);
    for (const target of [later, newest]) {
      const repeat = await mark(world.owner, earlier, target);
      expect(repeat.status).toBe(409);
      expect(await slugOf(repeat)).toBe('decision-link-exists');
      const problem = await problemOf(repeat);
      expect(problem['supersededBy']).toBe(later);
      expect(problem['supersededByDecidedAt']).toBe('2026-12-10T10:00:00.000Z');
    }
    expect(await linkCount(world.account.id)).toBe(1);
    // A wrong mark is corrected from the other side: the wrong later decision is itself replaced.
    expect((await mark(world.owner, later, newest)).status).toBe(201);
  });

  it.each([
    ['the entry itself', 'self'],
    ['an earlier decision', 'not-later'],
    ['a decision at the same instant', 'not-later'],
  ])('refuses %s with 422 decision-link-invalid', async (_, reason) => {
    const { world, earlier, later } = await pair();
    const same = await seedDecision(world.account, world.slug, { kind: 'scope', decidedAt: at(10) });
    const [from, to] =
      reason === 'self' ? [earlier, earlier] : _ === 'an earlier decision' ? [later, earlier] : [later, same];
    const response = await mark(world.owner, from ?? 0, to);
    expect(response.status).toBe(422);
    expect(await slugOf(response)).toBe('decision-link-invalid');
    expect(await problemOf(response)).toMatchObject({ field: 'supersededBy', reason });
    expect(await linkCount(world.account.id)).toBe(0);
  });

  it('refuses a later decision of another project with 422 other-project', async () => {
    const { world, earlier } = await pair();
    const other = await seedAccountProject(world.account);
    const elsewhere = await seedDecision(world.account, other.slug, { kind: 'scope', decidedAt: at(12) });
    const response = await mark(world.owner, earlier, elsewhere);
    expect(response.status).toBe(422);
    expect(await problemOf(response)).toMatchObject({ reason: 'other-project' });
  });

  it('keeps accounts apart: another account’s entry is 404, and 422 for an owner of both', async () => {
    const { world, earlier } = await pair();
    const strangerAccount = await seedAccount('Stranger');
    const { slug } = await seedAccountProject(strangerAccount);
    const theirs = await seedDecision(strangerAccount, slug, { kind: 'scope', decidedAt: at(12) });
    const hidden = await mark(world.owner, earlier, theirs);
    expect(hidden.status).toBe(404);
    expect(await slugOf(hidden)).toBe('decision-not-found');
    const fromTheirs = await mark(world.owner, theirs, earlier);
    expect(fromTheirs.status).toBe(404);
    // The same caller owning both accounts sees both entries; the link still never crosses accounts.
    await seedMembership(strangerAccount.id, world.ownerId, 'owner');
    const crossing = await mark(world.owner, earlier, theirs);
    expect(crossing.status).toBe(422);
    expect(await problemOf(crossing)).toMatchObject({ reason: 'other-account' });
    expect(await linkCount(world.account.id)).toBe(0);
  });

  it('answers a missing id, on either side, with the same 404 as a hidden one', async () => {
    const { world, earlier } = await pair();
    for (const response of [
      await mark(world.owner, 99_999_999, earlier),
      await mark(world.owner, earlier, 99_999_999),
    ]) {
      expect(response.status).toBe(404);
      expect(await slugOf(response)).toBe('decision-not-found');
    }
  });

  it('refuses a member: 403 on an entry they see, 404 on one they do not', async () => {
    const { world, earlier, later } = await pair();
    const money = await seedDecision(world.account, world.slug, { kind: 'money', decidedAt: at(1) });
    const visible = await mark(world.member, earlier, later);
    expect(visible.status).toBe(403);
    expect(await slugOf(visible)).toBe('account-owner-only');
    const hidden = await mark(world.member, money, later);
    expect(hidden.status).toBe(404);
    expect(await slugOf(hidden)).toBe('decision-not-found');
    expect(await linkCount(world.account.id)).toBe(0);
  });

  it('refuses a job token, a runner token and the service identity, and writes nothing', async () => {
    const { world, earlier, later } = await pair();
    const job = await send(
      'POST',
      supersedePath(earlier),
      { supersededBy: later },
      {
        job: { ...jobActor('pm'), projectSlug: world.slug },
      },
    );
    expect(job.status).toBe(403);
    const runner = await enrolRunner(world.account.id, {
      as: { userId: world.ownerId, cookie: world.owner.cookie, account: world.account },
    });
    const byRunner = await sendAsRunner(runner, 'POST', supersedePath(earlier), { supersededBy: later });
    // A runner's JWT opens `/runner/*` only: the auth seam turns it away before any account route.
    expect([401, 403]).toContain(byRunner.status);
    const service = await sendAsService('POST', supersedePath(earlier), { supersededBy: later });
    expect(service.status).toBe(403);
    expect(await slugOf(service)).toBe('owner-only');
    expect(await linkCount(world.account.id)).toBe(0);
  });

  it('refuses a request without an Idempotency-Key, a malformed body or id', async () => {
    const { world, earlier, later } = await pair();
    const noKey = await sendAsSession(
      world.owner,
      'POST',
      supersedePath(earlier),
      { supersededBy: later },
      {
        headers: { 'Idempotency-Key': '' },
      },
    );
    expect(noKey.status).toBe(400);
    for (const body of [
      {},
      { supersededBy: '2' },
      { supersededBy: later, reason: 'x'.repeat(501) },
      { later },
    ]) {
      const response = await sendAsSession(world.owner, 'POST', supersedePath(earlier), body);
      expect(response.status).toBe(422);
      expect(await slugOf(response)).toBe('query-invalid');
    }
    const badId = await sendAsSession(world.owner, 'POST', '/api/v1/decisions/0/supersede', {
      supersededBy: later,
    });
    expect(badId.status).toBe(422);
  });

  it('stores a duplicate refused by 0068’s triggers as `exists`, never through a conflict clause', async () => {
    const { world, earlier, later } = await pair();
    const newest = await seedDecision(world.account, world.slug, { kind: 'scope', decidedAt: at(12) });
    const repo = new DecisionLogRepo(env.DB);
    const link = {
      accountId: world.account.id,
      decisionId: earlier,
      supersededBy: later,
      reason: '',
      linkedBy: world.ownerId,
      linkedAt: '2026-12-11T10:00:00.000Z',
      idempotencyKey: 'repo-key-0001',
    };
    const audit = {
      accountId: world.account.id,
      at: link.linkedAt,
      actorKind: 'user',
      actor: world.ownerId,
      kind: 'decision.superseded',
      target: String(earlier),
    } as const;
    expect((await repo.supersede(link, audit)).kind).toBe('linked');
    // Another entry under the same key: the no-replace trigger refuses it.
    expect((await repo.supersede({ ...link, decisionId: later, supersededBy: newest }, audit)).kind).toBe(
      'exists',
    );
    // A second replacement of the same entry: the conditional insert writes nothing.
    expect(
      (await repo.supersede({ ...link, supersededBy: newest, idempotencyKey: 'repo-key-0002' }, audit)).kind,
    ).toBe('already-superseded');
    expect(await linkCount(world.account.id)).toBe(1);
    expect(await auditRows(world.account.id)).toHaveLength(1);
  });
});

describe('«Заменено» hardening (#1445)', () => {
  it('judges ownership before a replay: a former owner never reads back its own link', async () => {
    const { world, earlier, later } = await pair();
    const formerId = await seedUser('former-owner');
    await seedMembership(world.account.id, formerId, 'owner');
    const former = { cookie: await seedSession(formerId) };
    const key = 'supersede-former-0001';
    expect((await mark(former, earlier, later, key)).status).toBe(201);
    await env.DB.prepare(`UPDATE account_members SET role = 'member' WHERE account_id = ?1 AND user_id = ?2`)
      .bind(world.account.id, formerId)
      .run();
    const replay = await mark(former, earlier, later, key);
    expect(replay.status).toBe(403);
    expect(await slugOf(replay)).toBe('account-owner-only');
  });

  it('refuses, in the schema too, a link across projects or between decisions of the same instant', async () => {
    const { world, earlier } = await pair();
    const sameInstant = await seedDecision(world.account, world.slug, { kind: 'scope', decidedAt: at(3) });
    const { slug: otherSlug } = await seedAccountProject(world.account);
    const otherProject = await seedDecision(world.account, otherSlug, { kind: 'scope', decidedAt: at(20) });
    for (const supersededBy of [sameInstant, otherProject]) {
      await expect(
        env.DB.prepare(
          `INSERT INTO decision_log_links (account_id, decision_id, superseded_by, reason, linked_by, linked_at)
           VALUES (?1, ?2, ?3, '', ?4, '2026-12-21T10:00:00.000Z')`,
        )
          .bind(world.account.id, earlier, supersededBy, world.ownerId)
          .run(),
      ).rejects.toThrow(/one project, the later replacing the earlier/);
    }
    expect(await linkCount(world.account.id)).toBe(0);
  });
});

describe('«Заменено» seen by a member (#1327 UX TD4)', () => {
  it('flags an entry replaced by a later one the member may not see, and names nothing of it', async () => {
    const world = await decisionWorld();
    const scope = await seedDecision(world.account, world.slug, { kind: 'scope', decidedAt: at(3) });
    const money = await seedDecision(world.account, world.slug, {
      kind: 'money',
      ownerSaid: 'Платный план',
      decidedAt: at(10),
    });
    await seedLink(world, scope, money);

    const member = await sendAsSession(world.member, 'GET', `/api/v1/decisions/${String(scope)}`);
    const text = await member.text();
    const entry: unknown = JSON.parse(text);
    expect(isDecisionLogEntryDto(entry)).toBe(true);
    expect(entry).toMatchObject({ supersededBy: [], supersededByHidden: true });
    expect(text).not.toContain('2026-12-10');
    expect(text).not.toContain(`"id":${String(money)}`);
    expect(text).not.toContain('Платный');

    const list = (await listAs(world.member)).decisions;
    expect(list.map((row: DecisionLogEntryDto) => row.id)).toEqual([scope]);
    expect(list[0]?.supersededByHidden).toBe(true);

    const owner = await sendAsSession(world.owner, 'GET', `/api/v1/decisions/${String(scope)}`);
    expect(await owner.json()).toMatchObject({
      supersededBy: [{ id: money, decidedAt: '2026-12-10T10:00:00.000Z', ownerSaid: 'Платный план' }],
      supersededByHidden: false,
    });
  });
});

describe('the words of a replacing decision (#1441)', () => {
  it('gives a member the words of a replacement they see, and none of one they may not', async () => {
    const world = await decisionWorld();
    const first = await seedDecision(world.account, world.slug, {
      kind: 'scope',
      ownerSaid: 'Берём D1',
      decidedAt: at(3),
    });
    const second = await seedDecision(world.account, world.slug, {
      kind: 'scope',
      ownerSaid: 'Переходим на R2',
      decidedAt: at(10),
    });
    const money = await seedDecision(world.account, world.slug, {
      kind: 'money',
      ownerSaid: 'Платный план',
      decidedAt: at(11),
    });
    await seedLink(world, first, second);
    await seedLink(world, second, money);

    const member = (await listAs(world.member)).decisions;
    const replaced = member.find((row: DecisionLogEntryDto) => row.id === first);
    expect(replaced?.supersededBy).toEqual([
      { id: second, decidedAt: '2026-12-10T10:00:00.000Z', ownerSaid: 'Переходим на R2' },
    ]);
    const hiddenOne = member.find((row: DecisionLogEntryDto) => row.id === second);
    expect(hiddenOne).toMatchObject({ supersededBy: [], supersededByHidden: true });
    expect(JSON.stringify(member)).not.toContain('Платный');
  });
});
