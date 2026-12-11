import type { PushLanguage, PushSubscriptionRequest } from '@shared/contracts';
import { FakePushService, testVapidConfig } from '../testing';
import { questionNotification, testNotification } from './message';
import {
  InvalidPushConcurrencyError,
  InvalidPushTopicError,
  PUSH_CONCURRENCY_MAX,
  PUSH_PRUNE_AFTER_FAILURES,
  PUSH_TTL_S,
  PushSender,
  isPushTopic,
  type FetchLike,
  type PushUserSubscriptionStore,
  type StoredLanguagePushSubscription,
  type StoredPushSubscription,
} from './send';
import type { VapidConfig } from './vapid';

class MemoryStore implements PushUserSubscriptionStore {
  readonly rows = new Map<
    string,
    StoredPushSubscription & { userId: string | null; failures: number; lastSuccessAt: string | null }
  >();
  /** Every `listForUsers` call, so a case can prove the fan-out asked for the right users (or nothing). */
  readonly listedFor: (readonly string[])[] = [];

  add(subscription: PushSubscriptionRequest, userId: string | null = null): void {
    this.rows.set(subscription.endpoint, {
      endpoint: subscription.endpoint,
      p256dh: subscription.keys.p256dh,
      auth: subscription.keys.auth,
      userId,
      failures: 0,
      lastSuccessAt: null,
    });
  }

  /** Every row: the spec's own view, not part of the store contract (#1286). */
  all(): StoredPushSubscription[] {
    return [...this.rows.values()];
  }

  async listForUsers(userIds: readonly string[]): Promise<StoredPushSubscription[]> {
    this.listedFor.push(userIds);
    return [...this.rows.values()].filter((row) => row.userId !== null && userIds.includes(row.userId));
  }

  async markSuccess(endpoint: string, at: string): Promise<void> {
    const row = this.rows.get(endpoint);
    if (row !== undefined) {
      row.failures = 0;
      row.lastSuccessAt = at;
    }
  }

  async markFailure(endpoint: string, pruneAt: number): Promise<number | null> {
    const row = this.rows.get(endpoint);
    if (row === undefined) {
      return null;
    }
    row.failures += 1;
    if (row.failures >= pruneAt) {
      this.rows.delete(endpoint);
      return null;
    }
    return row.failures;
  }

  async removeAny(endpoint: string): Promise<boolean> {
    return this.rows.delete(endpoint);
  }
}

