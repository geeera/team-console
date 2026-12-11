import { Hono } from 'hono';
import {
  checkLimitPolicyWrite,
  entitlementsOf,
  isTimezone,
  localDayStartsOf,
  localMonthStartOf,
  type AccountLimitPolicyDto,
  type RunnerSpendDto,
} from '@shared/contracts';
import { runnerSpendOf } from '@worker/analytics';
import { problem, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import { AccountsRepo, AnalyticsRepo, AuditRepo, RunnerLimitsRepo, RunnersRepo } from '@worker/db';
import { auditActorOf } from '../auth/scope';
import type { ApiEnv } from '../env';
import { jsonBody } from '../json-body';
import { accountLimitPolicyOf, accountLimitsOf, signInOf } from '../read-models/account-limits';
import { SMALL_WRITE_MAX_BYTES, writeLimit } from '../tracker/http';
import { ownedAccountOf } from './accounts';

type Context = WorkerContext<ApiEnv>;

const DEFAULT_TIMEZONE = 'UTC';

async function policyBlockOf(c: Context, accountId: string): Promise<AccountLimitPolicyDto | null> {
  const [stored, changed] = await Promise.all([
    new AccountsRepo(c.env.DB).limitPolicyOf(accountId),
    new AuditRepo(c.env.DB).latestOfKind(accountId, 'limit-policy.changed'),
  ]);
  return stored === null
    ? null
    : accountLimitPolicyOf(stored, changed, auditActorOf(c.get('identity')).actor);
}

function accountGone(c: Context): Response {
  return problem(c, { type: 'account-not-found', title: 'Account not found', status: 404 });
}

/**
 * `GET /api/v1/accounts/:id/limits` and `PUT …/limit-policy` (#1326 S2, «Лимиты»): the account owner's, as every
 * account route (`ownedAccountOf`: a member 403 `account-owner-only`, anyone else 404), behind the app's auth, scope
 * and CSRF middleware. The read is the owner's own runners' windows, trends, spend and the policy; the write is the
 * policy alone, checked by `checkLimitPolicy` before `setLimitPolicy` (which trusts its caller), compare-and-set on the
 * revision the editor read (409 `limit-policy-stale`) and audited in the same batch.
 */
export function createAccountLimitsRoutes(): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>()
    .get('/:id/limits', async (c) => {
      const account = await ownedAccountOf(c);
      if (account instanceof Response) {
        return account;
      }
      const timezone = c.req.query('tz') ?? DEFAULT_TIMEZONE;
      if (!isTimezone(timezone)) {
        return problem(c, {
          type: 'query-invalid',
          title: 'Invalid request',
          status: 400,
          detail: 'tz must be an IANA timezone such as Europe/Kyiv',
        });
      }
      const now = new Date();
      const dayStarts = localDayStartsOf(timezone, now);
      const monthStart = localMonthStartOf(timezone, now);
      const limits = new RunnerLimitsRepo(c.env.DB);
      // Actions identities are one finished run each, never a machine with a sign-in (#668).
      const runners = (await new RunnersRepo(c.env.DB).listForAccount(account.id)).filter(
        (runner) => runner.revokedAt === null && runner.isolation !== 'actions-ephemeral',
      );
      const [readings, trends, live, policy] = await Promise.all([
        limits.latestOfAccount(account.id),
        limits.trendOf(account.id, dayStarts),
        limits.liveJobsOf(account.id),
        policyBlockOf(c, account.id),
      ]);
      if (policy === null) {
        return accountGone(c);
      }
      const apiKeyRunners = runners
        .filter((runner) => signInOf(runner, readings.get(runner.id) ?? []) === 'api_key')
        .map((runner) => runner.id);
      const [weekStart = monthStart] = dayStarts;
      const costs = await new AnalyticsRepo(c.env.DB).runnerCostsOf(
        account.id,
        apiKeyRunners,
        weekStart < monthStart ? weekStart : monthStart,
      );
      const spend = new Map<string, RunnerSpendDto>(
        apiKeyRunners.map((id) => [
          id,
          runnerSpendOf(
            costs.filter((cost) => cost.runnerId === id),
            dayStarts,
            monthStart,
          ),
        ]),
      );
      c.header('Cache-Control', 'no-store');
      return c.json(
        accountLimitsOf({
          now,
          timezone,
          planCap: entitlementsOf(account).maxConcurrency,
          runners,
          readings,
          trends,
          spend,
          live,
          policy,
        }),
      );
    })

    .put('/:id/limit-policy', writeLimit(SMALL_WRITE_MAX_BYTES), async (c) => {
      const account = await ownedAccountOf(c);
      if (account instanceof Response) {
        return account;
      }
      const input = checkLimitPolicyWrite(await jsonBody(c));
      if (!input.ok) {
        c.get('logger').info('limit policy refused', { field: input.field });
        return problem(c, {
          type: 'limit-policy-invalid',
          title: 'Invalid request',
          status: 422,
          detail: input.detail,
          extensions: { field: input.field },
        });
      }
      const actor = auditActorOf(c.get('identity'));
      const at = new Date().toISOString();
      const written = await new AccountsRepo(c.env.DB).setLimitPolicy(
        account.id,
        input.value.policy,
        input.value.revision,
        { at, actorKind: actor.kind, actor: actor.actor, ipCountry: c.req.header('CF-IPCountry') ?? null },
      );
      if (written.kind === 'stale') {
        c.get('logger').info('limit policy refused', { reason: 'stale' });
        return problem(c, {
          type: 'limit-policy-stale',
          title: 'Conflict',
          status: 409,
          detail: 'The rule changed since it was read; read it again and save over the new version',
        });
      }
      c.get('logger').info('limit policy saved', { revision: written.revision });
      const body = accountLimitPolicyOf(
        { policy: input.value.policy, revision: written.revision },
        { at, actor: actor.actor },
        actor.actor,
      );
      return c.json(body);
    });
}
