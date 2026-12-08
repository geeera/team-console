import { env } from 'cloudflare:test';
import {
  ACCOUNT_NOTICE_RETENTION_DAYS,
  type RunnerScopeServingPayload,
  type RunnerScopeWidenedPayload,
} from '@shared/contracts';
import {
  AccountNoticesRepo,
  InvalidAccountNoticeError,
  accountNoticeStatement,
  type NewAccountNotice,
} from './account-notices.repo';

// #793 slice 1: dedupe, recipient derivation (owner yes, member no, demoted owner no, owner who joined later no),
// per-user read state, cross-account isolation and the retention prune.

const ACME = '01M6YSNJ00000000000000N0A1';
const OTHER = '01M6YSNJ00000000000000N0A2';
const OWNER_A = '01M6YSNJ00000000000000N0V1';
const OWNER_B = '01M6YSNJ00000000000000N0V2';
const MEMBER = '01M6YSNJ00000000000000N0V3';
const LATE_OWNER = '01M6YSNJ00000000000000N0V4';
const OTHER_OWNER = '01M6YSNJ00000000000000N0V5';
// An owner since long before any notice in these specs, for the ones that date notices back by months.
const EARLY_OWNER = '01M6YSNJ00000000000000N0V6';
const T0 = '2026-11-01T10:00:00.000Z';
const T1 = '2026-11-02T10:00:00.000Z';
const T2 = '2026-11-03T10:00:00.000Z';
const NOW = '2026-11-28T12:00:00.000Z';

const repo = (): AccountNoticesRepo => new AccountNoticesRepo(env.DB);
const asA = { accountId: ACME, userId: OWNER_A };
const asB = { accountId: ACME, userId: OWNER_B };
const asMember = { accountId: ACME, userId: MEMBER };
const asLate = { accountId: ACME, userId: LATE_OWNER };
const asOther = { accountId: OTHER, userId: OTHER_OWNER };
const asEarly = { accountId: ACME, userId: EARLY_OWNER };

let counter = 0;
function nextId(): string {
  counter += 1;
  return `01M6YSNJ00000000000000N${String(counter).padStart(3, '0')}`;
}

const payload = (slug: string, runnerCount = 1): RunnerScopeServingPayload => ({
  projectSlug: slug,
  trigger: 'created',
  runnerCount,
});

function notice(overrides: Partial<NewAccountNotice> = {}): NewAccountNotice {
  const slug = `p-${String(counter + 1)}`;
  return {
    id: nextId(),
    accountId: ACME,
    kind: 'runner.scope_serving',
    dedupeKey: `created:${slug}`,
    payload: payload(slug),
    at: T1,
    ...overrides,
  };
}

const idsOf = async (recipient: { accountId: string; userId: string }): Promise<string[]> =>
  (await repo().listFor(recipient)).map((row) => row.id);

