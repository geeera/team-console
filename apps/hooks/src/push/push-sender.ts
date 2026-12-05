import type { Logger } from '@worker/core';
import { PushSubscriptionsRepo } from '@worker/db';
import {
  configuredPushSender,
  pushStoreOver,
  type FetchLike,
  type PushNotification,
  type PushSendResult,
} from '@worker/push';
import type { HooksEnv } from '../env';

/** Sends one notification to every device that stored the notification's own language (#11's fan-out, #782). */
export interface NotificationSender {
  sendToAll(notification: PushNotification): Promise<PushSendResult>;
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
      sendToAll: (notification) => {
        const language = notification.notification.lang;
        const ofLanguage = pushStoreOver(store, async () =>
          (await store.list()).filter((device) => device.language === language),
        );
        return sender.sendToAll(ofLanguage, notification);
      },
    };
  };
}
