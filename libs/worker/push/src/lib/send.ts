import { encryptNotification, vapidHeaders } from '@block65/webcrypto-web-push';
import type { Logger } from '@worker/core';
import type { Environment } from '@shared/contracts';
import { forEnvironment, type PushNotification } from './message';
import { isAllowedPushEndpoint } from './subscription';
import type { VapidConfig } from './vapid';

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/** What the sender needs of a stored subscription. */
export interface StoredPushSubscription {
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
}

/** Where subscriptions live (`PushSubscriptionsRepo` of `@worker/db` in the Workers). */
export interface PushSubscriptionStore {
  list(): Promise<readonly StoredPushSubscription[]>;
  markSuccess(endpoint: string, at: string): Promise<void>;
  /** Returns the failures in a row, or `null` once the row is deleted. */
  markFailure(endpoint: string, pruneAt: number): Promise<number | null>;
  /** Deletes the row whoever's device it is: the push service said the endpoint is gone (404/410). */
  removeAny(endpoint: string): Promise<boolean>;
}

/** A store that also knows whose device each row is (#793): the per-user fan-out of {@link PushSender.sendToUsers}. */
export interface PushUserSubscriptionStore extends PushSubscriptionStore {
  /** The devices of these users only; a row without a user is never one of them. */
  listForUsers(userIds: readonly string[]): Promise<readonly StoredPushSubscription[]>;
}

/**
 * The same store with another `list`: what `sendToAll` fans out to is whatever `list` answers, while every mark and
 * prune still lands on the real rows. How a subset of devices (one user's, some users') is sent to without a second
 * copy of the delivery loop.
 */
export function pushStoreOver(
  store: PushSubscriptionStore,
  list: () => Promise<readonly StoredPushSubscription[]>,
): PushSubscriptionStore {
  return {
    list,
    markSuccess: (endpoint, at) => store.markSuccess(endpoint, at),
    markFailure: (endpoint, pruneAt) => store.markFailure(endpoint, pruneAt),
    removeAny: (endpoint) => store.removeAny(endpoint),
  };
}

export interface PushSendResult {
  readonly sent: number;
  readonly pruned: number;
  readonly failed: number;
}

export interface PushSenderOptions {
  readonly vapid: VapidConfig;
  /** The global `fetch` in a Worker; a fake push service in tests and local runs. */
  readonly fetch: FetchLike;
  readonly logger?: Logger;
  readonly now?: () => number;
  readonly timeoutMs?: number;
  /** The sending Worker's environment: outside production every title is prefixed (#237, {@link forEnvironment}). */
  readonly environment: Environment;
}

/**
 * The `Topic` header (RFC 8030 §5.4): at most 32 characters of the URL-safe base64 alphabet. A push service keeps one
 * undelivered message per topic, so a re-delivery replaces the earlier one on the device instead of stacking.
 */
const TOPIC = /^[A-Za-z0-9_-]{1,32}$/;

export function isPushTopic(value: unknown): value is string {
  return typeof value === 'string' && TOPIC.test(value);
}

export class InvalidPushTopicError extends Error {
  constructor() {
    super('a push topic is 1–32 characters of the URL-safe base64 alphabet');
    this.name = 'InvalidPushTopicError';
  }
}

export interface PushSendOptions {
  /** Collapses undelivered messages at the push service (#793: the notice id, so a replay never shows twice). */
  readonly topic?: string;
  /**
   * How many deliveries run at once (default 1, the request routes' sequential loop). A background fan-out over many
   * devices (#793) raises it so one slow push service cannot hold the rest of the queue: the wait is network time,
   * not CPU, so the Worker's CPU budget is untouched while the wall clock inside `waitUntil` is spent on fewer rounds.
   */
  readonly concurrency?: number;
  /**
   * How long, from the start of this fan-out, devices are still attempted: a fan-out that runs after the response
   * must end inside the background budget. A device not reached by then is neither sent to nor counted against (it
   * did not fail); it is logged as `skipped`. A delivery in flight has its timeout cut to what is left. Relative, not
   * an instant, so a caller's clock and the sender's never have to agree.
   */
  readonly deadlineMs?: number;
}

/** The most deliveries any caller may run at once: beyond this the push services' own rate limits take over. */
export const PUSH_CONCURRENCY_MAX = 16;

export class InvalidPushConcurrencyError extends Error {
  constructor() {
    super(`push concurrency is an integer between 1 and ${String(PUSH_CONCURRENCY_MAX)}`);
    this.name = 'InvalidPushConcurrencyError';
  }
}

/** A device is dropped after this many failed deliveries in a row (threat model on #11). */
export const PUSH_PRUNE_AFTER_FAILURES = 5;
/** Push services keep an undelivered message this long (24 h, architect note on #11). */
export const PUSH_TTL_S = 24 * 60 * 60;
const DEFAULT_TIMEOUT_MS = 10_000;

/** `skipped`: the fan-out's deadline cut this delivery short; nothing is held against the device. */
type Outcome = 'sent' | 'gone' | 'failed' | 'skipped';

/**
 * Fan-out to every stored device, one at a time unless `concurrency` says otherwise (ECDH + AES-GCM per device; 2–3
 * devices fit the 10 ms CPU budget, ADR 0001). A device that fails never stops the others: 404/410 delete it, any
 * other failure counts towards {@link PUSH_PRUNE_AFTER_FAILURES}, and a success resets the count.
 */
export class PushSender {
  private readonly now: () => number;
  private readonly timeoutMs: number;