beforeAll(async () => {
  const user = (id: string, n: number) =>
    env.DB.prepare(
      `INSERT INTO users (id, provider, provider_user_id, login, created_at, last_seen_at)
       VALUES (?1, 'github', ?2, ?3, ?4, ?4)`,
    ).bind(id, String(7930 + n), `n793-${String(n)}`, T0);
  const member = (account: string, userId: string, role: string, joinedAt: string) =>
    env.DB.prepare(
      `INSERT INTO account_members (account_id, user_id, role, joined_at) VALUES (?1, ?2, ?3, ?4)`,
    ).bind(account, userId, role, joinedAt);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO accounts (id, slug, name, created_at) VALUES (?1, 'n793-acme', 'Acme', ?2)`,
    ).bind(ACME, T0),
    env.DB.prepare(
      `INSERT INTO accounts (id, slug, name, created_at) VALUES (?1, 'n793-other', 'Other', ?2)`,
    ).bind(OTHER, T0),
    user(OWNER_A, 1),
    user(OWNER_B, 2),
    user(MEMBER, 3),
    user(LATE_OWNER, 4),
    user(OTHER_OWNER, 5),
    user(EARLY_OWNER, 6),
    member(ACME, OWNER_A, 'owner', T0),
    member(ACME, OWNER_B, 'owner', T0),
    member(ACME, MEMBER, 'member', T0),
    // Joined after the notices written at T1.
    member(ACME, LATE_OWNER, 'owner', T2),
    member(OTHER, OTHER_OWNER, 'owner', T0),
    member(ACME, EARLY_OWNER, 'owner', '2020-01-01T00:00:00.000Z'),
  ]);
});

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM account_notice_reads'),
    env.DB.prepare('DELETE FROM account_notices'),
  ]);
});

describe('AccountNoticesRepo.recipientsOf', () => {
  it('names the owners the list would show the notice to, and nobody else', async () => {
    const stored = notice();
    await repo().insertIfAbsent(stored);
    // Owner A, owner B and the early owner; not the member, not the owner who joined after T1, not the other account's.
    await expect(repo().recipientsOf(stored.id)).resolves.toEqual([EARLY_OWNER, OWNER_A, OWNER_B]);
    await expect(repo().recipientsOf(nextId())).resolves.toEqual([]);
  });

  it('drops a demoted owner, as the list does', async () => {
    const stored = notice();
    await repo().insertIfAbsent(stored);
    await env.DB.prepare(`UPDATE account_members SET role = 'member' WHERE account_id = ?1 AND user_id = ?2`)
      .bind(ACME, OWNER_B)
      .run();
    try {
      await expect(repo().recipientsOf(stored.id)).resolves.toEqual([EARLY_OWNER, OWNER_A]);
    } finally {
      await env.DB.prepare(`UPDATE account_members SET role = 'owner' WHERE account_id = ?1 AND user_id = ?2`)
        .bind(ACME, OWNER_B)
        .run();
    }
  });
});

describe('AccountNoticesRepo.insertIfAbsent', () => {
  it('writes a notice once per (account, dedupe key) and tells a replay apart from a new one', async () => {
    const first = notice({ dedupeKey: 'created:tc', payload: payload('tc', 2) });
    await expect(repo().insertIfAbsent(first)).resolves.toBe(first.id);
    await expect(repo().insertIfAbsent({ ...first, id: nextId() })).resolves.toBeNull();

    const sameKeyOtherAccount = notice({
      accountId: OTHER,
      dedupeKey: 'created:tc',
      payload: payload('tc', 2),
    });
    await expect(repo().insertIfAbsent(sameKeyOtherAccount)).resolves.toBe(sameKeyOtherAccount.id);

    const [stored] = await repo().listFor(asA);
    expect(stored).toEqual({
      id: first.id,
      accountId: ACME,
      kind: 'runner.scope_serving',
      dedupeKey: 'created:tc',
      payload: { projectSlug: 'tc', trigger: 'created', runnerCount: 2 },
      createdAt: T1,
      readAt: null,
    });
  });

  it('exists answers by the id alone: a replay’s unwritten id is not there, whatever its dedupe key', async () => {
    const stored = notice({ dedupeKey: 'created:seen', payload: payload('seen') });
    await expect(repo().exists(stored.id)).resolves.toBe(false);
    await repo().insertIfAbsent(stored);
    await expect(repo().exists(stored.id)).resolves.toBe(true);
    const replay = { ...stored, id: nextId() };
    await repo().insertIfAbsent(replay);
    await expect(repo().exists(replay.id)).resolves.toBe(false);
  });

  it('is a statement the caller can put in its own batch, counting a replay as no change', async () => {
    const written = notice();
    const [a, b] = await env.DB.batch([
      accountNoticeStatement(env.DB, written),
      accountNoticeStatement(env.DB, { ...written, id: nextId() }),
    ]);
    expect(a?.meta.changes).toBe(1);
    expect(b?.meta.changes).toBe(0);
    expect(await idsOf(asA)).toEqual([written.id]);
  });

  it('refuses a payload or dedupe key off the fixed shape before D1 sees it', () => {
    expect(() =>
      accountNoticeStatement(env.DB, notice({ payload: { ...payload('tc'), runnerCount: 0 } })),
    ).toThrow(InvalidAccountNoticeError);
    expect(() =>
      accountNoticeStatement(
        env.DB,
        notice({
          payload: { ...payload('tc'), runnerNames: ['mac'] } as unknown as RunnerScopeServingPayload,
        }),
      ),
    ).toThrow(/payload/);
    expect(() => accountNoticeStatement(env.DB, notice({ dedupeKey: 'Created: tc' }))).toThrow(/dedupe-key/);
  });
});

describe('AccountNoticesRepo recipients', () => {
  it('are the owners who joined before the notice: not a member, not an owner who joined later', async () => {
    const written = notice();
    await repo().insertIfAbsent(written);

    expect(await idsOf(asA)).toEqual([written.id]);
    expect(await idsOf(asB)).toEqual([written.id]);
    expect(await idsOf(asMember)).toEqual([]);
    expect(await idsOf(asLate)).toEqual([]);
    await expect(repo().unreadCountFor(asA)).resolves.toBe(1);
    await expect(repo().unreadCountFor(asMember)).resolves.toBe(0);
    await expect(repo().unreadCountFor(asLate)).resolves.toBe(0);
    await expect(repo().findFor(asMember, written.id)).resolves.toBeNull();
    await expect(repo().findFor(asLate, written.id)).resolves.toBeNull();
  });

  it('sees a notice written after a late owner joined', async () => {
    const later = notice({ at: '2026-11-04T10:00:00.000Z' });
    await repo().insertIfAbsent(later);
    expect(await idsOf(asLate)).toEqual([later.id]);
  });

  it('drop a demoted owner, and take them back when they are an owner again', async () => {
    const written = notice();
    await repo().insertIfAbsent(written);
    await env.DB.prepare(`UPDATE account_members SET role = 'member' WHERE account_id = ?1 AND user_id = ?2`)
      .bind(ACME, OWNER_B)
      .run();
    try {
      expect(await idsOf(asB)).toEqual([]);
      await expect(repo().unreadCountFor(asB)).resolves.toBe(0);
      await expect(repo().markRead(asB, written.id, NOW)).resolves.toBe('not-found');
    } finally {
      await env.DB.prepare(`UPDATE account_members SET role = 'owner' WHERE account_id = ?1 AND user_id = ?2`)
        .bind(ACME, OWNER_B)
        .run();
    }
    expect(await idsOf(asB)).toEqual([written.id]);
  });

  it('never cross an account: the other account’s owner sees nothing, by id or by list', async () => {
    const acme = notice();
    const other = notice({ accountId: OTHER });
    await repo().insertIfAbsent(acme);
    await repo().insertIfAbsent(other);

    expect(await idsOf(asA)).toEqual([acme.id]);
    expect(await idsOf(asOther)).toEqual([other.id]);
    await expect(repo().findFor(asOther, acme.id)).resolves.toBeNull();
    await expect(repo().findFor({ accountId: OTHER, userId: OWNER_A }, other.id)).resolves.toBeNull();
    await expect(repo().markRead(asOther, acme.id, NOW)).resolves.toBe('not-found');
    await expect(repo().markRead({ accountId: ACME, userId: OTHER_OWNER }, acme.id, NOW)).resolves.toBe(
      'not-found',
    );
    expect(await repo().unreadCountFor(asA)).toBe(1);
  });
});

describe('AccountNoticesRepo read state', () => {
  it('is per user: one owner’s mark leaves the other’s unread, and a second mark is a replay', async () => {
    const written = notice();
    await repo().insertIfAbsent(written);

    await expect(repo().markRead(asA, written.id, NOW)).resolves.toBe('read');
    await expect(repo().markRead(asA, written.id, '2026-11-28T13:00:00.000Z')).resolves.toBe('already-read');
    expect((await repo().findFor(asA, written.id))?.readAt).toBe(NOW);
    expect((await repo().findFor(asB, written.id))?.readAt).toBeNull();
    await expect(repo().unreadCountFor(asA)).resolves.toBe(0);
    await expect(repo().unreadCountFor(asB)).resolves.toBe(1);
  });

  it('lists unread first, then newest first, and marks all read in one write', async () => {
    const oldest = notice({ at: T1 });
    const middle = notice({ at: '2026-11-02T11:00:00.000Z' });
    const newest = notice({ at: '2026-11-02T12:00:00.000Z' });
    for (const n of [oldest, middle, newest]) {
      await repo().insertIfAbsent(n);
    }
    await repo().markRead(asA, newest.id, NOW);

    expect(await idsOf(asA)).toEqual([middle.id, oldest.id, newest.id]);
    expect(await idsOf(asB)).toEqual([newest.id, middle.id, oldest.id]);
    expect(await repo().listFor(asA, 1)).toHaveLength(1);

    await expect(repo().markAllRead(asA, NOW)).resolves.toBe(2);
    await expect(repo().markAllRead(asA, NOW)).resolves.toBe(0);
    await expect(repo().unreadCountFor(asA)).resolves.toBe(0);
    await expect(repo().unreadCountFor(asB)).resolves.toBe(3);
    await expect(repo().markAllRead(asMember, NOW)).resolves.toBe(0);
    await expect(repo().markAllRead(asLate, NOW)).resolves.toBe(0);
  });

  it('is refused by the schema for anyone but a recipient, and written once', async () => {
    const written = notice();
    await repo().insertIfAbsent(written);
    const mark = (userId: string) =>
      env.DB.prepare(`INSERT INTO account_notice_reads (notice_id, user_id, read_at) VALUES (?1, ?2, ?3)`)
        .bind(written.id, userId, NOW)
        .run();
    await expect(mark(MEMBER)).rejects.toThrow(/only a recipient/);
    await expect(mark(LATE_OWNER)).rejects.toThrow(/only a recipient/);
    await expect(mark(OTHER_OWNER)).rejects.toThrow(/only a recipient/);
    await mark(OWNER_A);
    await expect(mark(OWNER_A)).rejects.toThrow(/read once/);
    await expect(
      env.DB.prepare(`UPDATE account_notice_reads SET read_at = ?1 WHERE notice_id = ?2`)
        .bind(T2, written.id)
        .run(),
    ).rejects.toThrow(/read once/);
  });
});

describe('AccountNoticesRepo.prune', () => {
  it('deletes notices past the retention with their read marks, oldest first and bounded, and keeps the rest', async () => {
    const days = (n: number): string => new Date(Date.parse(NOW) - n * 86_400_000).toISOString();
    const stale = notice({ at: days(ACCOUNT_NOTICE_RETENTION_DAYS + 2) });
    const staler = notice({ at: days(ACCOUNT_NOTICE_RETENTION_DAYS + 30) });
    const boundary = notice({ at: days(ACCOUNT_NOTICE_RETENTION_DAYS - 1) });
    const fresh = notice({ at: days(1) });
    for (const n of [stale, staler, boundary, fresh]) {
      await repo().insertIfAbsent(n);
    }
    await expect(repo().markRead(asEarly, staler.id, NOW)).resolves.toBe('read');
    await expect(repo().markRead(asEarly, fresh.id, NOW)).resolves.toBe('read');
    const stored = async (): Promise<string[]> =>
      (
        await env.DB.prepare(`SELECT id FROM account_notices WHERE account_id = ?1 ORDER BY id`)
          .bind(ACME)
          .all<{ id: string }>()
      ).results.map((row) => row.id);
    const reads = async (): Promise<string[]> =>
      (
        await env.DB.prepare(`SELECT notice_id FROM account_notice_reads ORDER BY notice_id`).all<{
          notice_id: string;
        }>()
      ).results.map((row) => row.notice_id);

    await expect(repo().prune(NOW, 1)).resolves.toBe(1);
    expect(await stored()).toEqual([stale.id, boundary.id, fresh.id].sort());
    expect(await reads()).toEqual([fresh.id]);
    await expect(repo().prune(NOW, 100)).resolves.toBe(1);
    await expect(repo().prune(NOW, 100)).resolves.toBe(0);
    expect(await stored()).toEqual([boundary.id, fresh.id].sort());
    expect(await reads()).toEqual([fresh.id]);
  });

  it('refuses a limit or retention below 1', async () => {
    await expect(repo().prune(NOW, 0)).rejects.toThrow(/positive integer/);
    await expect(repo().prune(NOW, 10, 0)).rejects.toThrow(/positive integer/);
  });
});

describe('the 0050 schema around notices', () => {
  it('deletes an account’s notices with the account, and a user’s read marks with the user', async () => {
    // An account keeps its last owner (0018), so the account that goes here has notices and no members.
    const GONE = '01M6YSNJ00000000000000N0A9';
    const LEAVER = '01M6YSNJ00000000000000N0V9';
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO accounts (id, slug, name, created_at) VALUES (?1, 'n793-gone', 'Gone', ?2)`,
      ).bind(GONE, T0),
      env.DB.prepare(
        `INSERT INTO users (id, provider, provider_user_id, login, created_at, last_seen_at)
         VALUES (?1, 'github', '7939', 'n793-leaver', ?2, ?2)`,
      ).bind(LEAVER, T0),
      env.DB.prepare(
        `INSERT INTO account_members (account_id, user_id, role, joined_at) VALUES (?1, ?2, 'owner', ?3)`,
      ).bind(ACME, LEAVER, T0),
    ]);
    const ofGone = notice({ accountId: GONE });
    const ofAcme = notice();
    await repo().insertIfAbsent(ofGone);
    await repo().insertIfAbsent(ofAcme);
    await repo().markRead({ accountId: ACME, userId: LEAVER }, ofAcme.id, NOW);
    await repo().markRead(asA, ofAcme.id, NOW);
    const notices = async (): Promise<number> =>
      (await env.DB.prepare(`SELECT COUNT(*) AS n FROM account_notices`).first<{ n: number }>())?.n ?? 0;
    const reads = async (): Promise<number> =>
      (await env.DB.prepare(`SELECT COUNT(*) AS n FROM account_notice_reads`).first<{ n: number }>())?.n ?? 0;

    await env.DB.prepare(`DELETE FROM accounts WHERE id = ?1`).bind(GONE).run();
    expect(await notices()).toBe(1);
    expect(await idsOf(asA)).toEqual([ofAcme.id]);

    await env.DB.prepare(`DELETE FROM account_members WHERE account_id = ?1 AND user_id = ?2`)
      .bind(ACME, LEAVER)
      .run();
    await env.DB.prepare(`DELETE FROM users WHERE id = ?1`).bind(LEAVER).run();
    expect(await reads()).toBe(1);
    expect((await repo().findFor(asA, ofAcme.id))?.readAt).toBe(NOW);
  });

  it('never rewrites a notice, by UPDATE or by REPLACE', async () => {
    const written = notice();
    await repo().insertIfAbsent(written);
    await expect(
      env.DB.prepare(`UPDATE account_notices SET payload = ?2 WHERE id = ?1`)
        .bind(written.id, JSON.stringify(payload('other')))
        .run(),
    ).rejects.toThrow(/keeps its identity/);
    await expect(
      env.DB.prepare(
        `INSERT OR REPLACE INTO account_notices (id, account_id, kind, dedupe_key, payload, created_at)
         VALUES (?1, ?2, 'runner.scope_serving', 'created:replaced', ?3, ?4)`,
      )
        .bind(written.id, ACME, JSON.stringify(payload('replaced')), T1)
        .run(),
    ).rejects.toThrow(/keeps its identity/);
  });
});

