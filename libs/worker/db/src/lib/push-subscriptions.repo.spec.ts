import { env } from 'cloudflare:test';
import {
  PushSubscriptionsRepo,
  PushTestSendsRepo,
  type DeviceOwner,
  type NewPushSubscription,
  type PushSubscriptionRow,
} from './push-subscriptions.repo';

const repo = (): PushSubscriptionsRepo => new PushSubscriptionsRepo(env.DB);

const ALICE = '01M6YSNJ0000000000000PA11C';
const BOB = '01M6YSNJ0000000000000P0B0B';
const T0 = '2026-10-01T10:00:00.000Z';

interface DeviceOverrides extends Partial<Omit<NewPushSubscription, 'owner'>> {
  readonly userId?: string | null;
  /** The environment's owner (the one identity that may take over a user-less row); a plain account owner otherwise. */
  readonly adoptsUserless?: boolean;
}

function device(n: number, overrides: DeviceOverrides = {}): NewPushSubscription {
  const { userId = ALICE, adoptsUserless = false, ...rest } = overrides;
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/device-${n}`,
    p256dh: `p256dh-${n}`,
    auth: `auth-${n}`,
    userAgent: `agent ${n}`,
    owner: { userId, adoptsUserless },
    language: 'ru',
    ...rest,
  };
}

const ENVIRONMENT_OWNER: DeviceOwner = { userId: ALICE, adoptsUserless: true };
const ACCOUNT_OWNER: DeviceOwner = { userId: BOB, adoptsUserless: false };

/**
 * Every row as the repo maps it. The repo has no environment-wide list (#1286), so the spec asks for the user-less rows
 * and for the devices of every user that owns one.
 */
async function allRows(): Promise<PushSubscriptionRow[]> {
  const { results } = await env.DB.prepare(
    'SELECT DISTINCT user_id FROM push_subscriptions WHERE user_id IS NOT NULL',
  ).all<{ user_id: string }>();
  const rows = [
    ...(await repo().listOf({ userId: null, adoptsUserless: true })),
    ...(await repo().listForUsers(results.map((row) => row.user_id))),
  ];
  return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.endpoint.localeCompare(b.endpoint));
}

function at(minute: number): string {
  return new Date(Date.UTC(2026, 9, 1, 12, minute)).toISOString();
}

async function endpointsOf(userId: string | null): Promise<string[]> {
  return (await allRows())
    .filter((row) => row.userId === userId)
    .map((row) => row.endpoint)
    .sort();
}

describe('PushSubscriptionsRepo', () => {
  beforeAll(async () => {
    await env.DB.batch(
      [
        [ALICE, '7001', 'alice'],
        [BOB, '7002', 'bob'],
      ].map(([id, providerUserId, login]) =>
        env.DB.prepare(
          `INSERT INTO users (id, provider, provider_user_id, login, created_at, last_seen_at)
           VALUES (?1, 'github', ?2, ?3, ?4, ?4)`,
        ).bind(id, providerUserId, login, T0),
      ),
    );
  });

  beforeEach(async () => {
    await env.DB.prepare('DELETE FROM push_subscriptions').run();
  });

  it('stores, lists and removes a subscription (round trip)', async () => {
    await expect(repo().upsert(device(1), at(0), 10)).resolves.toEqual({ kind: 'stored', evicted: 0 });
    await expect(allRows()).resolves.toEqual([
      {
        endpoint: device(1).endpoint,
        p256dh: 'p256dh-1',
        auth: 'auth-1',
        userAgent: 'agent 1',
        userId: ALICE,
        language: 'ru',
        createdAt: at(0),
        lastSuccessAt: null,
        failures: 0,
      },
    ]);
    await expect(repo().removeAny(device(1).endpoint)).resolves.toBe(true);
    await expect(repo().removeAny(device(1).endpoint)).resolves.toBe(false);
    await expect(allRows()).resolves.toEqual([]);
  });

  it('refreshes the keys and language of a known endpoint, keeps created_at and clears failures', async () => {
    await repo().upsert(device(1), at(0), 10);
    await repo().markFailure(device(1).endpoint, 5);
    await expect(
      repo().upsert(device(1, { p256dh: 'new-key', auth: 'new-auth', language: 'en' }), at(5), 10),
    ).resolves.toEqual({ kind: 'stored', evicted: 0 });

    const [row] = await allRows();
    expect(row).toMatchObject({
      p256dh: 'new-key',
      auth: 'new-auth',
      language: 'en',
      createdAt: at(0),
      failures: 0,
    });
  });

  it('keeps at most max devices per user, evicting the one longest without a delivery', async () => {
    for (let n = 1; n <= 3; n += 1) {
      await repo().upsert(device(n), at(n), 3);
    }
    // Device 1 is the oldest but delivered recently; device 2 has gone longest without one.
    await repo().markSuccess(device(1).endpoint, at(30));

    await expect(repo().upsert(device(4), at(40), 3)).resolves.toEqual({ kind: 'stored', evicted: 1 });
    const endpoints = await endpointsOf(ALICE);
    expect(endpoints).toHaveLength(3);
    expect(endpoints).not.toContain(device(2).endpoint);
    expect(endpoints).toContain(device(4).endpoint);
  });

  it("evicts only among the user's own devices, never another user's (#793)", async () => {
    for (let n = 1; n <= 3; n += 1) {
      await repo().upsert(device(n, { userId: BOB }), at(n), 3);
    }
    for (let n = 11; n <= 13; n += 1) {
      await repo().upsert(device(n), at(n), 3);
    }
    await expect(repo().upsert(device(14), at(20), 3)).resolves.toEqual({ kind: 'stored', evicted: 1 });
    expect(await endpointsOf(BOB)).toEqual([1, 2, 3].map((n) => device(n).endpoint).sort());
    expect(await endpointsOf(ALICE)).toHaveLength(3);
  });

  it('never evicts the device being refreshed', async () => {
    for (let n = 1; n <= 3; n += 1) {
      await repo().upsert(device(n), at(n), 3);
    }
    await expect(repo().upsert(device(1), at(50), 3)).resolves.toEqual({ kind: 'stored', evicted: 0 });
    expect(await allRows()).toHaveLength(3);
  });

  it("refuses to re-assign another user's endpoint and writes nothing (security pass on #793)", async () => {
    await repo().upsert(device(1), at(0), 10);
    const before = await allRows();

    await expect(
      repo().upsert(device(1, { userId: BOB, p256dh: 'bobs-key', auth: 'bobs-auth' }), at(5), 10),
    ).resolves.toEqual({ kind: 'owned-by-another-user' });
    await expect(repo().upsert(device(1, { userId: null }), at(5), 10)).resolves.toEqual({
      kind: 'owned-by-another-user',
    });
    await expect(allRows()).resolves.toEqual(before);
  });

  it("lets the environment's owner alone adopt a device registered before they had a user row, never the reverse", async () => {
    await repo().upsert(device(1, { userId: null }), at(0), 10);
    await expect(repo().upsert(device(1, { userId: null }), at(1), 10)).resolves.toEqual({
      kind: 'stored',
      evicted: 0,
    });

    // Another account's owner who learnt the endpoint (#1086 security follow-up 1): refused, the row stays user-less.
    await expect(repo().upsert(device(1, { userId: BOB }), at(2), 10)).resolves.toEqual({
      kind: 'owned-by-another-user',
    });
    expect((await allRows())[0]).toMatchObject({ userId: null, p256dh: 'p256dh-1' });

    await expect(repo().upsert(device(1, { adoptsUserless: true }), at(2), 10)).resolves.toEqual({
      kind: 'stored',
      evicted: 0,
    });
    expect((await allRows())[0]).toMatchObject({ userId: ALICE, createdAt: at(0) });
    await expect(repo().upsert(device(1, { userId: null }), at(3), 10)).resolves.toEqual({
      kind: 'owned-by-another-user',
    });
    // Adoption is for user-less rows only: the environment's owner never takes over another user's device either.
    await expect(repo().upsert(device(1, { userId: BOB, adoptsUserless: true }), at(4), 10)).resolves.toEqual(
      {
        kind: 'owned-by-another-user',
      },
    );
    expect((await allRows())[0]).toMatchObject({ userId: ALICE });
  });

  it('keeps the user-less devices as a group of their own under the cap', async () => {
    for (let n = 1; n <= 3; n += 1) {
      await repo().upsert(device(n, { userId: null }), at(n), 3);
    }
    await repo().upsert(device(11), at(11), 3);
    await expect(repo().upsert(device(4, { userId: null }), at(20), 3)).resolves.toEqual({
      kind: 'stored',
      evicted: 1,
    });
    expect(await endpointsOf(null)).toHaveLength(3);
    expect(await endpointsOf(ALICE)).toEqual([device(11).endpoint]);
  });

  it('refuses a row re-pointed at another user by the schema as well', async () => {
    await repo().upsert(device(1), at(0), 10);
    await expect(
      env.DB.prepare('UPDATE push_subscriptions SET user_id = ?2 WHERE endpoint = ?1')
        .bind(device(1).endpoint, BOB)
        .run(),
    ).rejects.toThrow(/keeps its user/);
    await expect(
      env.DB.prepare(
        `INSERT OR REPLACE INTO push_subscriptions (endpoint, p256dh, auth, created_at, user_id)
         VALUES (?1, 'k', 'a', ?2, ?3)`,
      )
        .bind(device(1).endpoint, at(0), BOB)
        .run(),
    ).rejects.toThrow(/keeps its user/);
  });

  it("deletes a user's devices with the user", async () => {
    const CAROL = '01M6YSNJ0000000000000PCAR0';
    await env.DB.prepare(
      `INSERT INTO users (id, provider, provider_user_id, login, created_at, last_seen_at)
       VALUES (?1, 'github', '7003', 'carol', ?2, ?2)`,
    )
      .bind(CAROL, T0)
      .run();
    await repo().upsert(device(1, { userId: CAROL }), at(0), 10);
    await repo().upsert(device(2), at(0), 10);

    await env.DB.prepare('DELETE FROM users WHERE id = ?1').bind(CAROL).run();
    expect((await allRows()).map((row) => row.endpoint)).toEqual([device(2).endpoint]);
  });

  it('counts failures in a row, resets them on success, and prunes at the limit', async () => {
    await repo().upsert(device(1), at(0), 10);
    const endpoint = device(1).endpoint;

    await expect(repo().markFailure(endpoint, 5)).resolves.toBe(1);
    await expect(repo().markFailure(endpoint, 5)).resolves.toBe(2);
    await repo().markSuccess(endpoint, at(10));
    expect((await allRows())[0]).toMatchObject({ failures: 0, lastSuccessAt: at(10) });

    for (let n = 1; n <= 4; n += 1) {
      await expect(repo().markFailure(endpoint, 5)).resolves.toBe(n);
    }
    await expect(repo().markFailure(endpoint, 5)).resolves.toBeNull();
    await expect(allRows()).resolves.toEqual([]);
  });

  it('reports a failure on a row that is already gone as gone', async () => {
    await expect(repo().markFailure('https://fcm.googleapis.com/fcm/send/none', 5)).resolves.toBeNull();
  });

  it('refuses a max below 1', async () => {
    await expect(repo().upsert(device(1), at(0), 0)).rejects.toThrow(/positive integer/);
  });
});

describe('PushSubscriptionsRepo per user (#793)', () => {
  beforeEach(async () => {
    await env.DB.prepare('DELETE FROM push_subscriptions').run();
  });

  describe('listForUsers', () => {
    it("answers the named users' devices and never a user-less row", async () => {
      await repo().upsert(device(1), at(1), 10);
      await repo().upsert(device(2, { userId: BOB }), at(2), 10);
      await repo().upsert(device(3, { userId: null }), at(3), 10);

      const alice = await repo().listForUsers([ALICE]);
      expect(alice.map((row) => row.endpoint)).toEqual([device(1).endpoint]);
      expect(alice[0]).toMatchObject({ userId: ALICE, language: 'ru' });

      const both = await repo().listForUsers([BOB, ALICE, ALICE]);
      expect(both.map((row) => row.endpoint)).toEqual([device(2).endpoint, device(1).endpoint]);
      expect(both.some((row) => row.userId === null)).toBe(false);
    });

    it('asks D1 nothing for an empty list', async () => {
      await repo().upsert(device(1), at(1), 10);
      const prepare = vi.spyOn(env.DB, 'prepare');
      try {
        await expect(repo().listForUsers([])).resolves.toEqual([]);
        expect(prepare).not.toHaveBeenCalled();
      } finally {
        prepare.mockRestore();
      }
    });

    it('walks a long list of users in slices and still answers every device once', async () => {
      await repo().upsert(device(1), at(1), 10);
      await repo().upsert(device(2, { userId: BOB }), at(2), 10);
      const strangers = Array.from(
        { length: 120 },
        (_, n) => `01M6YSNJ00000000000000${String(n).padStart(4, '0')}`,
      );

      const rows = await repo().listForUsers([...strangers.slice(0, 70), ALICE, ...strangers.slice(70), BOB]);
      expect(rows.map((row) => row.endpoint).sort()).toEqual([device(1).endpoint, device(2).endpoint].sort());
    });
  });

  describe('removeHeld', () => {
    it('removes the row for its exact keys, whoever owns it, and no other row', async () => {
      await repo().upsert(device(1), T0, 10);
      await repo().upsert(device(2), T0, 10);
      const { endpoint, p256dh, auth } = device(1);

      await expect(repo().removeHeld({ endpoint, p256dh, auth: device(2).auth })).resolves.toBe(false);
      await expect(repo().removeHeld({ endpoint, p256dh: device(2).p256dh, auth })).resolves.toBe(false);
      await expect(repo().removeHeld({ endpoint, p256dh, auth })).resolves.toBe(true);
      await expect(endpointsOf(ALICE)).resolves.toEqual([device(2).endpoint]);
    });
  });

  describe('listOf and removeOf', () => {
    beforeEach(async () => {
      await repo().upsert(device(1), at(1), 10);
      await repo().upsert(device(2, { userId: BOB }), at(2), 10);
      await repo().upsert(device(3, { userId: null }), at(3), 10);
    });

    it("lists an account owner's own devices only", async () => {
      expect((await repo().listOf(ACCOUNT_OWNER)).map((row) => row.endpoint)).toEqual([device(2).endpoint]);
      expect(
        (await repo().listOf({ userId: ALICE, adoptsUserless: false })).map((row) => row.endpoint),
      ).toEqual([device(1).endpoint]);
    });

    it("lists the environment owner's devices with the user-less ones, newest first", async () => {
      expect((await repo().listOf(ENVIRONMENT_OWNER)).map((row) => row.endpoint)).toEqual([
        device(3).endpoint,
        device(1).endpoint,
      ]);
      expect(
        (await repo().listOf({ userId: null, adoptsUserless: true })).map((row) => row.endpoint),
      ).toEqual([device(3).endpoint]);
    });

    it("removes the owner's own device and treats another user's as absent", async () => {
      await expect(repo().removeOf(ACCOUNT_OWNER, device(1).endpoint)).resolves.toBe(false);
      await expect(repo().removeOf(ACCOUNT_OWNER, device(3).endpoint)).resolves.toBe(false);
      await expect(repo().removeOf(ACCOUNT_OWNER, device(2).endpoint)).resolves.toBe(true);
      expect((await allRows()).map((row) => row.endpoint).sort()).toEqual(
        [device(1).endpoint, device(3).endpoint].sort(),
      );
    });

    it("lets the environment's owner remove a user-less device but not another user's", async () => {
      await expect(repo().removeOf(ENVIRONMENT_OWNER, device(2).endpoint)).resolves.toBe(false);
      await expect(repo().removeOf(ENVIRONMENT_OWNER, device(3).endpoint)).resolves.toBe(true);
      await expect(repo().removeOf(ENVIRONMENT_OWNER, device(1).endpoint)).resolves.toBe(true);
      expect((await allRows()).map((row) => row.endpoint)).toEqual([device(2).endpoint]);
    });
  });
});

describe('PushTestSendsRepo', () => {
  const testSends = (): PushTestSendsRepo => new PushTestSendsRepo(env.DB);

  beforeEach(async () => {
    await env.DB.prepare('DELETE FROM push_test_sends').run();
  });

  const alice = { userId: ALICE, adoptsUserless: false };
  const bob = { userId: BOB, adoptsUserless: false };
  const environmentOwner = { userId: null, adoptsUserless: true };

  it('claims once per interval and says how long to wait', async () => {
    await expect(testSends().claim(alice, 100_000, 30_000)).resolves.toEqual({ claimed: true });
    await expect(testSends().claim(alice, 110_000, 30_000)).resolves.toEqual({
      claimed: false,
      retryAfterMs: 20_000,
    });
    await expect(testSends().claim(alice, 130_000, 30_000)).resolves.toEqual({ claimed: true });
  });

  it('lets only one of two simultaneous taps of one user through', async () => {
    const claims = await Promise.all([
      testSends().claim(alice, 200_000, 30_000),
      testSends().claim(alice, 200_001, 30_000),
    ]);
    expect(claims.filter((claim) => claim.claimed)).toHaveLength(1);
  });

  // Developer note on #1087 (migration 0051): the lock was one row for the environment, so two owners shared the 429.
  it('locks per user: another owner, and the environment owner before the link, each have their own 30 s', async () => {
    await expect(testSends().claim(alice, 300_000, 30_000)).resolves.toEqual({ claimed: true });
    await expect(testSends().claim(bob, 300_001, 30_000)).resolves.toEqual({ claimed: true });
    await expect(testSends().claim(environmentOwner, 300_002, 30_000)).resolves.toEqual({ claimed: true });
    await expect(testSends().claim(bob, 300_003, 30_000)).resolves.toMatchObject({ claimed: false });
    await expect(testSends().claim(environmentOwner, 300_004, 30_000)).resolves.toMatchObject({
      claimed: false,
      retryAfterMs: 29_998,
    });
  });
});
