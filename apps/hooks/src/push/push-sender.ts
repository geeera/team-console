import type { Logger } from '@worker/core';
import { AccountsRepo, PushSubscriptionsRepo } from '@worker/db';
import {
  configuredPushSender,
  pushStoreOver,
  type FetchLike,
  type PushNotification,
  type PushSendResult,
} from '@worker/push';
import type { HooksEnv } from '../env';

/**
 * Sends one event's copies (one per language, #782) to the devices of the project's account (#1209): its members'
 * devices only, each sent the copy in the language it stored. Never another account's device, never a device that
 * belongs to no user.
 */
export interface NotificationSender {
  sendToAccount(accountId: string, notifications: readonly PushNotification[]): Promise<PushSendResult>;
}

/**
 * Builds the sender for one request's bindings, or `null` (logged by setting name, never by value) when push is not
 * configured here: the delivery still succeeds, GitHub must not retry it for a missing key.
 */
export type NotificationSenderFactory = (env: HooksEnv, logger: Logger) => NotificationSender | null;

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown';
}

/** The real web push sender of `@worker/push` over `push_subscriptions`; `baseFetch` is a test seam. */
export function webPushSenders(baseFetch: FetchLike): NotificationSenderFactory {
  return (env, logger) => {
    const sender = configuredPushSender(env, { fetch: baseFetch, logger });
    if (sender === null) {
      return null;
    }
    const store = new PushSubscriptionsRepo(env.DB);
    return {
      sendToAccount: async (accountId, notifications) => {
        const totals = { sent: 0, pruned: 0, failed: 0 };
        // Fail closed: an unknown account has no members and a user-less row matches no member, so nothing is sent.
        // The same recipients-then-`listForUsers` path as a notice or a chat reply.
        const memberIds =
          accountId === ''
            ? []
            : (await new AccountsRepo(env.DB).membersOf(accountId)).map((member) => member.userId);
        // One read per event, split per language in memory.
        const devices = await store.listForUsers(memberIds);
        if (devices.length === 0) {
          logger.info('webhook push skipped', { reason: 'no-devices', recipients: memberIds.length });
          return totals;
        }
        for (const notification of notifications) {
          const group = devices.filter((device) => device.language === notification.notification.lang);
          if (group.length === 0) {
            continue;
          }
          try {
            const result = await sender.sendToAll(
              pushStoreOver(store, () => Promise.resolve(group)),
              notification,
            );
            totals.sent += result.sent;
            totals.pruned += result.pruned;
            totals.failed += result.failed;
          } catch (error: unknown) {
            // The copy reached none of its devices. Only the error's name: an endpoint is a capability URL.
            totals.failed += group.length;
            logger.error('push fan-out failed', { error: errorName(error) });
          }
        }
        return totals;
      },
    };
  };
}
