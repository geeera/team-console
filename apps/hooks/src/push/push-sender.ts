import type { Logger } from '@worker/core';
import { AccountsRepo, PushSubscriptionsRepo } from '@worker/db';
import {
  configuredPushSender,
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
        if (accountId === '') {
          return { sent: 0, pruned: 0, failed: 0 };
        }
        // Fail closed: an unknown account has no members and a user-less row matches no member, so nothing is sent.
        const memberIds = (await new AccountsRepo(env.DB).membersOf(accountId)).map(
          (member) => member.userId,
        );
        // One read per event, split per language by the sender.
        const devices = await store.listForUsers(memberIds);
        if (devices.length === 0) {
          logger.info('webhook push skipped', { reason: 'no-devices', recipients: memberIds.length });
          return { sent: 0, pruned: 0, failed: 0 };
        }
        return sender.sendInDeviceLanguages(
          store,
          devices,
          (language) => notifications.find((copy) => copy.notification.lang === language) ?? null,
        );
      },
    };
  };
}
