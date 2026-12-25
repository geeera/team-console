import { Hono } from 'hono';
import type { AccountStopDto } from '@shared/contracts';
import { newUlid, problem, type WorkerHonoEnv } from '@worker/core';
import { AccountStopsRepo, RateLimitsRepo, rateWindowOf, retryAfterOf } from '@worker/db';
import { auditActorOf } from '../auth/scope';
import type { ApiEnv } from '../env';
import { SMALL_WRITE_MAX_BYTES, writeLimit } from '../tracker/http';
import { ownedAccountOf } from './accounts';

/** Presses per account per minute: a repeat is safe and cheap, so this only bounds a script. */
export const ACCOUNT_STOPS_PER_WINDOW = 10;
const WINDOW_SECONDS = 60;

/**
 * `POST /api/v1/accounts/:id/stop` (#1559, docs/security/1559-stop-everything.md): an owner of the account cancels all
 * its work under way and holds the rest. 404 while `enabled` is off, which it stays until the resume route exists.
 */
export function createAccountStopRoutes(options: { readonly enabled: boolean }): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>().post('/:id/stop', writeLimit(SMALL_WRITE_MAX_BYTES), async (c) => {
    if (!options.enabled) {
      return problem(c, { type: 'not-found', title: 'Not Found', status: 404 });
    }
    const account = await ownedAccountOf(c);
    if (account instanceof Response) {
      return account;
    }
    const now = new Date();
    const hit = await new RateLimitsRepo(c.env.DB).hit(
      `account-stop:${account.id}`,
      rateWindowOf(now.getTime(), WINDOW_SECONDS),
      ACCOUNT_STOPS_PER_WINDOW,
    );
    if (!hit.allowed) {
      return problem(c, {
        type: 'rate-limited',
        title: 'Too Many Requests',
        status: 429,
        detail: `At most ${String(ACCOUNT_STOPS_PER_WINDOW)} stops per minute`,
        retryAfter: retryAfterOf(now.getTime(), WINDOW_SECONDS),
      });
    }
    const actor = auditActorOf(c.get('identity'));
    const { stop, opened, cancelled } = await new AccountStopsRepo(c.env.DB).stop(
      { id: newUlid(now.getTime()), accountId: account.id, at: now.toISOString(), by: actor.actor },
      { actorKind: actor.kind, ipCountry: c.req.header('CF-IPCountry') ?? null },
    );
    c.get('logger').info('account stopped', { stopId: stop.id, opened, cancelled });
    const body: AccountStopDto = { id: stop.id, stoppedAt: stop.stoppedAt, cancelledJobs: cancelled };
    return c.json(body, opened ? 201 : 200);
  });
}
