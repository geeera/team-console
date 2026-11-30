import { CHAT_PUSHES_PER_HOUR, PUSH_LANGUAGES } from '@shared/contracts';
import type { Logger } from '@worker/core';
import { AccountsRepo, PushSubscriptionsRepo, RateLimitsRepo, rateWindowOf } from '@worker/db';
import { chatReplyNotification, pushStoreOver, type PushSender } from '@worker/push';

/** What a reply push needs: the shape `noticeDepsOf` builds for a request (#793), reused. */
export interface ChatPushDeps {
  readonly db: D1Database;
  readonly logger: Logger;
  readonly sender: () => PushSender | null;
  readonly now: () => number;
}

export interface ChatReplyPush {
  readonly accountId: string;
  readonly slug: string;
  readonly projectName: string;
  readonly reply: string;
}

const PUSH_WINDOW_SECONDS = 3600;
/** A reply's push runs after the response; a slow push service must not hold `waitUntil` for long. */
const CHAT_PUSH_CONCURRENCY = 6;
const CHAT_PUSH_DEADLINE_MS = 20_000;

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown';
}

/**
 * The nudge after a PM reply (ADR 0011 decision 5): to the owners of the project's account — the people `GET …/chat`
 * shows the thread to as writers — each device in its own language, at most `CHAT_PUSHES_PER_HOUR` per account. The
 * thread is the record, so a push past the cap is dropped and every failure is logged by name and swallowed: this runs
 * after the response and has nothing to fail.
 */
export async function pushChatReply(deps: ChatPushDeps, reply: ChatReplyPush): Promise<void> {
  try {
    const owners = await new AccountsRepo(deps.db).ownerIdsOf(reply.accountId);
    const devices = await new PushSubscriptionsRepo(deps.db).listForUsers(owners);
    if (devices.length === 0) {
      deps.logger.info('chat reply push skipped', { reason: 'no-devices', recipients: owners.length });
      return;
    }
    const sender = deps.sender();
    if (sender === null) {
      // `configuredPushSender` has logged which setting is unusable.
      return;
    }
    const at = deps.now();
    const hit = await new RateLimitsRepo(deps.db).hit(
      `chat-push:${reply.accountId}`,
      rateWindowOf(at, PUSH_WINDOW_SECONDS),
      CHAT_PUSHES_PER_HOUR,
    );
    if (!hit.allowed) {
      deps.logger.info('chat reply push dropped', { reason: 'cap', count: hit.count });
      return;
    }
    const store = new PushSubscriptionsRepo(deps.db);
    const deadlineAt = at + CHAT_PUSH_DEADLINE_MS;
    for (const language of PUSH_LANGUAGES) {
      const group = devices.filter((device) => device.language === language);
      if (group.length === 0) {
        continue;
      }
      await sender.sendToAll(
        pushStoreOver(store, () => Promise.resolve(group)),
        chatReplyNotification({
          language,
          slug: reply.slug,
          projectName: reply.projectName,
          reply: reply.reply,
        }),
        { concurrency: CHAT_PUSH_CONCURRENCY, deadlineMs: Math.max(0, deadlineAt - deps.now()) },
      );
    }
  } catch (error: unknown) {
    deps.logger.error('chat reply push failed', { error: errorName(error) });
  }
}
