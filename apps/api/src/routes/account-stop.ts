import { Hono } from 'hono';
import { checkAccountResumeInput, type AccountResumeDto, type AccountStopDto } from '@shared/contracts';
import { newUlid, problem, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import {
  AccountStopsRepo,
  OrchestrationRepo,
  RateLimitsRepo,
  rateWindowOf,
  retryAfterOf,
  type AccountStopActor,
} from '@worker/db';
import { wakeAfter } from '@worker/orchestration';
import { auditActorOf } from '../auth/scope';
import type { ApiEnv } from '../env';
import { jsonBody } from '../json-body';
import { SMALL_WRITE_MAX_BYTES, writeLimit } from '../tracker/http';
import { ownedAccountOf } from './accounts';

type Context = WorkerContext<ApiEnv>;

/** Presses of one kind per account per minute: a repeat is safe and cheap, so this only bounds a script. */
export const ACCOUNT_STOPS_PER_WINDOW = 10;
const WINDOW_SECONDS = 60;
/** Runs one resume wakes itself; the recovery sweep, which judges a run the same way, wakes the rest. */
export const RESUME_WAKES_MAX = 25;

async function rateRefusal(
  c: Context,
  accountId: string,
  kind: 'stop' | 'resume',
  now: Date,
): Promise<Response | null> {
  const hit = await new RateLimitsRepo(c.env.DB).hit(
    `account-${kind}:${accountId}`,
    rateWindowOf(now.getTime(), WINDOW_SECONDS),
    ACCOUNT_STOPS_PER_WINDOW,
  );
  return hit.allowed
    ? null
    : problem(c, {
        type: 'rate-limited',
        title: 'Too Many Requests',
        status: 429,
        detail: `At most ${String(ACCOUNT_STOPS_PER_WINDOW)} per minute`,
        retryAfter: retryAfterOf(now.getTime(), WINDOW_SECONDS),
      });
}

/** The person who pressed, or the sign-in door when no person is linked to it. */
function pressedBy(c: Context): { readonly by: string; readonly actor: AccountStopActor } {
  const actor = auditActorOf(c.get('identity'));
  return {
    by: actor.actor,
    actor: { actorKind: actor.kind, ipCountry: c.req.header('CF-IPCountry') ?? null },
  };
}

async function stopAccount(c: Context): Promise<Response> {
  const account = await ownedAccountOf(c);
  if (account instanceof Response) {
    return account;
  }
  const now = new Date();
  const limited = await rateRefusal(c, account.id, 'stop', now);
  if (limited !== null) {
    return limited;
  }
  const { by, actor } = pressedBy(c);
  const { stop, opened, cancelled } = await new AccountStopsRepo(c.env.DB).stop(
    { id: newUlid(now.getTime()), accountId: account.id, at: now.toISOString(), by },
    actor,
  );
  c.get('logger').info('account stopped', { stopId: stop.id, opened, cancelled });
  const body: AccountStopDto = { id: stop.id, stoppedAt: stop.stoppedAt, cancelledJobs: cancelled };
  return c.json(body, opened ? 201 : 200);
}

async function resumeAccount(c: Context): Promise<Response> {
  const account = await ownedAccountOf(c);
  if (account instanceof Response) {
    return account;
  }
  const input = checkAccountResumeInput(await jsonBody(c));
  if (!input.ok) {
    return problem(c, {
      type: 'account-resume-invalid',
      title: 'Invalid request',
      status: 422,
      detail: input.detail,
      extensions: { field: input.field },
    });
  }
  const now = new Date();
  const limited = await rateRefusal(c, account.id, 'resume', now);
  if (limited !== null) {
    return limited;
  }
  const { by, actor } = pressedBy(c);
  const at = now.toISOString();
  const outcome = await new AccountStopsRepo(c.env.DB).resume(
    { accountId: account.id, stopId: input.value.stopId, at, by },
    actor,
  );
  switch (outcome.kind) {
    case 'stop-not-found':
      return problem(c, { type: 'stop-not-found', title: 'Stop not found', status: 404 });
    case 'stop-superseded':
      return problem(c, {
        type: 'stop-superseded',
        title: 'Conflict',
        status: 409,
        detail: 'The work was stopped again since; read the new stop before resuming',
      });
    case 'already-resumed':
      return problem(c, {
        type: 'already-resumed',
        title: 'Conflict',
        status: 409,
        detail: 'This stop was already lifted',
      });
    case 'resumed':
      break;
  }
  const logger = c.get('logger');
  logger.info('account resumed', { stopId: outcome.stop.id });
  // The resume is committed: a wake never fails it, and a stop pressed again meanwhile holds each step in its own write.
  for (const slug of await new OrchestrationRepo(c.env.DB).runProjectsOfAccount(
    account.id,
    RESUME_WAKES_MAX,
  )) {
    await wakeAfter(c.env.DB, logger, slug, 'account-resume', now);
  }
  const body: AccountResumeDto = { id: outcome.stop.id, stoppedAt: outcome.stop.stoppedAt, resumedAt: at };
  return c.json(body);
}

/**
 * `POST /api/v1/accounts/:id/stop` and `…/resume {stopId}` (#1559, docs/security/1559-stop-everything.md): an owner of
 * the account cancels all its work under way and holds the rest, and lifts exactly the stop they saw. Both are 404
 * while `enabled` is off, which it stays until slice 2 is complete.
 */
export function createAccountStopRoutes(options: { readonly enabled: boolean }): Hono<WorkerHonoEnv<ApiEnv>> {
  const whenEnabled =
    (handler: (c: Context) => Promise<Response>) =>
    async (c: Context): Promise<Response> =>
      options.enabled ? handler(c) : problem(c, { type: 'not-found', title: 'Not Found', status: 404 });
  return new Hono<WorkerHonoEnv<ApiEnv>>()
    .post('/:id/stop', writeLimit(SMALL_WRITE_MAX_BYTES), whenEnabled(stopAccount))
    .post('/:id/resume', writeLimit(SMALL_WRITE_MAX_BYTES), whenEnabled(resumeAccount));
}
