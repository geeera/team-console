import { Hono } from 'hono';
import {
  ACCOUNT_NOTICES_LIST_MAX,
  isUlid,
  type AccountNoticeDto,
  type AccountNoticeListDto,
  type AccountNoticesReadAllDto,
} from '@shared/contracts';
import { problem, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import { AccountNoticesRepo, type AccountNoticeRecord, type NoticeRecipient } from '@worker/db';
import { accountOwnerOnlyMiddleware } from '../auth/account-owner.middleware';
import { userOrOwnerMiddleware } from '../auth/owner-only.middleware';
import { membershipsOf } from '../auth/scope';
import type { ApiEnv } from '../env';

type Context = WorkerContext<ApiEnv>;

export interface NoticeRoutesOptions {
  readonly now?: () => number;
}

/**
 * Who is reading (#793 slice 4): the user from the identity and the accounts they own from the identity's
 * memberships — never a path or a body. `userId` is `null` for a door with no user row (the Access owner before the
 * explicit link, the local bypass): read state is per `users.id`, and the recipient rule is a row of
 * `account_members`, so such an owner has no inbox here until the link (an empty list, never an invented user).
 */
interface NoticeReader {
  readonly userId: string | null;
  readonly accountIds: readonly string[];
}

function readerOf(c: Context): NoticeReader {
  const identity = c.get('identity');
  return {
    userId: identity.kind === 'user' ? identity.userId : null,
    accountIds: membershipsOf(identity, c.env)
      .filter((membership) => membership.role === 'owner')
      .map((membership) => membership.accountId),
  };
}

function recipientsOf(reader: NoticeReader): readonly NoticeRecipient[] {
  const userId = reader.userId;
  return userId === null ? [] : reader.accountIds.map((accountId) => ({ accountId, userId }));
}

function noticeNotFound(c: Context): Response {
  return problem(c, { type: 'notice-not-found', title: 'Notice not found', status: 404 });
}

function toDto(record: AccountNoticeRecord): AccountNoticeDto {
  // The dedupe key stays server-side: the DTO is the fixed shape the console renders, nothing more.
  return {
    id: record.id,
    accountId: record.accountId,
    kind: record.kind,
    payload: record.payload,
    createdAt: record.createdAt,
    readAt: record.readAt,
  };
}

/** The repo's order (unread first, newest first, id as the tie-break), kept when several accounts' lists are merged. */
function compareNotices(a: AccountNoticeRecord, b: AccountNoticeRecord): number {
  if ((a.readAt === null) !== (b.readAt === null)) {
    return a.readAt === null ? -1 : 1;
  }
  if (a.createdAt !== b.createdAt) {
    return a.createdAt < b.createdAt ? 1 : -1;
  }
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/**
 * The owner's notice inbox (#793 slice 4; architect note slice 4, security pass "Who may receive it"): behind the
 * Access check and the same-origin rule like every API route, for account owners only (`accountOwnerOnlyMiddleware`,
 * the push routes' rule: a member is told 403 `account-owner-only` rather than shown an empty inbox, so the console
 * can tell "nothing new" from "not yours"). Every read and mark is scoped by `AccountNoticesRepo`'s recipient rule in
 * SQL — an owner of the account who joined before the notice — over the accounts the identity owns; a notice of
 * another account, one from before the owner joined, or an id of no notice at all is the same 404.
 */
export function createNoticeRoutes(options: NoticeRoutesOptions = {}): Hono<WorkerHonoEnv<ApiEnv>> {
  const now = options.now ?? Date.now;

  return (
    new Hono<WorkerHonoEnv<ApiEnv>>()
      .use('*', userOrOwnerMiddleware)
      .use(
        '*',
        accountOwnerOnlyMiddleware({
          refused: 'notices route refused',
          detail: 'Notices are for owners of an account',
        }),
      )

      .get('/', async (c) => {
        const repo = new AccountNoticesRepo(c.env.DB);
        const recipients = recipientsOf(readerOf(c));
        const lists = await Promise.all(
          recipients.map(async (recipient) => ({
            notices: await repo.listFor(recipient),
            unread: await repo.unreadCountFor(recipient),
          })),
        );
        const notices = lists
          .flatMap((list) => list.notices)
          .sort(compareNotices)
          .slice(0, ACCOUNT_NOTICES_LIST_MAX)
          .map(toDto);
        const body: AccountNoticeListDto = {
          notices,
          unreadCount: lists.reduce((sum, list) => sum + list.unread, 0),
        };
        return c.json(body);
      })

      // Before `/:id/read`: a literal path, never an id.
      .post('/read-all', async (c) => {
        const repo = new AccountNoticesRepo(c.env.DB);
        const at = new Date(now()).toISOString();
        let marked = 0;
        for (const recipient of recipientsOf(readerOf(c))) {
          marked += await repo.markAllRead(recipient, at);
        }
        c.get('logger').info('notices marked read', { marked });
        const body: AccountNoticesReadAllDto = { marked };
        return c.json(body);
      })

      .post('/:id/read', async (c) => {
        const id = c.req.param('id');
        // The shape first: an id that cannot name a notice is answered without a query, the same 404 as a foreign one.
        if (!isUlid(id)) {
          return noticeNotFound(c);
        }
        const repo = new AccountNoticesRepo(c.env.DB);
        const at = new Date(now()).toISOString();
        // A notice is in one account, so at most one recipient view owns it; idempotent: a second mark changes nothing.
        for (const recipient of recipientsOf(readerOf(c))) {
          const outcome = await repo.markRead(recipient, id, at);
          if (outcome !== 'not-found') {
            c.get('logger').info('notice marked read', { outcome });
            return c.body(null, 204);
          }
        }
        c.get('logger').warn('notice read refused', { reason: 'not-found' });
        return noticeNotFound(c);
      })
  );
}