describe('PushSender.sendToDevices', () => {
  let vapid: VapidConfig;
  let service: FakePushService;
  let store: MemoryStore;
  const lines: { message: string; fields: unknown }[] = [];
  const logger = {
    info: (message: string, fields?: unknown) => lines.push({ message, fields }),
    warn: (message: string, fields?: unknown) => lines.push({ message, fields }),
    error: (message: string, fields?: unknown) => lines.push({ message, fields }),
  };

  beforeAll(async () => {
    vapid = await testVapidConfig();
  });

  beforeEach(() => {
    service = new FakePushService();
    store = new MemoryStore();
    lines.length = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const sender = (): PushSender =>
    new PushSender({ vapid, fetch: service.fetch, logger, environment: 'production' });

  it('delivers an encrypted ngsw payload the browser can decrypt, with TTL 24 h and high urgency', async () => {
    const device = await service.subscribe('web.push.apple.com');
    store.add(device);
    const message = questionNotification({
      language: 'ru',
      slug: 'storify',
      projectName: 'Storify',
      number: 42,
      issueTitle: 'Payment provider',
      kind: 'answer',
      recommendedAction: false,
    });

    await expect(sender().sendToDevices(store, store.all(), message)).resolves.toEqual({
      sent: 1,
      pruned: 0,
      failed: 0,
    });

    const [delivery] = service.deliveriesTo(device.endpoint);
    expect(delivery?.decryptError).toBeNull();
    expect(delivery?.payload).toEqual(message);
    expect(delivery?.headers).toEqual({
      ttl: String(PUSH_TTL_S),
      urgency: 'high',
      contentEncoding: 'aes128gcm',
      contentType: 'application/octet-stream',
      topic: null,
    });
    expect(store.rows.get(device.endpoint)?.lastSuccessAt).not.toBeNull();
  });

  // #793: a notice's push names its notice id as the RFC 8030 Topic, so a re-delivery replaces rather than stacks.
  it('sends the Topic header when asked, and refuses one the push services would not take', async () => {
    const device = await service.subscribe();
    store.add(device, 'user-a');
    const topic = '01M6YSNJ00000000000000N001';

    await sender().sendToUsers(store, ['user-a'], testNotification('en'), { topic });
    expect(service.deliveriesTo(device.endpoint)[0]?.headers.topic).toBe(topic);

    await expect(
      sender().sendToDevices(store, store.all(), testNotification('en'), { topic: 'has space' }),
    ).rejects.toThrow(InvalidPushTopicError);
    await expect(
      sender().sendToDevices(store, store.all(), testNotification('en'), { topic: 'x'.repeat(33) }),
    ).rejects.toThrow(InvalidPushTopicError);
    expect(service.deliveriesTo(device.endpoint)).toHaveLength(1);
    expect(isPushTopic('notice-digest')).toBe(true);
    expect(isPushTopic('')).toBe(false);
    expect(isPushTopic('a+b')).toBe(false);
  });

  it('signs a VAPID JWT for the endpoint origin, valid at most 12 hours, with the https subject (row 4)', async () => {
    const device = await service.subscribe('fcm.googleapis.com');
    store.add(device);
    // Freeze only Date: the signer (@block65/webcrypto-web-push) reads Date.now() internally for
    // `exp`, and a real clock can tick a second between that read and `before` here, making
    // `exp - before` land on 43201 instead of 43200 (#1049). WebCrypto still runs on real timers.
    const frozenNowMs = Date.now();
    vi.useFakeTimers({ now: frozenNowMs, toFake: ['Date'] });

    await sender().sendToDevices(store, store.all(), testNotification('ru'));

    const jwt = service.deliveriesTo(device.endpoint)[0]?.vapid;
    expect(jwt?.signatureValid).toBe(true);
    expect(jwt?.publicKey).toBe(vapid.publicKey);
    expect(jwt?.header).toMatchObject({ alg: 'ES256', typ: 'JWT' });
    expect(jwt?.claims['aud']).toBe('https://fcm.googleapis.com');
    expect(jwt?.claims['sub']).toBe('https://github.com/geeera/team-console');
    const before = Math.floor(frozenNowMs / 1000);
    expect(jwt?.claims['exp']).toBe(before + 12 * 60 * 60);
  });

  it('prunes only the device that answers 410 when others answer 201 and 429', async () => {
    const ok = await service.subscribe();
    const gone = await service.subscribe('web.push.apple.com');
    const limited = await service.subscribe('updates.push.services.mozilla.com');
    [ok, gone, limited].forEach((device) => store.add(device));
    service.next(gone.endpoint, 'gone');
    service.next(limited.endpoint, 'rate-limited');

    await expect(sender().sendToDevices(store, store.all(), testNotification('en'))).resolves.toEqual({
      sent: 1,
      pruned: 1,
      failed: 1,
    });

    expect([...store.rows.keys()].sort()).toEqual([ok.endpoint, limited.endpoint].sort());
    expect(store.rows.get(limited.endpoint)?.failures).toBe(1);
  });

  it('prunes a device that answers 404', async () => {
    const device = await service.subscribe();
    store.add(device);
    service.next(device.endpoint, 'not-found');

    await expect(sender().sendToDevices(store, store.all(), testNotification('en'))).resolves.toEqual({
      sent: 0,
      pruned: 1,
      failed: 0,
    });
    expect(store.rows.size).toBe(0);
  });

  it('prunes after 5 failures in a row, and a success in between resets the count', async () => {
    const device = await service.subscribe();
    store.add(device);
    service.next(device.endpoint, 'unavailable', 'unavailable', 'unavailable', 'unavailable', 'ok');
    for (let n = 0; n < 4; n += 1) {
      await sender().sendToDevices(store, store.all(), testNotification('en'));
    }
    expect(store.rows.get(device.endpoint)?.failures).toBe(4);
    await sender().sendToDevices(store, store.all(), testNotification('en'));
    expect(store.rows.get(device.endpoint)?.failures).toBe(0);

    service.next(device.endpoint, ...Array<'unavailable'>(PUSH_PRUNE_AFTER_FAILURES).fill('unavailable'));
    const results = [];
    for (let n = 0; n < PUSH_PRUNE_AFTER_FAILURES; n += 1) {
      results.push(await sender().sendToDevices(store, store.all(), testNotification('en')));
    }
    expect(results.at(-1)).toEqual({ sent: 0, pruned: 1, failed: 0 });
    expect(store.rows.size).toBe(0);
  });

  it('keeps going when one device throws (network error) and counts it as a failure', async () => {
    const broken = await service.subscribe();
    const fine = await service.subscribe('web.push.apple.com');
    store.add(broken);
    store.add(fine);
    const flaky = new PushSender({
      environment: 'production',
      vapid,
      logger,
      fetch: async (input, init) => {
        if (input === broken.endpoint) {
          throw new TypeError(`connect failed to ${input}`);
        }
        return service.fetch(input, init);
      },
    });

    await expect(flaky.sendToDevices(store, store.all(), testNotification('en'))).resolves.toEqual({
      sent: 1,
      pruned: 0,
      failed: 1,
    });
    // Only the host reaches the log: the endpoint path is the device's capability URL.
    expect(JSON.stringify(lines)).not.toContain(new URL(broken.endpoint).pathname);
  });

  it('treats a redirect as a failure and never follows it', async () => {
    const device = await service.subscribe();
    store.add(device);
    const seen: RequestInit[] = [];
    const redirecting = new PushSender({
      environment: 'production',
      vapid,
      fetch: async (_, init) => {
        seen.push(init);
        return new Response(null, { status: 307, headers: { Location: 'https://evil.example/' } });
      },
    });

    await expect(redirecting.sendToDevices(store, store.all(), testNotification('en'))).resolves.toEqual({
      sent: 0,
      pruned: 0,
      failed: 1,
    });
    expect(seen[0]?.redirect).toBe('manual');
  });

  it('drops a stored row whose endpoint is not allowed without sending to it', async () => {
    store.rows.set('https://127.0.0.1/x', {
      endpoint: 'https://127.0.0.1/x',
      p256dh: 'x',
      auth: 'y',
      userId: null,
      failures: 0,
      lastSuccessAt: null,
    });
    const fetched: string[] = [];
    const guarded = new PushSender({
      environment: 'production',
      vapid,
      fetch: async (input) => {
        fetched.push(input);
        return new Response(null, { status: 201 });
      },
    });

    await expect(guarded.sendToDevices(store, store.all(), testNotification('en'))).resolves.toEqual({
      sent: 0,
      pruned: 1,
      failed: 0,
    });
    expect(fetched).toEqual([]);
  });

  it('marks every title and icon with a non-production environment before it encrypts (#237)', async () => {
    const device = await service.subscribe('web.push.apple.com');
    store.add(device);
    const dev = new PushSender({ vapid, fetch: service.fetch, logger, environment: 'dev' });

    await dev.sendToDevices(store, store.all(), testNotification('ru'));

    const [delivery] = service.deliveriesTo(device.endpoint);
    expect(delivery?.payload).toMatchObject({
      notification: { title: '[Dev] Тестовое уведомление', icon: '/icons/dev/icon-192.png' },
    });
  });

  it('logs the fan-out totals and duration without the private key', async () => {
    store.add(await service.subscribe());
    await sender().sendToDevices(store, store.all(), testNotification('ru'));
    expect(lines.find((line) => line.message === 'push fan-out')?.fields).toMatchObject({
      devices: 1,
      sent: 1,
      durationMs: expect.any(Number),
    });
    expect(JSON.stringify(lines)).not.toContain(vapid.privateKey);
  });
});

describe('PushSender.sendToUsers (#793)', () => {
  const ALICE = '01M6YSNJ0000000000000PA11C';
  const BOB = '01M6YSNJ0000000000000P0B0B';
  let vapid: VapidConfig;
  let service: FakePushService;
  let store: MemoryStore;

  beforeAll(async () => {
    vapid = await testVapidConfig();
  });

  beforeEach(() => {
    service = new FakePushService();
    store = new MemoryStore();
  });

  const sender = (): PushSender => new PushSender({ vapid, fetch: service.fetch, environment: 'production' });

  it("reaches user A's devices and never touches user B's or a user-less one", async () => {
    const alicePhone = await service.subscribe('web.push.apple.com');
    const aliceMac = await service.subscribe('fcm.googleapis.com');
    const bobPhone = await service.subscribe('web.push.apple.com');
    const ownerless = await service.subscribe();
    store.add(alicePhone, ALICE);
    store.add(aliceMac, ALICE);
    store.add(bobPhone, BOB);
    store.add(ownerless, null);

    await expect(sender().sendToUsers(store, [ALICE], testNotification('ru'))).resolves.toEqual({
      sent: 2,
      pruned: 0,
      failed: 0,
    });

    expect(service.deliveriesTo(alicePhone.endpoint)).toHaveLength(1);
    expect(service.deliveriesTo(aliceMac.endpoint)).toHaveLength(1);
    expect(service.deliveriesTo(bobPhone.endpoint)).toEqual([]);
    expect(service.deliveriesTo(ownerless.endpoint)).toEqual([]);
    expect(store.rows.get(bobPhone.endpoint)).toMatchObject({ failures: 0, lastSuccessAt: null });
    expect(store.rows.get(alicePhone.endpoint)?.lastSuccessAt).not.toBeNull();
    expect(store.listedFor).toEqual([[ALICE]]);
  });

  it('sends to several users at once', async () => {
    const alice = await service.subscribe();
    const bob = await service.subscribe('web.push.apple.com');
    store.add(alice, ALICE);
    store.add(bob, BOB);

    await expect(sender().sendToUsers(store, [ALICE, BOB], testNotification('en'))).resolves.toEqual({
      sent: 2,
      pruned: 0,
      failed: 0,
    });
  });

  it('prunes and counts failures exactly as sendToDevices does, within the users’ devices only', async () => {
    const gone = await service.subscribe('web.push.apple.com');
    const limited = await service.subscribe('updates.push.services.mozilla.com');
    const bobGone = await service.subscribe('web.push.apple.com');
    store.add(gone, ALICE);
    store.add(limited, ALICE);
    store.add(bobGone, BOB);
    service.next(gone.endpoint, 'gone');
    service.next(limited.endpoint, 'rate-limited');
    service.next(bobGone.endpoint, 'gone');

    await expect(sender().sendToUsers(store, [ALICE], testNotification('en'))).resolves.toEqual({
      sent: 0,
      pruned: 1,
      failed: 1,
    });

    // Alice's gone device is dropped and her limited one counted; Bob's "gone" device was never asked, so it stays.
    expect([...store.rows.keys()].sort()).toEqual([limited.endpoint, bobGone.endpoint].sort());
    expect(store.rows.get(limited.endpoint)?.failures).toBe(1);
    expect(store.rows.get(bobGone.endpoint)?.failures).toBe(0);
  });

  // #793 slice 4 follow-up: a background fan-out over up to 50 devices is bounded in time and in flight.
  describe('concurrency and the deadline', () => {
    /** A push service whose deliveries wait until the case releases them; counts how many are in flight at once. */
    class HeldService {
      readonly releases: (() => void)[] = [];
      inFlight = 0;
      maxInFlight = 0;

      constructor(private readonly real: FakePushService) {}

      readonly fetch = async (input: string, init: RequestInit): Promise<Response> => {
        this.inFlight += 1;
        this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
        await new Promise<void>((resolve) => this.releases.push(resolve));
        this.inFlight -= 1;
        return this.real.fetch(input, init);
      };

      /** Lets the deliveries waiting now through, in the order they arrived. */
      release(count = this.releases.length): void {
        for (const resolve of this.releases.splice(0, count)) {
          resolve();
        }
      }
    }

    async function devicesOf(count: number): Promise<string[]> {
      const endpoints: string[] = [];
      for (let index = 0; index < count; index += 1) {
        const device = await service.subscribe();
        store.add(device, ALICE);
        endpoints.push(device.endpoint);
      }
      return endpoints;
    }

    /** Lets the pool's workers reach their `fetch` calls (each is several awaits deep). */
    const settle = async (): Promise<void> => {
      for (let index = 0; index < 20; index += 1) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    };

    it('never has more deliveries in flight than the concurrency, and delivers to every device', async () => {
      const held = new HeldService(service);
      const endpoints = await devicesOf(10);
      const pooled = new PushSender({ vapid, fetch: held.fetch, environment: 'production' });

      const result = pooled.sendToUsers(store, [ALICE], testNotification('en'), { concurrency: 3 });
      await settle();
      expect(held.inFlight).toBe(3);
      while (held.releases.length > 0 || held.inFlight > 0) {
        held.release(1);
        await settle();
      }

      await expect(result).resolves.toEqual({ sent: 10, pruned: 0, failed: 0 });
      expect(held.maxInFlight).toBe(3);
      expect(new Set(service.deliveries.map((delivery) => delivery.endpoint))).toEqual(new Set(endpoints));
    });

    it('one device that hangs does not hold the others back', async () => {
      const [slow] = await devicesOf(1);
      const others = await devicesOf(5);
      let releaseSlow: (() => void) | null = null;
      const stalling = new PushSender({
        vapid,
        environment: 'production',
        fetch: async (input, init) => {
          if (input === slow) {
            await new Promise<void>((resolve) => (releaseSlow = resolve));
          }
          return service.fetch(input, init);
        },
      });

      const result = stalling.sendToUsers(store, [ALICE], testNotification('en'), { concurrency: 2 });
      await settle();
      // Every other device was served while the slow one is still waiting.
      expect(new Set(service.deliveries.map((delivery) => delivery.endpoint))).toEqual(new Set(others));
      expect(releaseSlow).not.toBeNull();
      (releaseSlow as unknown as () => void)();

      await expect(result).resolves.toEqual({ sent: 6, pruned: 0, failed: 0 });
    });

    it('attempts no device after the deadline and counts those as skipped, never as failed', async () => {
      await devicesOf(4);
      let clock = 1_000_000;
      const lines: { message: string; fields: unknown }[] = [];
      const logger = {
        info: (message: string, fields?: unknown) => lines.push({ message, fields }),
        warn: (message: string, fields?: unknown) => lines.push({ message, fields }),
        error: (message: string, fields?: unknown) => lines.push({ message, fields }),
      };
      const timed = new PushSender({
        vapid,
        logger,
        environment: 'production',
        now: () => clock,
        fetch: async (input, init) => {
          // The first delivery takes the whole deadline with it.
          clock += 5_000;
          return service.fetch(input, init);
        },
      });

      await expect(
        timed.sendToDevices(store, store.all(), testNotification('en'), { deadlineMs: 5_000 }),
      ).resolves.toEqual({
        sent: 1,
        pruned: 0,
        failed: 0,
      });
      expect(service.deliveries).toHaveLength(1);
      expect(lines.find((line) => line.message === 'push fan-out')?.fields).toMatchObject({
        devices: 4,
        sent: 1,
        skipped: 3,
        concurrency: 1,
      });
      // Nothing was marked against the devices that were never asked.
      expect([...store.rows.values()].filter((row) => row.failures > 0)).toEqual([]);
      await expect(
        timed.sendToDevices(store, store.all(), testNotification('en'), { deadlineMs: -1 }),
      ).rejects.toThrow(RangeError);
    });

    /** A push service that never answers: the delivery ends only when the sender's signal aborts it. */
    const hanging: FetchLike = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init.signal;
        if (signal === null || signal === undefined) {
          reject(new Error('spec: no signal'));
          return;
        }
        signal.addEventListener('abort', () => reject(signal.reason as unknown), { once: true });
      });

    it('counts a delivery the deadline cut short as skipped: no failure, nothing pruned', async () => {
      const endpoints = await devicesOf(3);
      const lines: { message: string; fields: unknown }[] = [];
      const logger = {
        info: (message: string, fields?: unknown) => lines.push({ message, fields }),
        warn: (message: string, fields?: unknown) => lines.push({ message, fields }),
        error: (message: string, fields?: unknown) => lines.push({ message, fields }),
      };
      const cut = new PushSender({
        vapid,
        logger,
        environment: 'production',
        timeoutMs: 10_000,
        fetch: hanging,
      });

      // 40 ms of budget against a 10 s per-device timeout: the first delivery is cut, the rest never start.
      await expect(
        cut.sendToDevices(store, store.all(), testNotification('en'), { deadlineMs: 40 }),
      ).resolves.toEqual({
        sent: 0,
        pruned: 0,
        failed: 0,
      });
      expect(lines.find((line) => line.message === 'push fan-out')?.fields).toMatchObject({
        devices: 3,
        failed: 0,
        skipped: 3,
      });
      expect(lines.filter((line) => line.message === 'push delivery skipped')).toHaveLength(1);
      expect(lines.filter((line) => line.message === 'push delivery failed')).toEqual([]);
      for (const endpoint of endpoints) {
        expect(store.rows.get(endpoint)?.failures).toBe(0);
      }
    });

    it('still counts a device’s own timeout as a failure when no deadline cut it', async () => {
      const [endpoint] = await devicesOf(1);
      const lines: { message: string; fields: unknown }[] = [];
      const logger = {
        info: (message: string, fields?: unknown) => lines.push({ message, fields }),
        warn: (message: string, fields?: unknown) => lines.push({ message, fields }),
        error: (message: string, fields?: unknown) => lines.push({ message, fields }),
      };
      const slow = new PushSender({
        vapid,
        logger,
        environment: 'production',
        timeoutMs: 40,
        fetch: hanging,
      });

      // A deadline far beyond the device timeout does not cut it; the timeout is the device's.
      await expect(
        slow.sendToDevices(store, store.all(), testNotification('en'), { deadlineMs: 60_000 }),
      ).resolves.toEqual({
        sent: 0,
        pruned: 0,
        failed: 1,
      });
      await expect(slow.sendToDevices(store, store.all(), testNotification('en'))).resolves.toEqual({
        sent: 0,
        pruned: 0,
        failed: 1,
      });
      expect(store.rows.get(endpoint ?? '')?.failures).toBe(2);
      expect(lines.filter((line) => line.message === 'push delivery failed')).toHaveLength(2);
      expect(lines.filter((line) => line.message === 'push delivery skipped')).toEqual([]);
    });

    it('refuses a concurrency outside 1..PUSH_CONCURRENCY_MAX before listing anything', async () => {
      store.add(await service.subscribe(), ALICE);
      for (const concurrency of [0, 1.5, PUSH_CONCURRENCY_MAX + 1, -1]) {
        await expect(
          sender().sendToUsers(store, [ALICE], testNotification('en'), { concurrency }),
        ).rejects.toThrow(InvalidPushConcurrencyError);
      }
      expect(store.listedFor).toEqual([]);
      expect(service.deliveries).toEqual([]);
    });
  });

  it('lists and sends nothing for an empty user list', async () => {
    store.add(await service.subscribe(), ALICE);

    await expect(sender().sendToUsers(store, [], testNotification('en'))).resolves.toEqual({
      sent: 0,
      pruned: 0,
      failed: 0,
    });
    expect(store.listedFor).toEqual([]);
    expect(service.deliveries).toEqual([]);
  });
});