  constructor(private readonly options: PushSenderOptions) {
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async sendToAll(
    store: PushSubscriptionStore,
    message: PushNotification,
    options: PushSendOptions = {},
  ): Promise<PushSendResult> {
    if (options.topic !== undefined && !isPushTopic(options.topic)) {
      throw new InvalidPushTopicError();
    }
    const concurrency = options.concurrency ?? 1;
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > PUSH_CONCURRENCY_MAX) {
      throw new InvalidPushConcurrencyError();
    }
    if (
      options.deadlineMs !== undefined &&
      !(Number.isFinite(options.deadlineMs) && options.deadlineMs >= 0)
    ) {
      throw new RangeError('push deadlineMs is a non-negative number of milliseconds');
    }
    const started = this.now();
    const deadlineAt = options.deadlineMs === undefined ? undefined : started + options.deadlineMs;
    const plaintext = new TextEncoder().encode(
      JSON.stringify(forEnvironment(message, this.options.environment)),
    );
    const subscriptions = await store.list();
    const totals = { sent: 0, pruned: 0, failed: 0, skipped: 0 };
    // A small pool over one shared cursor: each worker takes the next device until none is left or the deadline has
    // passed. The store's marks stay per device, so a worker's outcome never waits on another's.
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < subscriptions.length) {
        const subscription = subscriptions[next];
        next += 1;
        if (subscription === undefined) {
          return;
        }
        if (deadlineAt !== undefined && this.now() >= deadlineAt) {
          totals.skipped += 1;
          continue;
        }
        const outcome = await this.deliver(subscription, plaintext, options.topic, deadlineAt);
        if (outcome === 'skipped') {
          totals.skipped += 1;
        } else if (outcome === 'sent') {
          await store.markSuccess(subscription.endpoint, new Date(this.now()).toISOString());
          totals.sent += 1;
        } else if (outcome === 'gone') {
          await store.removeAny(subscription.endpoint);
          totals.pruned += 1;
        } else if ((await store.markFailure(subscription.endpoint, PUSH_PRUNE_AFTER_FAILURES)) === null) {
          totals.pruned += 1;
        } else {
          totals.failed += 1;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, subscriptions.length) }, worker));
    this.options.logger?.info('push fan-out', {
      devices: subscriptions.length,
      sent: totals.sent,
      pruned: totals.pruned,
      failed: totals.failed,
      skipped: totals.skipped,
      concurrency,
      durationMs: this.now() - started,
    });
    return { sent: totals.sent, pruned: totals.pruned, failed: totals.failed };
  }

  /**
   * The same fan-out over the devices of `userIds` alone (#793, security pass: a notice reaches its account's owners
   * and never another user's phone). `sendToAll` over a view of the store, so 404/410 pruning, failure counting, the
   * TTL and the environment prefix are the same code path. No users: nothing is listed or sent.
   */
  async sendToUsers(
    store: PushUserSubscriptionStore,
    userIds: readonly string[],
    message: PushNotification,
    options: PushSendOptions = {},
  ): Promise<PushSendResult> {
    return this.sendToAll(
      pushStoreOver(store, () => (userIds.length === 0 ? Promise.resolve([]) : store.listForUsers(userIds))),
      message,
      options,
    );
  }

  private async deliver(
    subscription: StoredPushSubscription,
    plaintext: Uint8Array,
    topic: string | undefined,
    deadlineAt: number | undefined,
  ): Promise<Outcome> {
    // The per-device timeout, cut to what is left before the deadline (at least a tick, so the request is made). A
    // delivery the cut aborts is the fan-out's budget running out, not the device's fault: `skipped`, never a failure.
    const remainingMs = deadlineAt === undefined ? Infinity : deadlineAt - this.now();
    const isCutByDeadline = remainingMs < this.timeoutMs;
    const timeoutMs = isCutByDeadline ? Math.max(1, remainingMs) : this.timeoutMs;
    // Rows are checked on the way in; checked again here because this is the request that carries our VAPID JWT.
    if (!isAllowedPushEndpoint(subscription.endpoint)) {
      this.options.logger?.warn('push endpoint refused', { reason: 'not-allowed' });
      return 'gone';
    }
    // `pushService`, not `service`: the logger's context already uses `service` for the Worker's name.
    const pushService = new URL(subscription.endpoint).host;
    try {
      const target = {
        endpoint: subscription.endpoint,
        expirationTime: null,
        keys: { p256dh: subscription.p256dh, auth: subscription.auth },
      };
      const { headers } = await vapidHeaders(target, this.options.vapid);
      const body = await encryptNotification(target, plaintext);
      const response = await this.options.fetch(subscription.endpoint, {
        method: 'POST',
        headers: {
          ...headers,
          TTL: String(PUSH_TTL_S),
          Urgency: 'high',
          ...(topic === undefined ? {} : { Topic: topic }),
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
        },
        body,
        // A push service never redirects; following one would send the JWT and payload elsewhere.
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
      await response.body?.cancel();
      if (response.status >= 200 && response.status < 300) {
        return 'sent';
      }
      // Only the host and the status: the endpoint path is the device's capability URL.
      this.options.logger?.warn('push delivery refused', { pushService, status: response.status });
      return response.status === 404 || response.status === 410 ? 'gone' : 'failed';
    } catch (error: unknown) {
      const name = error instanceof Error ? error.name : 'unknown';
      if (isCutByDeadline && (name === 'TimeoutError' || name === 'AbortError')) {
        this.options.logger?.info('push delivery skipped', { pushService, reason: 'deadline' });
        return 'skipped';
      }
      this.options.logger?.warn('push delivery failed', { pushService, error: name });
      return 'failed';
    }
  }
}