describe('the 0052 schema: runner.scope_widened (#1085)', () => {
  const widened: RunnerScopeWidenedPayload = {
    trigger: 'enrolled',
    projectSlugs: ['alpha', 'beta'],
    projectCount: 3,
  };
  const rawInsert = (kind: string, value: unknown, key: string): Promise<D1Result> =>
    env.DB.prepare(
      `INSERT INTO account_notices (id, account_id, kind, dedupe_key, payload, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    )
      .bind(nextId(), ACME, kind, key, JSON.stringify(value), T1)
      .run();

  it('stores and reads back a widened notice for the owners, like any other kind', async () => {
    const written = notice({ kind: 'runner.scope_widened', dedupeKey: 'enrolled:r1085a', payload: widened });
    await expect(repo().insertIfAbsent(written)).resolves.toBe(written.id);
    const read = await repo().findFor(asA, written.id);
    expect(read?.kind).toBe('runner.scope_widened');
    expect(read?.payload).toEqual(widened);
  });

  it('refuses a payload of the other kind, in the repo and in the schema', async () => {
    expect(() =>
      accountNoticeStatement(env.DB, notice({ kind: 'runner.scope_widened', dedupeKey: 'enrolled:r1085b' })),
    ).toThrow(InvalidAccountNoticeError);
    await expect(rawInsert('runner.scope_widened', payload('gamma'), 'enrolled:r1085c')).rejects.toThrow(
      /CHECK/,
    );
    await expect(rawInsert('runner.scope_serving', widened, 'created:r1085d')).rejects.toThrow(/CHECK/);
  });

  it.each([
    ['no projects', { ...widened, projectSlugs: [], projectCount: 0 }],
    ['eleven projects', { ...widened, projectSlugs: Array.from({ length: 11 }, (_, i) => `p${String(i)}`) }],
    ['a count below the list', { ...widened, projectCount: 1 }],
    ['an unknown trigger', { ...widened, trigger: 'created' }],
    ['a slug that is not text', { ...widened, projectSlugs: [7] }],
  ])('refuses %s in the schema itself', async (_case, value) => {
    await expect(
      rawInsert('runner.scope_widened', value, `enrolled:r1085-${String(counter)}`),
    ).rejects.toThrow(/CHECK/);
  });
});
