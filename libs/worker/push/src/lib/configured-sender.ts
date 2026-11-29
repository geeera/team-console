import { isEnvironment } from '@shared/contracts';
import type { Logger } from '@worker/core';
import { PushMisconfiguredError, pushFetch, type PushFetchEnv } from './push-fetch';
import { PushSender, type FetchLike } from './send';
import { checkVapidConfig } from './vapid';

/** What building a sender reads of a Worker's bindings (api and hooks): the VAPID identity and the transport's vars. */
export interface PushSenderEnv extends PushFetchEnv {
  readonly VAPID_PUBLIC_KEY?: string | undefined;
  readonly VAPID_PRIVATE_KEY?: string | undefined;
  readonly VAPID_SUBJECT?: string | undefined;
}

export interface ConfiguredPushSenderOptions {
  /** The global `fetch` in a Worker; the fake push service in tests and local runs. */
  readonly fetch: FetchLike;
  readonly logger: Logger;
  readonly now?: () => number;
}

/**
 * The sender over a Worker's bindings, or `null` when push is not set up here — logged by setting name, never by
 * value, as `push misconfigured`. The one way a background fan-out (the hooks Worker's, an account notice's, the
 * Cron's digest) builds its sender: a missing key skips the push and never fails the request or the delivery. The
 * test-push route answers 503 instead and has its own checks.
 */
export function configuredPushSender(
  env: PushSenderEnv,
  options: ConfiguredPushSenderOptions,
): PushSender | null {
  const { logger } = options;
  const vapid = checkVapidConfig({
    publicKey: env.VAPID_PUBLIC_KEY,
    privateKey: env.VAPID_PRIVATE_KEY,
    subject: env.VAPID_SUBJECT,
  });
  if (!vapid.ok) {
    logger.error('push misconfigured', { invalid: vapid.invalid });
    return null;
  }
  let transport: FetchLike;
  try {
    transport = pushFetch(env, options.fetch);
  } catch (error: unknown) {
    if (!(error instanceof PushMisconfiguredError)) {
      throw error;
    }
    logger.error('push misconfigured', { invalid: ['PUSH_FAKE_ORIGIN'] });
    return null;
  }
  // The title prefix (#237) depends on it: never guess production for an unknown value.
  const environment: string = env.ENVIRONMENT;
  if (!isEnvironment(environment)) {
    logger.error('push misconfigured', { invalid: ['ENVIRONMENT'] });
    return null;
  }
  return new PushSender({
    vapid: vapid.config,
    fetch: transport,
    logger,
    environment,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
}
