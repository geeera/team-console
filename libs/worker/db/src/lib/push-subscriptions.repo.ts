import { isPushLanguage, REFERENCE_LANGUAGE, type PushLanguage } from '@shared/contracts';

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

/**
 * Whose devices a route reads, stores or removes (#793): the identity's own user, never a body member. `adoptsUserless`
 * is the environment's owner alone (the Access door or the local bypass — the identity the 0050 backfill would have
 * given `OWNER_USER_ID`): the only one who sees, removes or takes over a user-less row, since only that owner's
 * browsers could have registered one. Every other account owner is answered as if the row were another user's.
 */
export interface DeviceOwner {
  readonly userId: string | null;
  readonly adoptsUserless: boolean;
}

/** A subscription to store; the caller has validated the endpoint and keys, and `owner` comes from the identity. */
export interface NewPushSubscription {
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
  readonly userAgent: string | null;
  readonly owner: DeviceOwner;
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
  /** Any stored string: the column has no CHECK since 0058; `toPushSubscription` narrows it. */
  language: string;
  created_at: string;
  last_success_at: string | null;
  failures: number;
}

const COLUMNS =
  'endpoint, p256dh, auth, user_agent, user_id, language, created_at, last_success_at, failures';

/**
 * D1 binds at most 100 parameters per statement; `listForUsers` walks the ids in slices of this size. The owners of
 * one account are a handful, so one slice is the common case.
 */
const USER_IDS_PER_QUERY = 50;

/** The rows a `DeviceOwner` may touch: `user_id IS <userId>`, plus the user-less ones for the environment's owner. */
function ownedRowSql(userId: string, adopts: string): string {
  return `(user_id IS ${userId} OR (user_id IS NULL AND ${adopts} = 1))`;
}

function toPushSubscription(row: Row): PushSubscriptionRow {
  return {
    endpoint: row.endpoint,
    p256dh: row.p256dh,
    auth: row.auth,
    userAgent: row.user_agent,
    userId: row.user_id,
    // The column has no CHECK since 0058: a value this build does not speak reads as the reference language.
    language: isPushLanguage(row.language) ? row.language : REFERENCE_LANGUAGE,
    createdAt: row.created_at,
    lastSuccessAt: row.last_success_at,
    failures: row.failures,
  };
}

/**
 * The users' devices (#11, per user since #793). There is no environment-wide list on purpose (#1286): every read is
 * scoped to a user (`listOf`) or to given users (`listForUsers`), so no fan-out can reach every stored device. Every
 * write is one statement or one D1 batch (a transaction), so a subscribe that arrives while a send prunes cannot
 * leave a user with more than `max` rows or resurrect a pruned one with stale keys.
 */
export class PushSubscriptionsRepo {
  constructor(private readonly db: D1Database) {}

