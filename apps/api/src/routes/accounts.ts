import { Hono } from 'hono';
import {
  AUDIT_PAGE_MAX,
  entitlementsOf,
  isUlid,
  type AccountDto,
  type AccountMemberDto,
  type AccountMembershipDto,
  type AccountMembershipListDto,
  type AuditEventListDto,
} from '@shared/contracts';
import { problem, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import { AccountStopsRepo, AccountsRepo, AuditRepo, type AccountRecord } from '@worker/db';
import { membershipsOf, roleIn } from '../auth/scope';
import type { ApiEnv } from '../env';

type Context = WorkerContext<ApiEnv>;

const CURSOR = /^[1-9][0-9]{0,15}$/;
const PAGE_DEFAULT = 50;

/** `ACCOUNT_STOP_OFFERED`: off, the console neither shows its owners the button nor takes a new stop. */
export function isAccountStopOffered(env: Pick<ApiEnv, 'ACCOUNT_STOP_OFFERED'>): boolean {
  return env.ACCOUNT_STOP_OFFERED === 'true';
}

function accountNotFound(c: Context): Response {
  return problem(c, { type: 'account-not-found', title: 'Account not found', status: 404 });
}

/** Work of the account is stopped (#1559): nothing starts until an owner resumes it. */
export function accountStopped(c: Context): Response {
  return problem(c, {
    type: 'account-stopped',
    title: 'All work is stopped',
    status: 409,
    detail: 'An owner stopped all work of this account; resume it first',
  });
}

/** `accountStopped` while a stop is open: said at once, before work is queued that nothing would take. */
export async function accountStopRefusal(c: Context, accountId: string): Promise<Response | null> {
  return (await new AccountStopsRepo(c.env.DB).openOf(accountId)) === null ? null : accountStopped(c);
}

/**
 * The account behind `:id` for an **owner** of it (ADR 0008 "Identity, routes and the matrix": account routes are
 * owner-of-account only). A non-member gets the same 404 as an id that does not exist, so no account is enumerable;
 * a `member` knows the account exists and gets 403 `account-owner-only`.
 */
export async function ownedAccountOf(c: Context): Promise<AccountRecord | Response> {
  const id = c.req.param('id') ?? '';
  const role = isUlid(id) ? roleIn(c.get('identity'), c.env, id) : null;
  if (role === null) {
    c.get('logger').warn('account route refused', {
      reason: 'not-a-member',
      identity: c.get('identity').kind,
    });
    return accountNotFound(c);
  }
  if (role !== 'owner') {
    c.get('logger').warn('account route refused', { reason: role });
    return problem(c, {
      type: 'account-owner-only',
      title: 'Forbidden',
      status: 403,
      detail: 'Only an owner of the account reads its settings, members and audit',
    });
  }
  const account = await new AccountsRepo(c.env.DB).findById(id);
  // A membership of an account that is gone: the row was deleted under it (T-6); the same answer as unknown.
  return account ?? accountNotFound(c);
}

function accountDtoOf(account: AccountRecord): AccountDto {
  return {
    id: account.id,
    slug: account.slug,
    name: account.name,
    plan: account.plan,
    entitlements: entitlementsOf(account),
    createdAt: account.createdAt,
    suspendedAt: account.suspendedAt,
  };
}

/**
 * `GET /api/v1/accounts` (#464) and `GET /api/v1/accounts/:id/{settings,members,audit}` (T-2, #466; ADR 0008
 * decisions 5 and 6). Reads only: members, invites and roles are written by T-3. `Cache-Control: no-store` comes
 * from `createWorkerApp`.
 */
export function createAccountRoutes(): Hono<WorkerHonoEnv<ApiEnv>> {
  return (
    new Hono<WorkerHonoEnv<ApiEnv>>()
      // The caller's own memberships, so Settings can address `/accounts/:id/*` (#464): read from the identity, never
      // from a query, so no other account is ever named. The service identity and a job are members of nothing.
      .get('/', async (c) => {
        const repo = new AccountsRepo(c.env.DB);
        const memberships = membershipsOf(c.get('identity'), c.env);
        // One batched lookup instead of one `findById` per membership (#525): memberships stay the order of record.
        const ids = memberships.map((membership) => membership.accountId);
        const [byId, stoppedSince] = await Promise.all([
          repo.findByIds(ids),
          new AccountStopsRepo(c.env.DB).openSinceOf(ids),
        ]);
        const accounts: AccountMembershipDto[] = [];
        for (const membership of memberships) {
          const account = byId.get(membership.accountId);
          if (account !== undefined) {
            accounts.push({
              id: account.id,
              slug: account.slug,
              name: account.name,
              role: membership.role,
              stoppedAt: stoppedSince.get(account.id) ?? null,
            });
          }
        }
        const body: AccountMembershipListDto = {
          accounts,
          isStopOffered: isAccountStopOffered(c.env),
        };
        return c.json(body);
      })

      .get('/:id/settings', async (c) => {
        const account = await ownedAccountOf(c);
        if (account instanceof Response) {
          return account;
        }
        return c.json(accountDtoOf(account));
      })

      .get('/:id/members', async (c) => {
        const account = await ownedAccountOf(c);
        if (account instanceof Response) {
          return account;
        }
        const members: AccountMemberDto[] = (await new AccountsRepo(c.env.DB).membersOf(account.id)).map(
          (member) => ({
            userId: member.userId,
            login: member.login,
            avatarUrl: member.avatarUrl,
            role: member.role,
            joinedAt: member.joinedAt,
          }),
        );
        return c.json({ members });
      })

      .get('/:id/audit', async (c) => {
        const account = await ownedAccountOf(c);
        if (account instanceof Response) {
          return account;
        }
        const before = c.req.query('before');
        const limit = c.req.query('limit') ?? String(PAGE_DEFAULT);
        if ((before !== undefined && !CURSOR.test(before)) || !/^[1-9][0-9]{0,2}$/.test(limit)) {
          return problem(c, {
            type: 'query-invalid',
            title: 'Invalid request',
            status: 400,
            detail: `before is the cursor of the previous page; limit is 1 to ${String(AUDIT_PAGE_MAX)}`,
          });
        }
        const page = await new AuditRepo(c.env.DB).listForAccount(
          account.id,
          before === undefined ? null : Number(before),
          Number(limit),
        );
        const body: AuditEventListDto = {
          events: page.events.map((event) => ({
            id: event.id,
            at: event.at,
            actorKind: event.actorKind,
            actor: event.actor,
            kind: event.kind,
            target: event.target,
            details: event.details,
          })),
          nextCursor: page.nextCursor,
        };
        return c.json(body);
      })
  );
}
