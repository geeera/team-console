import { env } from 'cloudflare:test';
import { CHAT_PUSHES_PER_HOUR, OWNER_ACCOUNT_ID } from '@shared/contracts';
import { rateWindowOf } from '@worker/db';
import {
  PushSender,
  type PushDeliveryStore,
  type PushNotification,
  type PushSendResult,
  type StoredPushSubscription,
  type VapidConfig,
} from '@worker/push';
import { FakePushService } from '@worker/push/testing';
import { seedPushDevice } from '../testing/push-kit';
import { seedMembership, seedSessionUser } from '../testing/session-kit';
import { pushChatReply, type ChatPushDeps } from './chat-reply-push';

// #17 (ADR 0011 decision 5): the reply push goes to the owners of the project's account only, each device in its
// own language, capped per account per hour; it never throws.

interface Sent {
  readonly endpoints: readonly string[];
  readonly message: PushNotification;
}

/**
 * A real sender whose delivery records instead of sending: the per-language grouping under test is the shared one of
 * `@worker/push`. Never reaches the network, so its VAPID config is never read.
 */
class RecordingSender extends PushSender {
  constructor(private readonly sent: Sent[]) {
    super({
      vapid: {} as VapidConfig,
      fetch: () => Promise.reject(new Error('a recording sender never fetches')),
      environment: 'production',
    });
  }

  override sendToDevices(
    _store: PushDeliveryStore,
    devices: readonly StoredPushSubscription[],
    message: PushNotification,
  ): Promise<PushSendResult> {
    this.sent.push({ endpoints: devices.map((device) => device.endpoint), message });
    return Promise.resolve({ sent: devices.length, pruned: 0, failed: 0 });
  }
}

class FailingSender extends RecordingSender {
  override sendToDevices(): Promise<PushSendResult> {
    return Promise.reject(new TypeError('push service down'));
  }
}

function recordingSender(sent: Sent[]): PushSender {
  return new RecordingSender(sent);
}

const NOW = Date.parse('2026-11-30T10:00:00.000Z');

function depsOf(
  sent: Sent[],
  lines: Record<string, unknown>[],
  sender: PushSender | null = recordingSender(sent),
): ChatPushDeps {
  const log = (level: string) => (message: string, fields?: Record<string, unknown>) => {
    lines.push({ level, message, ...fields });
  };
  return {
    db: env.DB,
    logger: {
      info: log('info'),
      warn: log('warn'),
      error: log('error'),
      debug: log('debug'),
    } as unknown as ChatPushDeps['logger'],
    sender: () => sender,
    now: () => NOW,
  };
}

const reply = { accountId: OWNER_ACCOUNT_ID, slug: 'storify', projectName: 'Storify', reply: '**Done.**' };

describe('pushChatReply', () => {
  let ownerRu = '';
  let ownerEn = '';
  let memberDevice = '';
  let strangerDevice = '';
  const service = new FakePushService();

  beforeAll(async () => {
    const owner = await seedSessionUser('owner');
    await seedMembership(OWNER_ACCOUNT_ID, owner.userId, 'owner');
    const member = await seedSessionUser('member');
    await seedMembership(OWNER_ACCOUNT_ID, member.userId, 'member');
    const stranger = await seedSessionUser('owner');
    ownerRu = await seedPushDevice(service, owner.userId, 'ru');
    ownerEn = await seedPushDevice(service, owner.userId, 'en');
    memberDevice = await seedPushDevice(service, member.userId, 'ru');
    strangerDevice = await seedPushDevice(service, stranger.userId, 'ru');
  });

  beforeEach(async () => {
    await env.DB.prepare(`DELETE FROM rate_limits WHERE key = ?1`)
      .bind(`chat-push:${OWNER_ACCOUNT_ID}`)
      .run();
  });

  it("pushes to the account's owners only, each language its own message to the chat", async () => {
    const sent: Sent[] = [];
    await pushChatReply(depsOf(sent, []), reply);
    const endpoints = sent.flatMap((s) => s.endpoints);
    expect(endpoints).toContain(ownerRu);
    expect(endpoints).toContain(ownerEn);
    expect(endpoints).not.toContain(memberDevice);
    expect(endpoints).not.toContain(strangerDevice);
    const ru = sent.find((s) => s.endpoints.includes(ownerRu));
    expect(ru?.message.notification).toMatchObject({
      title: 'PM ответил · Storify',
      body: 'Done.',
      lang: 'ru',
    });
    expect(ru?.message.notification.data.onActionClick.default.url).toBe('/p/storify/chat');
    expect(sent.find((s) => s.endpoints.includes(ownerEn))?.message.notification.lang).toBe('en');
  });

  it(`drops the push past ${String(CHAT_PUSHES_PER_HOUR)} an hour per account, and logs no text`, async () => {
    await env.DB.prepare(`INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, ?3)`)
      .bind(`chat-push:${OWNER_ACCOUNT_ID}`, rateWindowOf(NOW, 3600), CHAT_PUSHES_PER_HOUR)
      .run();
    const sent: Sent[] = [];
    const lines: Record<string, unknown>[] = [];
    await pushChatReply(depsOf(sent, lines), reply);
    expect(sent).toEqual([]);
    expect(lines).toContainEqual(
      expect.objectContaining({ message: 'chat reply push dropped', reason: 'cap' }),
    );
    expect(JSON.stringify(lines)).not.toContain('Done');
  });

  it('sends nothing without a configured sender, and swallows a failing one', async () => {
    const sent: Sent[] = [];
    await pushChatReply(depsOf(sent, [], null), reply);
    expect(sent).toEqual([]);
    const failing = new FailingSender(sent);
    const lines: Record<string, unknown>[] = [];
    await expect(pushChatReply(depsOf(sent, lines, failing), reply)).resolves.toBeUndefined();
    expect(lines).toContainEqual(
      expect.objectContaining({ level: 'error', message: 'chat reply push failed', error: 'TypeError' }),
    );
  });
});
