import { env } from 'cloudflare:test';
import {
  isProblemDetails,
  problemSlugOf,
  type AccountNoticeListDto,
  type AccountNoticesReadAllDto,
} from '@shared/contracts';
import { AccountNoticesRepo, type NewAccountNotice } from '@worker/db';
import { accessEnv, fetchApi, uniqueTeamDomain } from '../testing/access-kit';
import {
  seedAccount,
  seedMembership,
  seedSession,
  seedSessionUser,
  seedUser,
  sendAsSession,
  type SeededAccount,
  type SessionUser,
} from '../testing/session-kit';
import { send } from '../testing/tracker-kit';

// #793 slice 4 AC: only owners of the account get rows; a cross-account id is 404; read state is per user. Plus the
// architect's recipient rule (demoted owner, owner who joined later), idempotent marks, the fixed DTO shape and the
// member's 403 of the push routes.

const NOTICES = '/api/v1/notices';
/** After every seeded membership (`seedMembership` dates them 2026-11-10). */
const T_AFTER = '2026-11-20T10:00:00.000Z';
const T_LATER = '2026-11-21T10:00:00.000Z';
/** Before any seeded membership: what an owner who joined later must not see. */
const T_BEFORE = '2026-11-01T10:00:00.000Z';

let counter = 0;
function noticeId(): string {
  counter += 1;
  return `01M6YSNJ000000000000N4${String(counter).padStart(4, '0')}`;
}

async function seedNotice(account: SeededAccount, at = T_AFTER, slug?: string): Promise<string> {
  counter += 1;
  const project = slug ?? `n4-${String(counter)}`;
  const notice: NewAccountNotice = {
    id: noticeId(),
    accountId: account.id,
    kind: 'runner.scope_serving',
    dedupeKey: `created:${project}`,
    payload: { projectSlug: project, trigger: 'created', runnerCount: 2 },
    at,
  };
  const id = await new AccountNoticesRepo(env.DB).insertIfAbsent(notice);
  if (id === null) {
    throw new Error('spec: notice not seeded');
  }
  return id;
}

async function slugOf(response: Response): Promise<string | null> {
  const body: unknown = await response.json();
  return isProblemDetails(body) ? problemSlugOf(body.type) : null;
}

async function listAs(user: SessionUser): Promise<AccountNoticeListDto> {
  const response = await sendAsSession(user, 'GET', NOTICES);
  expect(response.status).toBe(200);
  return (await response.json()) as AccountNoticeListDto;
}

const idsOf = (list: AccountNoticeListDto): string[] => list.notices.map((notice) => notice.id);

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM account_notice_reads'),
    env.DB.prepare('DELETE FROM account_notices'),
  ]);
});

