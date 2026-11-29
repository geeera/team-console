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
}

/** A device is dropped after this many failed deliveries in a row (threat model on #11). */
export const PUSH_PRUNE_AFTER_FAILURES = 5;
/** Push services keep an undelivered message this long (24 h, architect note on #11). */
export const PUSH_TTL_S = 24 * 60 * 60;
const DEFAULT_TIMEOUT_MS = 10_000;

type Outcome = 'sent' | 'gone' | 'failed';

/**
 * Fan-out to every stored device, one at a time (ECDH + AES-GCM per device; 2–3 devices fit the 10 ms CPU budget,
 * ADR 0001). A device that fails never stops the others: 404/410 delete it, any other failure counts towards
 * {@link PUSH_PRUNE_AFTER_FAILURES}, and a success resets the count.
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
    const started = this.now();
    const plaintext = new TextEncoder().encode(
      JSON.stringify(forEnvironment(message, this.options.environment)),
    );
    const subscriptions = await store.list();
    let sent = 0;
    let pruned = 0;
    let failed = 0;
    for (const subscription of subscriptions) {
      const outcome = await this.deliver(subscription, plaintext, options.topic);
      if (outcome === 'sent') {
        await store.markSuccess(subscription.endpoint, new Date(this.now()).toISOString());
        sent += 1;
      } else if (outcome === 'gone') {
        await store.removeAny(subscription.endpoint);
        pruned += 1;
      } else if ((await store.markFailure(subscription.endpoint, PUSH_PRUNE_AFTER_FAILURES)) === null) {
        pruned += 1;
      } else {
        failed += 1;
      }
    }
    this.options.logger?.info('push fan-out', {
      devices: subscriptions.length,
      sent,
      pruned,
      failed,
      durationMs: this.now() - started,
    });
    return { sent, pruned, failed };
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
  ): Promise<Outcome> {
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
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      await response.body?.cancel();
      if (response.status >= 200 && response.status < 300) {
        return 'sent';
      }
      // Only the host and the status: the endpoint path is the device's capability URL.
      this.options.logger?.warn('push delivery refused', { pushService, status: response.status });
      return response.status === 404 || response.status === 410 ? 'gone' : 'failed';
    } catch (error: unknown) {
      this.options.logger?.warn('push delivery failed', {
        pushService,
        error: error instanceof Error ? error.name : 'unknown',
      });
      return 'failed';
    }
  }
}