  /** The owner's own devices, newest first: the device list and the test push of `/api/v1/push/*` (#793). */
  async listOf(owner: DeviceOwner): Promise<PushSubscriptionRow[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM push_subscriptions
         WHERE ${ownedRowSql('?1', '?2')}
         ORDER BY created_at DESC, endpoint`,
      )
      .bind(owner.userId, owner.adoptsUserless ? 1 : 0)
      .all<Row>();
    return results.map(toPushSubscription);
  }

  /**
   * The devices of these users, newest first: the per-user fan-out (`PushSender.sendToUsers`, #793). A user-less row
   * never matches (`IN` does not match NULL), an empty list asks nothing of D1, and the ids are bound, never
   * interpolated.
   */
  async listForUsers(userIds: readonly string[]): Promise<PushSubscriptionRow[]> {
    const distinct = [...new Set(userIds)];
    if (distinct.length === 0) {
      return [];
    }
    const rows: PushSubscriptionRow[] = [];
    for (let start = 0; start < distinct.length; start += USER_IDS_PER_QUERY) {
      const slice = distinct.slice(start, start + USER_IDS_PER_QUERY);
      const placeholders = slice.map((_, index) => `?${String(index + 1)}`).join(', ');
      const { results } = await this.db
        .prepare(
          `SELECT ${COLUMNS} FROM push_subscriptions
           WHERE user_id IN (${placeholders})
           ORDER BY created_at DESC, endpoint`,
        )
        .bind(...slice)
        .all<Row>();
      rows.push(...results.map(toPushSubscription));
    }
    return rows;
  }

  /**
   * Inserts or refreshes the subscription (new keys and language, failures cleared, `created_at` kept), then keeps at
   * most `max` rows **of this user** by evicting their devices that have gone longest without a delivery. A row owned by
   * another user is left alone and answered as `owned-by-another-user`; a row with no user yet (0050) is adopted by the
   * environment's owner alone (`owner.adoptsUserless`) and is another user's to anyone else. One batch: the refresh of
   * a row the owner may touch, the insert where none exists, and the eviction among the user's other rows only once
   * this endpoint is theirs.
   */
  async upsert(subscription: NewPushSubscription, now: string, max: number): Promise<PushUpsertOutcome> {
    if (!Number.isInteger(max) || max < 1) {
      throw new Error(`max must be a positive integer: ${String(max)}`);
    }
    const { endpoint, p256dh, auth, userAgent, language } = subscription;
    const { userId, adoptsUserless } = subscription.owner;
    const [refreshed, inserted, evicted] = await this.db.batch([
      this.db
        .prepare(
          `UPDATE push_subscriptions
           SET p256dh = ?2, auth = ?3, user_agent = ?4, user_id = ?5, language = ?6, failures = 0
           WHERE endpoint = ?1 AND ${ownedRowSql('?5', '?7')}`,
        )
        .bind(endpoint, p256dh, auth, userAgent, userId, language, adoptsUserless ? 1 : 0),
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

  /**
   * Removes the row whoever's device it is: the sender's prune of a device that answered 404/410, where the endpoint
   * itself is the proof. A route removes through `removeOf`, never this. Returns whether a row was removed.
   */
  async removeAny(endpoint: string): Promise<boolean> {
    const result = await this.db
      .prepare('DELETE FROM push_subscriptions WHERE endpoint = ?1')
      .bind(endpoint)
      .run();
    return result.meta.changes > 0;
  }

  /**
   * Removes the endpoint only when it is one of the owner's own devices (#793): another user's row is left alone and
   * answered as absent, so a route cannot tell a foreign endpoint from one that was never stored.
   */
  async removeOf(owner: DeviceOwner, endpoint: string): Promise<boolean> {
    const result = await this.db
      .prepare(`DELETE FROM push_subscriptions WHERE endpoint = ?1 AND ${ownedRowSql('?2', '?3')}`)
      .bind(endpoint, owner.userId, owner.adoptsUserless ? 1 : 0)
      .run();
    return result.meta.changes > 0;
  }

  /**
   * Removes the row whoever's device it is, when the caller holds the whole subscription: its keys never leave the
   * browser and this table, so they prove the browser, not the user. Returns whether a row was removed.
   */
  async removeHeld(held: Pick<NewPushSubscription, 'endpoint' | 'p256dh' | 'auth'>): Promise<boolean> {
    const result = await this.db
      .prepare('DELETE FROM push_subscriptions WHERE endpoint = ?1 AND p256dh = ?2 AND auth = ?3')
      .bind(held.endpoint, held.p256dh, held.auth)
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

/** The lock's key for the environment's owner before the link (`DeviceOwner.userId === null`); a user's is their id. */
export const PUSH_TEST_ENVIRONMENT_OWNER_KEY = 'environment-owner';

/** The once-per-interval lock of "Send a test", per user (`push_test_sends`, migrations 0009 and 0051). */
export class PushTestSendsRepo {
  constructor(private readonly db: D1Database) {}

  /**
   * Takes the user's lock at `nowMs` unless their last claim is younger than `intervalMs`; one statement, so two taps
   * claim once. One owner's test never holds another owner's back.
   */
  async claim(owner: DeviceOwner, nowMs: number, intervalMs: number): Promise<PushTestClaim> {
    const key = owner.userId ?? PUSH_TEST_ENVIRONMENT_OWNER_KEY;
    const claimed = await this.db
      .prepare(
        `INSERT INTO push_test_sends (owner_key, sent_at) VALUES (?1, ?2)
         ON CONFLICT (owner_key) DO UPDATE SET sent_at = excluded.sent_at WHERE push_test_sends.sent_at <= ?3
         RETURNING sent_at`,
      )
      .bind(key, nowMs, nowMs - intervalMs)
      .first<{ sent_at: number }>();
    if (claimed !== null) {
      return { claimed: true };
    }
    const last = await this.db
      .prepare('SELECT sent_at FROM push_test_sends WHERE owner_key = ?1')
      .bind(key)
      .first<{ sent_at: number }>();
    const retryAfterMs = last === null ? intervalMs : Math.max(0, last.sent_at + intervalMs - nowMs);
    return { claimed: false, retryAfterMs };
  }
}