describe('GET /api/v1/notices', () => {
  it('answers the owner their account’s notices, unread first then newest, with the unread count and the fixed shape', async () => {
    const owner = await seedSessionUser('owner');
    const older = await seedNotice(owner.account, T_AFTER);
    const newer = await seedNotice(owner.account, T_LATER);
    const read = await seedNotice(owner.account, '2026-11-22T10:00:00.000Z');
    expect((await sendAsSession(owner, 'POST', `${NOTICES}/${read}/read`, {})).status).toBe(204);

    const list = await listAs(owner);

    expect(idsOf(list)).toEqual([newer, older, read]);
    expect(list.unreadCount).toBe(2);
    expect(list.notices[0]).toEqual({
      id: newer,
      accountId: owner.account.id,
      kind: 'runner.scope_serving',
      payload: { projectSlug: expect.any(String), trigger: 'created', runnerCount: 2 },
      createdAt: T_LATER,
      readAt: null,
    });
    expect(list.notices[2]?.readAt).toEqual(expect.any(String));
    // The fixed shape and nothing else: no dedupe key, no runner names or ids.
    const text = JSON.stringify(list);
    expect(text).not.toContain('dedupe');
    expect(Object.keys(list.notices[0] ?? {}).sort()).toEqual(
      ['accountId', 'createdAt', 'id', 'kind', 'payload', 'readAt'].sort(),
    );
    expect(Object.keys(list.notices[0]?.payload ?? {}).sort()).toEqual([
      'projectSlug',
      'runnerCount',
      'trigger',
    ]);
  });

  it('shows the owner of another account nothing of this one, and an empty inbox when theirs has none', async () => {
    const a = await seedSessionUser('owner');
    const b = await seedSessionUser('owner');
    await seedNotice(a.account);

    const list = await listAs(b);
    expect(list).toEqual({ notices: [], unreadCount: 0 });
    expect(await listAs(a)).toMatchObject({ unreadCount: 1 });
  });

  it('merges the inboxes of every account the user owns, and drops an account they were demoted in', async () => {
    const user = await seedSessionUser('owner');
    const second = await seedAccount('Second');
    await seedMembership(second.id, user.userId, 'owner');
    const inFirst = await seedNotice(user.account, T_AFTER);
    const inSecond = await seedNotice(second, T_LATER);

    expect(idsOf(await listAs(user))).toEqual([inSecond, inFirst]);

    // The account keeps its last owner (0018), so another owner takes over before the demotion.
    await seedMembership(user.account.id, await seedUser('successor'), 'owner');
    await env.DB.prepare(`UPDATE account_members SET role = 'member' WHERE account_id = ?1 AND user_id = ?2`)
      .bind(user.account.id, user.userId)
      .run();
    const demoted = await listAs(user);
    expect(idsOf(demoted)).toEqual([inSecond]);
    expect(demoted.unreadCount).toBe(1);
  });

  it('shows an owner who joined later nothing from before they joined', async () => {
    const owner = await seedSessionUser('owner');
    await seedNotice(owner.account, T_BEFORE);
    const after = await seedNotice(owner.account, T_AFTER);

    const list = await listAs(owner);
    expect(idsOf(list)).toEqual([after]);
    expect(list.unreadCount).toBe(1);
  });

  it('answers a member 403 account-owner-only, on every notice route', async () => {
    const member = await seedSessionUser('member');
    await seedNotice(member.account);
    const id = (await listAs(await seedSessionUser('owner'))).notices[0]?.id ?? noticeId();

    for (const [method, path] of [
      ['GET', NOTICES],
      ['POST', `${NOTICES}/read-all`],
      ['POST', `${NOTICES}/${id}/read`],
    ] as const) {
      const response = await sendAsSession(member, method, path, method === 'GET' ? undefined : {});
      expect(response.status, `${method} ${path}`).toBe(403);
      await expect(slugOf(response)).resolves.toBe('account-owner-only');
    }
    expect(
      await env.DB.prepare('SELECT COUNT(*) AS n FROM account_notice_reads').first<{ n: number }>(),
    ).toEqual({ n: 0 });
  });

  it('answers 401 without a session or an Access identity', async () => {
    const response = await fetchApi(NOTICES, accessEnv(uniqueTeamDomain()));
    expect(response.status).toBe(401);
  });

  // The Access owner before the link and the local bypass have no user row: no read state can be theirs, so the
  // inbox is empty rather than another user's, and a mark is a 404.
  it('answers the environment owner without a user row an empty inbox and no marks', async () => {
    const list = await send('GET', NOTICES);
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({ notices: [], unreadCount: 0 });

    const marked = await send('POST', `${NOTICES}/read-all`, {});
    expect(marked.status).toBe(200);
    expect(await marked.json()).toEqual({ marked: 0 });

    const one = await send('POST', `${NOTICES}/${noticeId()}/read`, {});
    expect(one.status).toBe(404);
    await expect(slugOf(one)).resolves.toBe('notice-not-found');
  });
});

