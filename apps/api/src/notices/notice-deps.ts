import type { Logger, WorkerContext } from '@worker/core';
import type { NoticeDeps, NoticeSweepDeps } from '@worker/notices';
import { configuredPushSender, type FetchLike } from '@worker/push';
import type { ApiEnv } from '../env';

/** The push seams of a route or sweep that notifies owners (#793): the fake push service and a clock in tests. */
export interface NoticePushOptions {
  readonly pushFetch?: FetchLike;
  readonly pushNow?: () => number;
}

const realFetch: FetchLike = async (input, init) => fetch(input, init);

/**
 * What `@worker/notices` needs of a request: D1, the request's logger, the clock, a sender built lazily from the
 * bindings (so an environment without push logs once per push, not per request) and the execution context's
 * `waitUntil`, which runs the fan-out after the response.
 */
export function noticeDepsOf(c: WorkerContext<ApiEnv>, options: NoticePushOptions): NoticeDeps {
  return {
    ...noticeSweepDepsOf(c.env, c.get('logger'), options),
    waitUntil: (task) => {
      c.executionCtx.waitUntil(task);
    },
  };
}

/** The same without a request: the Cron's digest sweep. */
export function noticeSweepDepsOf(env: ApiEnv, logger: Logger, options: NoticePushOptions): NoticeSweepDeps {
  const now = options.pushNow ?? Date.now;
  const baseFetch = options.pushFetch ?? realFetch;
  return {
    db: env.DB,
    logger,
    now,
    sender: () => configuredPushSender(env, { fetch: baseFetch, logger, now }),
  };
}