function speaking(device: PushSubscriptionRequest, language: PushLanguage): StoredLanguagePushSubscription {
  return { endpoint: device.endpoint, p256dh: device.keys.p256dh, auth: device.keys.auth, language };
}

describe('PushSender store errors and languages (#1286)', () => {
  let vapid: VapidConfig;
  let service: FakePushService;
  const lines: { message: string; fields: unknown }[] = [];
  const logger = {
    info: (message: string, fields?: unknown) => lines.push({ message, fields }),
    warn: (message: string, fields?: unknown) => lines.push({ message, fields }),
    error: (message: string, fields?: unknown) => lines.push({ message, fields }),
  };

  beforeAll(async () => {
    vapid = await testVapidConfig();
  });

  beforeEach(() => {
    service = new FakePushService();
    lines.length = 0;
  });

  const sender = (): PushSender =>
    new PushSender({ vapid, fetch: service.fetch, logger, environment: 'production' });

  it('counts each device by what reached it when the store throws mid-send, and goes on', async () => {
    const store = new MemoryStore();
    const first = await service.subscribe();
    const broken = await service.subscribe();
    const gone = await service.subscribe();
    const last = await service.subscribe();
    [first, broken, gone, last].forEach((device) => store.add(device));
    service.next(gone.endpoint, 'gone');
    const markSuccess = store.markSuccess.bind(store);
    vi.spyOn(store, 'markSuccess').mockImplementation(async (endpoint, at) => {
      if (endpoint === broken.endpoint) {
        throw new TypeError('D1_ERROR');
      }
      await markSuccess(endpoint, at);
    });
    vi.spyOn(store, 'removeAny').mockRejectedValue(new TypeError('D1_ERROR'));

    await expect(sender().sendToDevices(store, store.all(), testNotification('en'))).resolves.toEqual({
      // `broken` received the push although its success was not recorded; `gone` was not pruned, so it failed.
      sent: 3,
      pruned: 0,
      failed: 1,
    });
    expect(service.deliveriesTo(last.endpoint)).toHaveLength(1);
    expect(store.rows.get(last.endpoint)?.lastSuccessAt).not.toBeNull();
    expect(lines.filter((line) => line.message === 'push store write failed')).toEqual([
      { message: 'push store write failed', fields: { outcome: 'sent', error: 'TypeError' } },
      { message: 'push store write failed', fields: { outcome: 'gone', error: 'TypeError' } },
    ]);
    expect(JSON.stringify(lines)).not.toContain(broken.endpoint);
  });

  it('sends each device the copy in its own language and skips a language with no copy', async () => {
    const store = new MemoryStore();
    const ru = await service.subscribe();
    const en = await service.subscribe();
    const de = await service.subscribe();
    [ru, en, de].forEach((device) => store.add(device));
    const devices = [speaking(ru, 'ru'), speaking(en, 'en'), speaking(de, 'de')];

    await expect(
      sender().sendInDeviceLanguages(store, devices, (language) =>
        language === 'de' ? null : testNotification(language),
      ),
    ).resolves.toEqual({ sent: 2, pruned: 0, failed: 0 });
    const langOf = (endpoint: string): unknown[] =>
      service
        .deliveriesTo(endpoint)
        .map((delivery) => (delivery.payload as { notification: { lang: string } }).notification.lang);
    expect(langOf(ru.endpoint)).toEqual(['ru']);
    expect(langOf(en.endpoint)).toEqual(['en']);
    expect(langOf(de.endpoint)).toEqual([]);
  });

  it('asks for no copy of a language none of the devices speaks', async () => {
    const store = new MemoryStore();
    const device = await service.subscribe();
    store.add(device);
    const messageOf = vi.fn((language: PushLanguage) => testNotification(language));

    await sender().sendInDeviceLanguages(store, [speaking(device, 'en')], messageOf);
    expect(messageOf.mock.calls).toEqual([['en']]);
  });

  it('shares one deadline across the language groups', async () => {
    let clock = 0;
    const store = new MemoryStore();
    const ru = await service.subscribe();
    const en = await service.subscribe();
    [ru, en].forEach((device) => store.add(device));
    // Each delivery takes the whole budget, so the second language group starts past the deadline.
    const slow: FetchLike = async (input, init) => {
      clock += 1_000;
      return service.fetch(input, init);
    };
    const timed = new PushSender({ vapid, fetch: slow, logger, environment: 'production', now: () => clock });

    await expect(
      timed.sendInDeviceLanguages(
        store,
        [speaking(ru, 'ru'), speaking(en, 'en')],
        (language) => testNotification(language),
        { deadlineMs: 1_000 },
      ),
    ).resolves.toEqual({ sent: 1, pruned: 0, failed: 0 });
    expect(service.deliveries).toHaveLength(1);
  });
});