describe('POST /api/v1/notices/:id/read', () => {
  it('marks the notice read for this user only, idempotently; the other owner still sees it unread', async () => {
    const x = await seedSessionUser('owner');
    const yId = await seedUser('owner-y');
    await seedMembership(x.account.id, yId, 'owner');
    const y: SessionUser = { userId: yId, cookie: await seedSession(yId), account: x.account };
    const id = await seedNotice(x.account);

    const first = await sendAsSession(x, 'POST', `${NOTICES}/${id}/read`, {});
    expect(first.status).toBe(204);
    const again = await sendAsSession(x, 'POST', `${NOTICES}/${id}/read`, {});
    expect(again.status).toBe(204);

    const xs = await listAs(x);
    expect(xs.unreadCount).toBe(0);
    expect(xs.notices[0]?.readAt).toEqual(expect.any(String));
    const ys = await listAs(y);
    expect(ys.unreadCount).toBe(1);
    expect(ys.notices[0]?.readAt).toBeNull();
    expect(
      await env.DB.prepare('SELECT COUNT(*) AS n FROM account_notice_reads WHERE notice_id = ?1')
        .bind(id)
        .first<{ n: number }>(),
    ).toEqual({ n: 1 });
  });

  it('answers the owner of another account 404 notice-not-found, the same as an id of no notice', async () => {
    const a = await seedSessionUser('owner');
    const b = await seedSessionUser('owner');
    const id = await seedNotice(a.account);

    const foreign = await sendAsSession(b, 'POST', `${NOTICES}/${id}/read`, {});
    const unknown = await sendAsSession(b, 'POST', `${NOTICES}/${noticeId()}/read`, {});

    expect(foreign.status).toBe(404);
    expect([foreign.status, await slugOf(foreign)]).toEqual([unknown.status, await slugOf(unknown)]);
    expect((await listAs(a)).unreadCount).toBe(1);
  });

  it('answers 404 for a notice from before the owner joined, and for a demoted owner', async () => {
    const owner = await seedSessionUser('owner');
    const second = await seedAccount('Second');
    await seedMembership(second.id, owner.userId, 'owner');
    const early = await seedNotice(owner.account, T_BEFORE);
    const inSecond = await seedNotice(second, T_AFTER);

    const before = await sendAsSession(owner, 'POST', `${NOTICES}/${early}/read`, {});
    expect(before.status).toBe(404);

    await seedMembership(second.id, await seedUser('successor'), 'owner');
    await env.DB.prepare(`UPDATE account_members SET role = 'member' WHERE account_id = ?1 AND user_id = ?2`)
      .bind(second.id, owner.userId)
      .run();
    const demoted = await sendAsSession(owner, 'POST', `${NOTICES}/${inSecond}/read`, {});
    expect(demoted.status).toBe(404);
    await expect(slugOf(demoted)).resolves.toBe('notice-not-found');
  });

  it.each(['not-a-ulid', '01M6YSNJ0000000000000N4ILU', 'x'.repeat(26), '%00'])(
    'answers a malformed id (%s) 404 without touching the read marks',
    async (bad) => {
      const owner = await seedSessionUser('owner');
      const response = await sendAsSession(owner, 'POST', `${NOTICES}/${bad}/read`, {});
      expect(response.status).toBe(404);
      await expect(slugOf(response)).resolves.toBe('notice-not-found');
    },
  );
});

describe('POST /api/v1/notices/read-all', () => {
  it('marks every unread notice the user may see, counts them, and a replay marks none', async () => {
    const owner = await seedSessionUser('owner');
    const other = await seedSessionUser('owner');
    await seedNotice(owner.account, T_AFTER);
    await seedNotice(owner.account, T_LATER);
    await seedNotice(owner.account, T_BEFORE);
    const theirs = await seedNotice(other.account);

    const first = await sendAsSession(owner, 'POST', `${NOTICES}/read-all`, {});
    expect(first.status).toBe(200);
    expect((await first.json()) as AccountNoticesReadAllDto).toEqual({ marked: 2 });

    const again = await sendAsSession(owner, 'POST', `${NOTICES}/read-all`, {});
    expect((await again.json()) as AccountNoticesReadAllDto).toEqual({ marked: 0 });

    expect((await listAs(owner)).unreadCount).toBe(0);
    const others = await listAs(other);
    expect(others.unreadCount).toBe(1);
    expect(others.notices[0]).toMatchObject({ id: theirs, readAt: null });
  });
});
