import { encryptNotification, vapidHeaders } from '@block65/webcrypto-web-push';
import type { Logger } from '@worker/core';
import { PUSH_LANGUAGES, type Environment, type PushLanguage } from '@shared/contracts';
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

/** A stored subscription that knows its language (#782): what {@link PushSender.sendInDeviceLanguages} groups by. */
export interface StoredLanguagePushSubscription extends StoredPushSubscription {
  readonly language: PushLanguage;
}

/**
 * Where a fan-out records what happened to each device (`PushSubscriptionsRepo` of `@worker/db` in the Workers). It
 * has no environment-wide list on purpose (#1286): every fan-out is handed its recipients' devices, so no caller can
 * send to every stored device by accident.
 */
export interface PushDeliveryStore {
  markSuccess(endpoint: string, at: string): Promise<void>;
  /** Returns the failures in a row, or `null` once the row is deleted. */
  markFailure(endpoint: string, pruneAt: number): Promise<number | null>;
  /** Deletes the row whoever's device it is: the push service said the endpoint is gone (404/410). */
  removeAny(endpoint: string): Promise<boolean>;
}

/** A store that also lists the devices of given users (#793): the per-user fan-out of {@link PushSender.sendToUsers}. */
export interface PushUserSubscriptionStore extends PushDeliveryStore {
  /** The devices of these users only; a row without a user is never one of them. */
  listForUsers(userIds: readonly string[]): Promise<readonly StoredPushSubscription[]>;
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

/** Refuses options no fan-out may run with, before anything is listed or sent; answers the concurrency to use. */
function checkedConcurrency(options: PushSendOptions): number {
  if (options.topic !== undefined && !isPushTopic(options.topic)) {
    throw new InvalidPushTopicError();
  }
  const concurrency = options.concurrency ?? 1;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > PUSH_CONCURRENCY_MAX) {
    throw new InvalidPushConcurrencyError();
  }
  if (options.deadlineMs !== undefined && !(Number.isFinite(options.deadlineMs) && options.deadlineMs >= 0)) {
    throw new RangeError('push deadlineMs is a non-negative number of milliseconds');
  }
  return concurrency;
}

/**
 * Fan-out to the devices it is handed, one at a time unless `concurrency` says otherwise (ECDH + AES-GCM per device;
 * 2–3 devices fit the 10 ms CPU budget, ADR 0001). A device that fails never stops the others: 404/410 delete it, any
 * other failure counts towards {@link PUSH_PRUNE_AFTER_FAILURES}, and a success resets the count.
 */
export class PushSender {
  private readonly now: () => number;
  private readonly timeoutMs: number;

  constructor(private readonly options: PushSenderOptions) {
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /**
   * Sends `message` to exactly these devices. A store write that throws is logged by error name and the device is
   * counted by what reached it (#1286): a delivered push stays `sent`, an unrecorded prune or failure is `failed`.
   * The fan-out goes on, so one store hiccup never discards what the other devices already received.
   */
  async sendToDevices(
    store: PushDeliveryStore,
    devices: readonly StoredPushSubscription[],
    message: PushNotification,
    options: PushSendOptions = {},
  ): Promise<PushSendResult> {
    return this.fanOut(store, devices, message, options, checkedConcurrency(options));
  }

  /** The fan-out proper; callers have already run {@link checkedConcurrency}, so it is not repeated per call. */
  private async fanOut(
    store: PushDeliveryStore,
    devices: readonly StoredPushSubscription[],
    message: PushNotification,
    options: PushSendOptions,
    concurrency: number,
  ): Promise<PushSendResult> {
    const started = this.now();
    const deadlineAt = options.deadlineMs === undefined ? undefined : started + options.deadlineMs;
    const plaintext = new TextEncoder().encode(
      JSON.stringify(forEnvironment(message, this.options.environment)),
    );
    const totals = { sent: 0, pruned: 0, failed: 0, skipped: 0 };
    // A small pool over one shared cursor: each worker takes the next device until none is left or the deadline has
    // passed. The store's marks stay per device, so a worker's outcome never waits on another's.
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < devices.length) {
        const subscription = devices[next];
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
          continue;
        }
        totals[await this.record(store, subscription.endpoint, outcome)] += 1;
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, devices.length) }, worker));
    this.options.logger?.info('push fan-out', {
      devices: devices.length,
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
   * and never another user's phone). No users: nothing is listed or sent.
   */
  async sendToUsers(
    store: PushUserSubscriptionStore,
    userIds: readonly string[],
    message: PushNotification,
    options: PushSendOptions = {},
  ): Promise<PushSendResult> {
    const concurrency = checkedConcurrency(options);
    const devices = userIds.length === 0 ? [] : await store.listForUsers(userIds);
    return this.fanOut(store, devices, message, options, concurrency);
  }

  /**
   * One copy per language (#782): each device gets `messageOf(its language)`; a language whose copy is `null` is not
   * sent. `deadlineMs` is one budget for the whole fan-out: a later language group gets what the earlier ones left.
   * The hooks' webhook push, the chat reply push and the account notices all fan out through here (#1286).
   */
  async sendInDeviceLanguages(
    store: PushDeliveryStore,
    devices: readonly StoredLanguagePushSubscription[],
    messageOf: (language: PushLanguage) => PushNotification | null,
    options: PushSendOptions = {},
  ): Promise<PushSendResult> {
    checkedConcurrency(options);
    const deadlineAt = options.deadlineMs === undefined ? undefined : this.now() + options.deadlineMs;
    const totals = { sent: 0, pruned: 0, failed: 0 };
    for (const language of PUSH_LANGUAGES) {
      const group = devices.filter((device) => device.language === language);
      const message = group.length === 0 ? null : messageOf(language);
      if (message === null) {
        continue;
      }
      const result = await this.sendToDevices(store, group, message, {
        ...options,
        ...(deadlineAt === undefined ? {} : { deadlineMs: Math.max(0, deadlineAt - this.now()) }),
      });
      totals.sent += result.sent;
      totals.pruned += result.pruned;
      totals.failed += result.failed;
    }
    return totals;
  }

  /** Writes one delivery's outcome to the store and answers how it counts. */
  private async record(
    store: PushDeliveryStore,
    endpoint: string,
    outcome: Exclude<Outcome, 'skipped'>,
  ): Promise<keyof PushSendResult> {
    try {
      if (outcome === 'sent') {
        await store.markSuccess(endpoint, new Date(this.now()).toISOString());
        return 'sent';
      }
      if (outcome === 'gone') {
        await store.removeAny(endpoint);
        return 'pruned';
      }
      return (await store.markFailure(endpoint, PUSH_PRUNE_AFTER_FAILURES)) === null ? 'pruned' : 'failed';
    } catch (error: unknown) {
      // Only the error's name: the endpoint is the device's capability URL.
      this.options.logger?.error('push store write failed', {
        outcome,
        error: error instanceof Error ? error.name : 'unknown',
      });
      return outcome === 'sent' ? 'sent' : 'failed';
    }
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
