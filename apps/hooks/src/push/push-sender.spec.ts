import { env } from 'cloudflare:test';
import { PUSH_LANGUAGES } from '@shared/contracts';
import { createLogger } from '@worker/core';
import { AccountsRepo, PushSubscriptionsRepo } from '@worker/db';
import { testNotification } from '@worker/push';
import { FakePushService } from '@worker/push/testing';
import type { HooksEnv } from '../env';
import {
  resetDatabase,
  seedAccount,
  seedMember,
  subscribeFakeDevice,
  testVapidBindings,
} from '../testing/webhook-kit';
import { webPushSenders, type NotificationSender } from './push-sender';

const copies = PUSH_LANGUAGES.map((language) => testNotification(language));

async function senderOver(service: FakePushService): Promise<NotificationSender> {
  const bindings = {
    ...env,
    ...(await testVapidBindings()),
    VAPID_SUBJECT: 'https://github.com/geeera/team-console',
  } as HooksEnv;
  const sender = webPushSenders(service.fetch)(
    bindings,
    createLogger({ service: 'hooks' }, () => undefined),
  );
  if (sender === null) {
    throw new Error('push is configured in this spec');
  }
  return sender;
}

beforeEach(async () => {
  await resetDatabase();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('webPushSenders — sendToAccount (#1209)', () => {
  it('reads the account’s devices once per event and sends each device the copy in its own language', async () => {
    const service = new FakePushService();
    const account = await seedAccount();
    const member = await seedMember(account, 'member');
    const ru = await subscribeFakeDevice(service, 'ru', member);
    const en = await subscribeFakeDevice(service, 'en', member);
    const listForUsers = vi.spyOn(PushSubscriptionsRepo.prototype, 'listForUsers');

    const result = await (await senderOver(service)).sendToAccount(account, copies);

    expect(result).toEqual({ sent: 2, pruned: 0, failed: 0 });
    expect(listForUsers).toHaveBeenCalledTimes(1);
    const langOf = (endpoint: string): string[] =>
      service
        .deliveriesTo(endpoint)
        .map((delivery) => (delivery.payload as { notification: { lang: string } }).notification.lang);
    expect(langOf(ru)).toEqual(['ru']);
    expect(langOf(en)).toEqual(['en']);
  });

  it('counts only the devices that failed when the store throws mid-send (#1286)', async () => {
    const service = new FakePushService();
    const account = await seedAccount();
    const member = await seedMember(account, 'member');
    const gone = await subscribeFakeDevice(service, 'ru', member);
    const ru = await subscribeFakeDevice(service, 'ru', member);
    const en = await subscribeFakeDevice(service, 'en', member);
    service.next(gone, 'gone');
    // The prune of the gone device fails, and so does the first success write: neither device fails the group.
    vi.spyOn(PushSubscriptionsRepo.prototype, 'removeAny').mockRejectedValue(new TypeError('D1_ERROR'));
    vi.spyOn(PushSubscriptionsRepo.prototype, 'markSuccess').mockRejectedValueOnce(new TypeError('D1_ERROR'));

    const result = await (await senderOver(service)).sendToAccount(account, copies);

    expect(result).toEqual({ sent: 2, pruned: 0, failed: 1 });
    expect(service.deliveriesTo(ru)).toHaveLength(1);
    expect(service.deliveriesTo(en)).toHaveLength(1);
  });

  it('runs no query at all for an empty account id', async () => {
    const service = new FakePushService();
    const membersOf = vi.spyOn(AccountsRepo.prototype, 'membersOf');
    const listForUsers = vi.spyOn(PushSubscriptionsRepo.prototype, 'listForUsers');

    const result = await (await senderOver(service)).sendToAccount('', copies);

    expect(result).toEqual({ sent: 0, pruned: 0, failed: 0 });
    expect(membersOf).not.toHaveBeenCalled();
    expect(listForUsers).not.toHaveBeenCalled();
  });

  it.each([
    ['an empty account id', ''],
    ['an account that does not exist', '01M6YSNJ0000000000HX000001'],
  ])('fails closed for %s: nothing is sent, not even to user-less devices', async (_, accountId) => {
    const service = new FakePushService();
    const userless = await subscribeFakeDevice(service, 'ru', null);
    const someoneElses = await subscribeFakeDevice(service, 'ru');

    const result = await (await senderOver(service)).sendToAccount(accountId, copies);

    expect(result).toEqual({ sent: 0, pruned: 0, failed: 0 });
    expect(service.deliveriesTo(userless)).toEqual([]);
    expect(service.deliveriesTo(someoneElses)).toEqual([]);
  });
});
