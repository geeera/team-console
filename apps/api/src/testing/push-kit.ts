import { env } from 'cloudflare:test';
import type { PushLanguage } from '@shared/contracts';
import type { FakePushHost, FakePushService } from '@worker/push/testing';

/**
 * A device of `userId` registered with the fake push service and stored as the subscribe route would store it (#793):
 * for the specs of the routes that push to owners without going through `/api/v1/push`. Returns the endpoint.
 */
export async function seedPushDevice(
  service: FakePushService,
  userId: string | null,
  language: PushLanguage = 'ru',
  host: FakePushHost = 'fcm.googleapis.com',
): Promise<string> {
  const subscription = await service.subscribe(host);
  await env.DB.prepare(
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth, user_agent, user_id, language, created_at, last_success_at, failures)
     VALUES (?1, ?2, ?3, NULL, ?4, ?5, '2026-11-10T00:00:00.000Z', NULL, 0)`,
  )
    .bind(subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth, userId, language)
    .run();
  return subscription.endpoint;
}

/** The `account_notices` rows of an account, oldest first: what a trigger left behind. */
export async function accountNoticesOf(
  accountId: string,
): Promise<{ id: string; dedupe_key: string; payload: Record<string, unknown> }[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, dedupe_key, payload FROM account_notices WHERE account_id = ?1 ORDER BY created_at, id`,
  )
    .bind(accountId)
    .all<{ id: string; dedupe_key: string; payload: string }>();
  return results.map((row) => ({ ...row, payload: JSON.parse(row.payload) as Record<string, unknown> }));
}
