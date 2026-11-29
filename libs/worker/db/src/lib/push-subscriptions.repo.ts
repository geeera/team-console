import type { PushLanguage } from '@shared/contracts';

/**
 * A stored browser push subscription (`push_subscriptions`, migrations 0009 and 0050). `userId` is the user whose
 * browser this is; `null` only for a device of the environment's owner registered while that owner has no user row
 * (the Access door before the link, the local bypass) — see 0050.
 */
export interface PushSubscriptionRow {
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
  readonly userAgent: string | null;
  readonly userId: string | null;
  readonly language: PushLanguage;
  /** ISO 8601 UTC. */
  readonly createdAt: string;
  readonly lastSuccessAt: string | null;
  readonly failures: number;
}

/** A subscription to store; the caller has validated the endpoint and keys, and `userId` comes from the identity. */
export interface NewPushSubscription {
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
  readonly userAgent: string | null;
  readonly userId: string | null;
  readonly language: PushLanguage;
}

export type PushUpsertOutcome =
  | { readonly kind: 'stored'; readonly evicted: number }
  /**
   * The endpoint is another user's device (security pass on #793): an upsert keyed by endpoint must never re-assign
   * it. Nothing was written.
   */
  | { readonly kind: 'owned-by-another-user' };

interface Row {
  endpoint: string;
  p256dh: string;
  auth: string;
  user_agent: string | null;
  user_id: string | null;
  language: PushLanguage;
  created_at: string;
  last_success_at: string | null;
  failures: number;
}

const COLUMNS =
  'endpoint, p256dh, auth, user_agent, user_id, language, created_at, last_success_at, failures';

function toPushSubscription(row: Row): PushSubscriptionRow {
  return {
    endpoint: row.endpoint,
    p256dh: row.p256dh,
    auth: row.auth,
    userAgent: row.user_agent,
    userId: row.user_id,
    language: row.language,
    createdAt: row.created_at,
    lastSuccessAt: row.last_success_at,
    failures: row.failures,
  };
}

/**
 * The users' devices (#11, per user since #793). Every write is one statement or one D1 batch (a transaction), so a
 * subscribe that arrives while a send prunes cannot leave a user with more than `max` rows or resurrect a pruned one
 * with stale keys.
 */
export class PushSubscriptionsRepo {
  constructor(private readonly db: D1Database) {}

  /** Every device of every user, newest first: the webhook fan-out to the environment (`PushSender.sendToAll`). */
  async list(): Promise<PushSubscriptionRow[]> {
    const { results } = await this.db
      .prepare(`SELECT ${COLUMNS} FROM push_subscriptions ORDER BY created_at DESC, endpoint`)
      .all<Row>();
    return results.map(toPushSubscription);
  }

  /**
   * Inserts or refreshes the subscription (new keys and language, failures cleared, `created_at` kept), then keeps at
   * most `max` rows **of this user** by evicting their devices that have gone longest without a delivery. A row owned by
   * another user is left alone and answered as `owned-by-another-user`; a row with no user yet (0050) is adopted. One
   * batch: the refresh of a row the user may touch, the insert where none exists, and the eviction among the user's
   * other rows only once this endpoint is theirs.
   */
  async upsert(subscription: NewPushSubscription, now: string, max: number): Promise<PushUpsertOutcome> {
    if (!Number.isInteger(max) || max < 1) {
      throw new Error(`max must be a positive integer: ${String(max)}`);
    }
    const { endpoint, p256dh, auth, userAgent, userId, language } = subscription;
    const [refreshed, inserted, evicted] = await this.db.batch([
      this.db
        .prepare(
          `UPDATE push_subscriptions
           SET p256dh = ?2, auth = ?3, user_agent = ?4, user_id = ?5, language = ?6, failures = 0
           WHERE endpoint = ?1 AND (user_id IS NULL OR user_id IS ?5)`,
        )
        .bind(endpoint, p256dh, auth, userAgent, userId, language),
      this.db
        .prepare(
          `INSERT INTO push_subscriptions (${COLUMNS})
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, 0
           WHERE NOT EXISTS (SELECT 1 FROM push_subscriptions WHERE endpoint = ?1)`,
        )
        .bind(endpoint, p256dh, auth, userAgent, userId, language, now),
      this.db
        .prepare(
          `DELETE FROM push_subscriptions WHERE endpoint IN (
             SELECT endpoint FROM push_subscriptions WHERE endpoint <> ?1 AND user_id IS ?2
             ORDER BY COALESCE(last_success_at, created_at) DESC, created_at DESC, endpoint
             LIMIT -1 OFFSET ?3
           ) AND EXISTS (SELECT 1 FROM push_subscriptions WHERE endpoint = ?1 AND user_id IS ?2)`,
        )
        .bind(endpoint, userId, max - 1),
    ]);
    if ((refreshed?.meta.changes ?? 0) + (inserted?.meta.changes ?? 0) === 0) {
      return { kind: 'owned-by-another-user' };
    }
    return { kind: 'stored', evicted: evicted?.meta.changes ?? 0 };
  }

  /** Returns whether a row was removed. */
  async remove(endpoint: string): Promise<boolean> {
    const result = await this.db
      .prepare('DELETE FROM push_subscriptions WHERE endpoint = ?1')
      .bind(endpoint)
      .run();
    return result.meta.changes > 0;
  }

  async markSuccess(endpoint: string, at: string): Promise<void> {
    await this.db
      .prepare('UPDATE push_subscriptions SET last_success_at = ?2, failures = 0 WHERE endpoint = ?1')
      .bind(endpoint, at)
      .run();
  }

  /**
   * Counts one more failure in a row and deletes the row once it reaches `pruneAt`. Returns the new count, or
   * `null` when the row is gone (pruned now, or removed meanwhile).
   */
  async markFailure(endpoint: string, pruneAt: number): Promise<number | null> {
    const [updated] = await this.db.batch<{ failures: number }>([
      this.db
        .prepare(
          'UPDATE push_subscriptions SET failures = failures + 1 WHERE endpoint = ?1 RETURNING failures',
        )
        .bind(endpoint),
      this.db
        .prepare('DELETE FROM push_subscriptions WHERE endpoint = ?1 AND failures >= ?2')
        .bind(endpoint, pruneAt),
    ]);
    const failures = updated?.results[0]?.failures;
    return failures === undefined || failures >= pruneAt ? null : failures;
  }
}

export type PushTestClaim =
  { readonly claimed: true } | { readonly claimed: false; readonly retryAfterMs: number };

/** The once-per-interval lock of "Send a test" (`push_test_sends`, migration 0009). */
export class PushTestSendsRepo {
  constructor(private readonly db: D1Database) {}

  /** Takes the lock at `nowMs` unless the last claim is younger than `intervalMs`; one statement, so two taps claim once. */
  async claim(nowMs: number, intervalMs: number): Promise<PushTestClaim> {
    const claimed = await this.db
      .prepare(
        `INSERT INTO push_test_sends (id, sent_at) VALUES (1, ?1)
         ON CONFLICT (id) DO UPDATE SET sent_at = excluded.sent_at WHERE push_test_sends.sent_at <= ?2
         RETURNING sent_at`,
      )
      .bind(nowMs, nowMs - intervalMs)
      .first<{ sent_at: number }>();
    if (claimed !== null) {
      return { claimed: true };
    }
    const last = await this.db
      .prepare('SELECT sent_at FROM push_test_sends WHERE id = 1')
      .first<{ sent_at: number }>();
    const retryAfterMs = last === null ? intervalMs : Math.max(0, last.sent_at + intervalMs - nowMs);
    return { claimed: false, retryAfterMs };
  }
}
