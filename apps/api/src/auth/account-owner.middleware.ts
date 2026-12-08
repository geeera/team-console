import type { MiddlewareHandler } from 'hono';
import { problem, routePatternOf, type WorkerHonoEnv } from '@worker/core';
import type { ApiEnv } from '../env';
import { membershipsOf } from './scope';

/**
 * Whether the identity owns an account (#793): `account_members.role = 'owner'` read from D1 per request for a
 * session user, the owner's account for the Access door and the local bypass (`membershipsOf`). A member has
 * nothing behind the routes that use this: push devices and notices are the owners' (security pass on #793).
 */
export function isAccountOwner(
  identity: Parameters<typeof membershipsOf>[0],
  env: Pick<ApiEnv, 'ENVIRONMENT' | 'AUTH_MODE'>,
): boolean {
  return membershipsOf(identity, env).some((membership) => membership.role === 'owner');
}

export interface AccountOwnerOnlyOptions {
  /** The log line of a refusal, so each router keeps its own (`push route refused`, `notices route refused`). */
  readonly refused: string;
  /** The problem's `detail`, in the route's own words. */
  readonly detail: string;
}

/**
 * 403 `account-owner-only` for an identity that owns no account; mounted after `userOrOwnerMiddleware`, which has
 * already refused everything that is not a user or the environment's owner. The one shape of this refusal for
 * `/push/*` and `/notices/*`, so a member is told the same thing on both.
 */
export function accountOwnerOnlyMiddleware(
  options: AccountOwnerOnlyOptions,
): MiddlewareHandler<WorkerHonoEnv<ApiEnv>> {
  return async (c, next) => {
    if (!isAccountOwner(c.get('identity'), c.env)) {
      c.get('logger').warn(options.refused, {
        reason: 'account-owner-only',
        identity: c.get('identity').kind,
        method: c.req.method,
        route: routePatternOf(c),
      });
      return problem(c, {
        type: 'account-owner-only',
        title: 'Forbidden',
        status: 403,
        detail: options.detail,
      });
    }
    await next();
    return;
  };
}
