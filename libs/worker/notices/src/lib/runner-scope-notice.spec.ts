import { env } from 'cloudflare:test';
import { ACCOUNT_NOTICE_PUSH_PER_WINDOW, type PushLanguage } from '@shared/contracts';
import { createLogger } from '@worker/core';
import { auditEventStatement } from '@worker/db';
import { PushSender, type PushNotification, type VapidConfig } from '@worker/push';
import { FakePushService, testVapidConfig, type FakePushHost } from '@worker/push/testing';
import { noticeOwnersOfAccountStop } from './account-stop-notice';
import {
  NOTICE_PUSH_CONCURRENCY,
  NOTICE_PUSH_DEVICES_MAX,
  noticeOwnersOfRunnerScope,
  noticeOwnersOfWidenedRunner,
  pushNoticeDigests,
  type NoticeDeps,
  type RunnerScopeNoticeInput,
} from './runner-scope-notice';

// #793 slice 3 AC: one notice and one push per owner device per event; a replay writes and pushes nothing; a push
// failure or a missing key leaves the notice; a notice that cannot be written still leaves the audit row; a member's
// or another account's device never hears of it; past the cap the notices are stored and one digest follows.

const ACME = '01M6YSNJ00000000000000N3A1';
const OTHER = '01M6YSNJ00000000000000N3A2';
const OWNER_A = '01M6YSNJ00000000000000N3V1';
const OWNER_B = '01M6YSNJ00000000000000N3V2';
const MEMBER = '01M6YSNJ00000000000000N3V3';
const LATE_OWNER = '01M6YSNJ00000000000000N3V4';
const OTHER_OWNER = '01M6YSNJ00000000000000N3V5';
const T0 = '2026-11-20T10:00:00.000Z';
const T0_MS = Date.parse(T0);
const HOUR = 3600_000;

interface Harness {
  readonly deps: NoticeDeps;
  readonly service: FakePushService;
  readonly vapid: VapidConfig;
  readonly tasks: Promise<unknown>[];
  readonly lines: Record<string, unknown>[];
  readonly senderBuilds: { count: number };
  clock: number;
}

async function harness(
  options: { readonly sender?: 'none'; readonly service?: FakePushService } = {},
): Promise<Harness> {
  const service = options.service ?? new FakePushService();
  const lines: Record<string, unknown>[] = [];
  const logger = createLogger({ service: 'spec' }, (line) => {
    lines.push(JSON.parse(line) as Record<string, unknown>);
  });
  const vapid = await testVapidConfig();
  const tasks: Promise<unknown>[] = [];
  const senderBuilds = { count: 0 };
  const h: Harness = {
    service,
    vapid,
    tasks,
    lines,
    senderBuilds,
    clock: T0_MS,
    deps: {
      db: env.DB,
      logger,
      now: () => h.clock,
      sender: () => {
        senderBuilds.count += 1;
        return options.sender === 'none'
          ? null
          : new PushSender({ vapid, fetch: service.fetch, logger, environment: 'production' });
      },
      waitUntil: (task) => {
        tasks.push(task);
      },
    },
  };
  return h;
}

async function seedDevice(
  service: FakePushService,
  userId: string,
  language: PushLanguage,
  host: FakePushHost = 'fcm.googleapis.com',
): Promise<string> {
  const subscription = await service.subscribe(host);
  await env.DB.prepare(
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth, user_agent, user_id, language, created_at, last_success_at, failures)
     VALUES (?1, ?2, ?3, NULL, ?4, ?5, ?6, NULL, 0)`,
  )
    .bind(subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth, userId, language, T0)
    .run();
  return subscription.endpoint;
}

let counter = 0;
function input(overrides: Partial<RunnerScopeNoticeInput> = {}): RunnerScopeNoticeInput {
  counter += 1;
  const slug = `n3-${String(counter)}`;
  return {
    accountId: ACME,
    projectSlug: slug,
    projectName: 'Storify',
    trigger: 'created',
    runnerCount: 2,
    dedupeKey: `created:${slug}`,
    at: T0,
    ...overrides,
  };
}

const audit = (slug: string) =>
  auditEventStatement(env.DB, {
    accountId: ACME,
    at: T0,
    actorKind: 'user',
    actor: OWNER_A,
    kind: 'project.created',
    target: slug,
    details: { servedByRunners: ['r1', 'r2'] },
    ipCountry: null,
  });

async function auditRows(slug: string): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE target = ?1`)
    .bind(slug)
    .first<{ n: number }>();
  return row?.n ?? -1;
}

async function noticeRows(accountId = ACME): Promise<{ id: string; dedupe_key: string }[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, dedupe_key FROM account_notices WHERE account_id = ?1 ORDER BY created_at, id`,
  )
    .bind(accountId)
    .all<{ id: string; dedupe_key: string }>();
  return results;
}

const titleOf = (payload: unknown): string => (payload as PushNotification).notification.title;

beforeAll(async () => {
  const user = (id: string, n: number) =>
    env.DB.prepare(
      `INSERT INTO users (id, provider, provider_user_id, login, created_at, last_seen_at)
       VALUES (?1, 'github', ?2, ?3, ?4, ?4)`,
    ).bind(id, String(79300 + n), `n3-${String(n)}`, T0);
  const member = (account: string, userId: string, role: string, joinedAt: string) =>
    env.DB.prepare(
      `INSERT INTO account_members (account_id, user_id, role, joined_at) VALUES (?1, ?2, ?3, ?4)`,
    ).bind(account, userId, role, joinedAt);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO accounts (id, slug, name, created_at) VALUES (?1, 'n3-acme', 'Acme', ?2)`,
    ).bind(ACME, T0),
    env.DB.prepare(
      `INSERT INTO accounts (id, slug, name, created_at) VALUES (?1, 'n3-other', 'Other', ?2)`,
    ).bind(OTHER, T0),
    user(OWNER_A, 1),
    user(OWNER_B, 2),
    user(MEMBER, 3),
    user(LATE_OWNER, 4),
    user(OTHER_OWNER, 5),
    member(ACME, OWNER_A, 'owner', '2026-11-01T00:00:00.000Z'),
    member(ACME, OWNER_B, 'owner', '2026-11-01T00:00:00.000Z'),
    member(ACME, MEMBER, 'member', '2026-11-01T00:00:00.000Z'),
    // Joined after every notice in these specs.
    member(ACME, LATE_OWNER, 'owner', '2026-12-01T00:00:00.000Z'),
    member(OTHER, OTHER_OWNER, 'owner', '2026-11-01T00:00:00.000Z'),
  ]);
});

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM push_subscriptions'),
    env.DB.prepare('DELETE FROM account_notice_reads'),
    env.DB.prepare('DELETE FROM account_notices'),
    env.DB.prepare('DELETE FROM account_push_sends'),
    // `audit_events` is append-only; each case counts its own project's rows.
  ]);
});

describe('noticeOwnersOfRunnerScope', () => {
  it('writes the notice with the audit row in one transaction and pushes once to every owner device, in its language', async () => {
    const h = await harness();
    const aRu = await seedDevice(h.service, OWNER_A, 'ru', 'web.push.apple.com');
    const aEn = await seedDevice(h.service, OWNER_A, 'en');
    const bEn = await seedDevice(h.service, OWNER_B, 'en', 'updates.push.services.mozilla.com');
    const memberDevice = await seedDevice(h.service, MEMBER, 'ru');
    const lateDevice = await seedDevice(h.service, LATE_OWNER, 'ru');
    const otherDevice = await seedDevice(h.service, OTHER_OWNER, 'ru');
    const event = input({ projectName: 'Storify‮ evil' });

    await expect(
      noticeOwnersOfRunnerScope(h.deps, { ...event, alongside: [audit(event.projectSlug)] }),
    ).resolves.toBe('noticed');
    await Promise.all(h.tasks);

    const [notice] = await noticeRows();
    expect(notice?.dedupe_key).toBe(event.dedupeKey);
    expect(await auditRows(event.projectSlug)).toBe(1);
    expect(h.service.deliveries.map((delivery) => delivery.endpoint).sort()).toEqual([aEn, aRu, bEn].sort());
    for (const device of [memberDevice, lateDevice, otherDevice]) {
      expect(h.service.deliveriesTo(device)).toEqual([]);
    }
    const ru = h.service.deliveriesTo(aRu)[0];
    expect(ru?.decryptError).toBeNull();
    expect((ru?.payload as PushNotification).notification).toMatchObject({
      title: 'Новый проект на общих раннерах',
      body: 'Проект «Storify evil»: подробности в консоли.',
      lang: 'ru',
      data: { onActionClick: { default: { url: '/notices' } } },
    });
    expect(titleOf(h.service.deliveriesTo(bEn)[0]?.payload)).toBe('New project on account-wide runners');
    // Topic = the notice id, on every delivery: a re-delivery replaces rather than stacks.
    expect(new Set(h.service.deliveries.map((delivery) => delivery.headers.topic))).toEqual(
      new Set([notice?.id]),
    );
    // Only the project's display name left the console: no runner, actor or repository in any payload.
    expect(JSON.stringify(h.service.deliveries.map((delivery) => delivery.payload))).not.toMatch(
      /r1|r2|N3V1/,
    );
    expect(h.lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ message: 'account notice written', trigger: 'created' }),
        expect.objectContaining({ message: 'push fan-out', sent: 1, devices: 1 }),
        expect.objectContaining({ message: 'push fan-out', sent: 2, devices: 2 }),
      ]),
    );
  });

  it('a replay of the same event writes nothing and pushes nothing', async () => {
    const h = await harness();
    const device = await seedDevice(h.service, OWNER_A, 'ru');
    const event = input();

    await expect(noticeOwnersOfRunnerScope(h.deps, event)).resolves.toBe('noticed');
    await expect(noticeOwnersOfRunnerScope(h.deps, event)).resolves.toBe('duplicate');
    await expect(noticeOwnersOfRunnerScope(h.deps, { ...event, runnerCount: 5 })).resolves.toBe('duplicate');
    await Promise.all(h.tasks);

    expect(await noticeRows()).toHaveLength(1);
    expect(h.service.deliveriesTo(device)).toHaveLength(1);
    // The same key in another account is that account's own event.
    const otherDevice = await seedDevice(h.service, OTHER_OWNER, 'en');
    await expect(noticeOwnersOfRunnerScope(h.deps, { ...event, accountId: OTHER })).resolves.toBe('noticed');
    await Promise.all(h.tasks);
    expect(await noticeRows(OTHER)).toHaveLength(1);
    expect(h.service.deliveriesTo(otherDevice)).toHaveLength(1);
    expect(h.service.deliveriesTo(device)).toHaveLength(1);
  });

  it('a notice that cannot be written still leaves the audit row, logs the error by name and answers not-written', async () => {
    const h = await harness();
    await seedDevice(h.service, OWNER_A, 'ru');
    const event = input();
    await env.DB.prepare(
      `CREATE TRIGGER spec_block_notices BEFORE INSERT ON account_notices BEGIN SELECT RAISE(ABORT, 'spec: blocked'); END`,
    ).run();
    try {
      await expect(
        noticeOwnersOfRunnerScope(h.deps, { ...event, alongside: [audit(event.projectSlug)] }),
      ).resolves.toBe('not-written');
    } finally {
      await env.DB.prepare('DROP TRIGGER spec_block_notices').run();
    }
    await Promise.all(h.tasks);

    expect(await noticeRows()).toEqual([]);
    expect(await auditRows(event.projectSlug)).toBe(1);
    expect(h.service.deliveries).toEqual([]);
    expect(h.lines).toEqual([
      expect.objectContaining({ level: 'error', message: 'account notice not written', error: 'Error' }),
    ]);
    expect(JSON.stringify(h.lines)).not.toContain('blocked');
  });

  /** `env.DB` with another `batch`: how D1's answer to the one transaction is scripted. */
  function dbWithBatch(batch: (statements: D1PreparedStatement[]) => Promise<D1Result[]>): D1Database {
    const db = env.DB;
    return Object.assign(Object.create(Object.getPrototypeOf(db) as object) as D1Database, db, {
      prepare: (query: string) => db.prepare(query),
      batch,
    });
  }

  // Slice 4 follow-up (a): D1 can commit the batch and still answer with an error. The new notice's own row is the
  // witness that the audit row landed with it; the fallback must not write a second `project.created` for the one
  // event, and the owners are nudged as for any inserted notice.
  it('writes no second audit row when the batch committed but the request saw an error, and pushes once', async () => {
    const h = await harness();
    const device = await seedDevice(h.service, OWNER_A, 'ru');
    const event = input();
    const lying = dbWithBatch(async (statements) => {
      await env.DB.batch(statements);
      throw new Error('spec: committed, then the wire dropped');
    });

    await expect(
      noticeOwnersOfRunnerScope(
        { ...h.deps, db: lying },
        { ...event, alongside: [audit(event.projectSlug)] },
      ),
    ).resolves.toBe('noticed');
    await Promise.all(h.tasks);

    expect(await auditRows(event.projectSlug)).toBe(1);
    expect(await noticeRows()).toHaveLength(1);
    expect(h.service.deliveriesTo(device)).toHaveLength(1);
    expect(h.lines[0]).toEqual(
      expect.objectContaining({
        level: 'warn',
        message: 'account notice batch committed despite error',
        error: 'Error',
      }),
    );
    expect(JSON.stringify(h.lines)).not.toContain('wire dropped');
  });

  // The witness is the fresh id, never the dedupe key: an older notice with the same key must not hide a batch that
  // really failed, or the audit row of this event would be lost.
  it('still writes the audit row when the batch genuinely fails while an older notice holds the same dedupe key', async () => {
    const h = await harness();
    const device = await seedDevice(h.service, OWNER_A, 'ru');
    const event = input();
    await expect(noticeOwnersOfRunnerScope(h.deps, event)).resolves.toBe('noticed');
    await Promise.all(h.tasks);
    const [older] = await noticeRows();
    // The one transaction fails without writing; the fallback write of the audit row alone goes through.
    let batches = 0;
    const failing = dbWithBatch((statements) => {
      batches += 1;
      return batches === 1 ? Promise.reject(new Error('spec: D1 unavailable')) : env.DB.batch(statements);
    });

    await expect(
      noticeOwnersOfRunnerScope(
        { ...h.deps, db: failing },
        { ...event, alongside: [audit(event.projectSlug)] },
      ),
    ).resolves.toBe('not-written');
    await Promise.all(h.tasks);

    expect(await auditRows(event.projectSlug)).toBe(1);
    expect((await noticeRows()).map((row) => row.id)).toEqual([older?.id]);
    expect(h.service.deliveriesTo(device)).toHaveLength(1);
    expect(h.lines).toContainEqual(
      expect.objectContaining({ level: 'error', message: 'account notice not written', error: 'Error' }),
    );
    expect(h.lines).not.toContainEqual(
      expect.objectContaining({ message: 'account notice batch committed despite error' }),
    );
    expect(JSON.stringify(h.lines)).not.toContain('unavailable');
  });

  it('refuses a payload outside the fixed shape the same way, before D1 sees it', async () => {
    const h = await harness();
    const event = input({ runnerCount: 0 });
    await expect(
      noticeOwnersOfRunnerScope(h.deps, { ...event, alongside: [audit(event.projectSlug)] }),
    ).resolves.toBe('not-written');
    expect(await auditRows(event.projectSlug)).toBe(1);
    expect(h.lines[0]).toMatchObject({
      message: 'account notice not written',
      error: 'InvalidAccountNoticeError',
    });
  });

  it('a push the service refuses, or a device that is gone, leaves the notice and the other devices', async () => {
    const h = await harness();
    const failing = await seedDevice(h.service, OWNER_A, 'ru');
    const gone = await seedDevice(h.service, OWNER_B, 'ru');
    const fine = await seedDevice(h.service, OWNER_B, 'en');
    h.service.next(failing, 'unavailable');
    h.service.expire(gone);

    await expect(noticeOwnersOfRunnerScope(h.deps, input())).resolves.toBe('noticed');
    await Promise.all(h.tasks);

    expect(await noticeRows()).toHaveLength(1);
    expect(h.service.deliveriesTo(failing)[0]?.outcome).toBe('unavailable');
    expect(h.service.deliveriesTo(fine)[0]?.outcome).toBe('ok');
    const { results } = await env.DB.prepare(
      'SELECT endpoint FROM push_subscriptions ORDER BY endpoint',
    ).all<{
      endpoint: string;
    }>();
    // 410 pruned the gone device; the failing one is kept with one failure counted.
    expect(results.map((row) => row.endpoint).sort()).toEqual([failing, fine].sort());
    expect(h.lines).not.toContainEqual(expect.objectContaining({ level: 'error' }));
  });

  it('with push not configured the notice is written and nothing is sent or counted', async () => {
    const h = await harness({ sender: 'none' });
    await seedDevice(h.service, OWNER_A, 'ru');

    await expect(noticeOwnersOfRunnerScope(h.deps, input())).resolves.toBe('noticed');
    await Promise.all(h.tasks);

    expect(await noticeRows()).toHaveLength(1);
    expect(h.service.deliveries).toEqual([]);
    expect(h.senderBuilds.count).toBe(1);
    expect(
      await env.DB.prepare('SELECT COUNT(*) AS n FROM account_push_sends').first<{ n: number }>(),
    ).toEqual({
      n: 0,
    });
  });

  it('with no owner device the notice is written and the cap is not touched', async () => {
    const h = await harness();
    await seedDevice(h.service, MEMBER, 'ru');

    await expect(noticeOwnersOfRunnerScope(h.deps, input())).resolves.toBe('noticed');
    await Promise.all(h.tasks);

    expect(await noticeRows()).toHaveLength(1);
    expect(h.service.deliveries).toEqual([]);
    expect(h.senderBuilds.count).toBe(0);
    expect(h.lines).toContainEqual(
      expect.objectContaining({
        message: 'account notice push skipped',
        reason: 'no-devices',
        recipients: 2,
      }),
    );
  });

  it('a thrown fan-out is logged by error name and never escapes the task', async () => {
    const h = await harness();
    await seedDevice(h.service, OWNER_A, 'ru');
    const broken: NoticeDeps = {
      ...h.deps,
      sender: () => {
        throw new TypeError('spec: sender exploded');
      },
    };
    await expect(noticeOwnersOfRunnerScope(broken, input())).resolves.toBe('noticed');
    await expect(Promise.all(h.tasks)).resolves.toBeDefined();
    expect(h.lines).toContainEqual(
      expect.objectContaining({ level: 'error', message: 'account notice push failed', error: 'TypeError' }),
    );
    expect(JSON.stringify(h.lines)).not.toContain('exploded');
  });

  // Slice 4 follow-up (b): the fan-out is bounded in flight and in time; a stalled push service never holds the rest.
  it('delivers six at a time under one deadline, and a device that hangs neither blocks the others nor the notice', async () => {
    const h = await harness();
    const slow = await seedDevice(h.service, OWNER_A, 'ru');
    const others: string[] = [];
    // One language group: the groups are sent one after the other, so only the slow device's own group shows
    // whether the pool keeps going around it.
    for (let index = 0; index < 8; index += 1) {
      others.push(await seedDevice(h.service, index % 2 === 0 ? OWNER_A : OWNER_B, 'ru'));
    }
    let releaseSlow: (() => void) | null = null;
    let inFlight = 0;
    let maxInFlight = 0;
    const service = h.service;
    const stalling: NoticeDeps = {
      ...h.deps,
      sender: () =>
        new PushSender({
          vapid: h.vapid,
          environment: 'production',
          logger: h.deps.logger,
          now: h.deps.now,
          fetch: async (input, init) => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            if (input === slow) {
              await new Promise<void>((resolve) => (releaseSlow = resolve));
            }
            inFlight -= 1;
            return service.fetch(input, init);
          },
        }),
    };

    await expect(noticeOwnersOfRunnerScope(stalling, input())).resolves.toBe('noticed');
    // The row is there before any push is attempted.
    expect(await noticeRows()).toHaveLength(1);
    for (let index = 0; index < 40 && service.deliveries.length < others.length; index += 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    // Every other device heard while the slow one still hangs.
    expect(new Set(service.deliveries.map((delivery) => delivery.endpoint))).toEqual(new Set(others));
    expect(releaseSlow).not.toBeNull();
    (releaseSlow as unknown as () => void)();
    await Promise.all(h.tasks);

    expect(service.deliveries).toHaveLength(others.length + 1);
    expect(maxInFlight).toBeLessThanOrEqual(NOTICE_PUSH_CONCURRENCY);
    expect(h.lines).toContainEqual(
      expect.objectContaining({ message: 'push fan-out', concurrency: NOTICE_PUSH_CONCURRENCY, skipped: 0 }),
    );
  });

  it('fans out to at most 50 devices per push and logs how many were left to the console', async () => {
    const h = await harness();
    const endpoints: string[] = [];
    for (let index = 0; index < NOTICE_PUSH_DEVICES_MAX + 2; index += 1) {
      endpoints.push(
        await seedDevice(h.service, index % 2 === 0 ? OWNER_A : OWNER_B, index % 3 === 0 ? 'en' : 'ru'),
      );
    }
    await expect(noticeOwnersOfRunnerScope(h.deps, input())).resolves.toBe('noticed');
    await Promise.all(h.tasks);

    expect(h.service.deliveries).toHaveLength(NOTICE_PUSH_DEVICES_MAX);
    expect(new Set(h.service.deliveries.map((delivery) => delivery.endpoint)).size).toBe(
      NOTICE_PUSH_DEVICES_MAX,
    );
    expect(h.lines).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        message: 'account notice push fan-out capped',
        devices: NOTICE_PUSH_DEVICES_MAX + 2,
        skipped: 2,
      }),
    );
  });
});

describe('the spam cap and its digest (decision 6a)', () => {
  it('pushes five notices an hour, stores the rest, and the sweep sends one digest once the hour has closed', async () => {
    const h = await harness();
    const ru = await seedDevice(h.service, OWNER_A, 'ru');
    const en = await seedDevice(h.service, OWNER_B, 'en');
    const burst = ACCOUNT_NOTICE_PUSH_PER_WINDOW + 3;
    for (let index = 0; index < burst; index += 1) {
      h.clock = T0_MS + index * 1000;
      await expect(noticeOwnersOfRunnerScope(h.deps, input())).resolves.toBe('noticed');
      // Each push claims at its own second, as it would after its own response.
      await Promise.all(h.tasks);
    }

    expect(await noticeRows()).toHaveLength(burst);
    expect(h.service.deliveriesTo(ru)).toHaveLength(ACCOUNT_NOTICE_PUSH_PER_WINDOW);
    expect(h.service.deliveriesTo(en)).toHaveLength(ACCOUNT_NOTICE_PUSH_PER_WINDOW);
    expect(h.lines.filter((line) => line['message'] === 'account notice push held for digest')).toHaveLength(
      3,
    );

    // Still inside the hour: nothing is owed yet, and no sender is built.
    h.clock = T0_MS + HOUR - 1;
    const buildsBefore = h.senderBuilds.count;
    await expect(pushNoticeDigests(h.deps)).resolves.toBe(0);
    expect(h.senderBuilds.count).toBe(buildsBefore);

    h.clock = T0_MS + HOUR;
    await expect(pushNoticeDigests(h.deps)).resolves.toBe(1);
    expect(h.service.deliveriesTo(ru)).toHaveLength(ACCOUNT_NOTICE_PUSH_PER_WINDOW + 1);
    const digestRu = h.service.deliveriesTo(ru).at(-1);
    expect((digestRu?.payload as PushNotification).notification).toMatchObject({
      title: '3 уведомления',
      body: 'Подробности в консоли.',
      tag: 'account-notice-digest',
    });
    expect(digestRu?.headers.topic).toBe(`d-${ACME}`);
    expect(titleOf(h.service.deliveriesTo(en).at(-1)?.payload)).toBe('3 notices');
    // Taken once: the next sweep owes nothing.
    await expect(pushNoticeDigests(h.deps)).resolves.toBe(0);
    expect(h.service.deliveriesTo(ru)).toHaveLength(ACCOUNT_NOTICE_PUSH_PER_WINDOW + 1);
  });

  it('a digest goes to the account’s current owners only, and nothing is taken while push is not configured', async () => {
    const h = await harness({ sender: 'none' });
    await seedDevice(h.service, OWNER_A, 'ru');
    const otherDevice = await seedDevice(h.service, OTHER_OWNER, 'ru');
    for (let index = 0; index < ACCOUNT_NOTICE_PUSH_PER_WINDOW + 1; index += 1) {
      // Count the pushes without a sender: claim through the repo as the push would have.
      await env.DB.prepare(
        `INSERT INTO account_push_sends (account_id, window_start, attempts, pending) VALUES (?1, ?2, ?3, 0)
         ON CONFLICT (account_id) DO UPDATE SET attempts = ?3`,
      )
        .bind(ACME, T0_MS, index + 1)
        .run();
    }
    h.clock = T0_MS + HOUR;
    await expect(pushNoticeDigests(h.deps)).resolves.toBe(0);
    // Owed still: the row keeps its overflow for an environment where push comes later.
    expect(
      await env.DB.prepare('SELECT attempts FROM account_push_sends WHERE account_id = ?1')
        .bind(ACME)
        .first(),
    ).toEqual({ attempts: ACCOUNT_NOTICE_PUSH_PER_WINDOW + 1 });

    const live = await harness({ service: h.service });
    live.clock = T0_MS + HOUR;
    await expect(pushNoticeDigests(live.deps)).resolves.toBe(1);
    expect(live.service.deliveriesTo(otherDevice)).toEqual([]);
    expect(h.service.deliveriesTo(otherDevice)).toEqual([]);
  });
});

describe('noticeOwnersOfWidenedRunner (#1085)', () => {
  const RUNNER = '01M6YSNJ00000000000000N3R1';
  const projects = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      slug: `w-${String(n - i).padStart(2, '0')}`,
      name: `Project ${String(n - i)}`,
    }));

  async function widenedRows(): Promise<{ dedupe_key: string; kind: string; payload: string }[]> {
    const { results } = await env.DB.prepare(
      `SELECT dedupe_key, kind, payload FROM account_notices WHERE account_id = ?1 ORDER BY created_at, id`,
    )
      .bind(ACME)
      .all<{ dedupe_key: string; kind: string; payload: string }>();
    return results;
  }

  it('writes one notice listing the projects in order and pushes once to every owner device, naming the first', async () => {
    const h = await harness();
    const aRu = await seedDevice(h.service, OWNER_A, 'ru');
    const bEn = await seedDevice(h.service, OWNER_B, 'en');
    const memberDevice = await seedDevice(h.service, MEMBER, 'ru');
    const otherDevice = await seedDevice(h.service, OTHER_OWNER, 'ru');

    await expect(
      noticeOwnersOfWidenedRunner(h.deps, {
        accountId: ACME,
        runnerId: RUNNER,
        trigger: 'enrolled',
        projects: projects(12),
        at: T0,
      }),
    ).resolves.toBe('noticed');
    await Promise.all(h.tasks);

    const [row] = await widenedRows();
    expect(row?.kind).toBe('runner.scope_widened');
    expect(row?.dedupe_key).toBe(`enrolled:${RUNNER.toLowerCase()}`);
    expect(JSON.parse(row?.payload ?? '{}')).toEqual({
      trigger: 'enrolled',
      projectSlugs: ['w-01', 'w-02', 'w-03', 'w-04', 'w-05', 'w-06', 'w-07', 'w-08', 'w-09', 'w-10'],
      projectCount: 12,
    });
    expect(h.service.deliveries.map((delivery) => delivery.endpoint).sort()).toEqual([aRu, bEn].sort());
    for (const device of [memberDevice, otherDevice]) {
      expect(h.service.deliveriesTo(device)).toEqual([]);
    }
    expect((h.service.deliveriesTo(aRu)[0]?.payload as PushNotification).notification).toMatchObject({
      title: 'Раннер получил доступ ко всем проектам',
      body: 'Проект «Project 1» и ещё 11: подробности в консоли.',
    });
    expect(titleOf(h.service.deliveriesTo(bEn)[0]?.payload)).toBe('A runner now has access to all projects');
    // The runner never leaves the console: not in the payload, not in the push.
    expect(JSON.stringify(h.service.deliveries.map((delivery) => delivery.payload))).not.toContain('N3R1');
    expect(row?.payload).not.toContain('N3R1');
  });

  it('an enrolment is one notice however often it is told; each re-scope is its own', async () => {
    const h = await harness();
    const device = await seedDevice(h.service, OWNER_A, 'en');
    const enrolled = {
      accountId: ACME,
      runnerId: RUNNER,
      trigger: 'enrolled',
      projects: projects(2),
      at: T0,
    } as const;

    await expect(noticeOwnersOfWidenedRunner(h.deps, enrolled)).resolves.toBe('noticed');
    await expect(noticeOwnersOfWidenedRunner(h.deps, { ...enrolled, projects: projects(3) })).resolves.toBe(
      'duplicate',
    );
    const rescoped = { ...enrolled, trigger: 'rescoped' } as const;
    await expect(noticeOwnersOfWidenedRunner(h.deps, rescoped)).resolves.toBe('noticed');
    await expect(noticeOwnersOfWidenedRunner(h.deps, rescoped)).resolves.toBe('duplicate');
    await expect(
      noticeOwnersOfWidenedRunner(h.deps, { ...rescoped, at: '2026-11-20T11:00:00.000Z' }),
    ).resolves.toBe('noticed');
    await Promise.all(h.tasks);

    // One clock and one `at` for all three: the rows' order is not the writes', so compare as a set.
    expect((await widenedRows()).map((row) => row.dedupe_key).sort()).toEqual([
      `enrolled:${RUNNER.toLowerCase()}`,
      `rescoped:${RUNNER.toLowerCase()}:${String(T0_MS)}`,
      `rescoped:${RUNNER.toLowerCase()}:${String(T0_MS + HOUR)}`,
    ]);
    expect(h.service.deliveriesTo(device)).toHaveLength(3);
  });

  it('counts against the same per-account push cap as every other notice, and is stored past it', async () => {
    const h = await harness();
    const device = await seedDevice(h.service, OWNER_A, 'ru');
    for (let i = 0; i < ACCOUNT_NOTICE_PUSH_PER_WINDOW; i += 1) {
      await noticeOwnersOfRunnerScope(h.deps, input());
      await Promise.all(h.tasks);
    }

    await expect(
      noticeOwnersOfWidenedRunner(h.deps, {
        accountId: ACME,
        runnerId: RUNNER,
        trigger: 'rescoped',
        projects: projects(1),
        at: T0,
      }),
    ).resolves.toBe('noticed');
    await Promise.all(h.tasks);

    expect(await widenedRows()).toHaveLength(ACCOUNT_NOTICE_PUSH_PER_WINDOW + 1);
    expect(h.service.deliveriesTo(device)).toHaveLength(ACCOUNT_NOTICE_PUSH_PER_WINDOW);
    expect(h.lines).toEqual(
      expect.arrayContaining([expect.objectContaining({ message: 'account notice push held for digest' })]),
    );
  });

  it('logs a notice with no project as not written, and still writes what goes alongside it', async () => {
    const h = await harness();
    await expect(
      noticeOwnersOfWidenedRunner(h.deps, {
        accountId: ACME,
        runnerId: RUNNER,
        trigger: 'enrolled',
        projects: [],
        at: T0,
        alongside: [audit('n3-widened-empty')],
      }),
    ).resolves.toBe('not-written');
    expect(await widenedRows()).toEqual([]);
    expect(await auditRows('n3-widened-empty')).toBe(1);
    expect(h.lines).toEqual([
      expect.objectContaining({
        level: 'error',
        message: 'account notice not written',
        error: 'InvalidAccountNoticeError',
      }),
    ]);
  });
});

describe('noticeOwnersOfAccountStop (#1559)', () => {
  const STOP = '01M6YSNJ00000000000000ST01';
  const stop = { accountId: ACME, stopId: STOP, trigger: 'stopped', at: T0 } as const;

  it('writes one notice per stop and trigger and pushes it to every owner, in their language', async () => {
    const h = await harness();
    const ru = await seedDevice(h.service, OWNER_A, 'ru');
    const en = await seedDevice(h.service, OWNER_B, 'en');
    const member = await seedDevice(h.service, MEMBER, 'ru');

    await expect(noticeOwnersOfAccountStop(h.deps, stop)).resolves.toBe('noticed');
    await expect(noticeOwnersOfAccountStop(h.deps, stop)).resolves.toBe('duplicate');
    await expect(
      noticeOwnersOfAccountStop(h.deps, { ...stop, trigger: 'resumed', at: '2026-11-20T11:00:00.000Z' }),
    ).resolves.toBe('noticed');
    await Promise.all(h.tasks);

    expect((await noticeRows()).map((row) => row.dedupe_key)).toEqual([
      `stopped:${STOP.toLowerCase()}`,
      `resumed:${STOP.toLowerCase()}`,
    ]);
    const titlesOf = (device: string) =>
      h.service
        .deliveriesTo(device)
        .map((delivery) => titleOf(delivery.payload))
        .sort();
    expect(titlesOf(ru)).toEqual(['Вся работа остановлена', 'Работа возобновлена']);
    expect(titlesOf(en)).toEqual(['All work is stopped', 'Work is resumed']);
    expect(titlesOf(member)).toEqual([]);
  });

  it('answers not-written instead of failing the stop', async () => {
    const h = await harness();
    await env.DB.prepare(
      `CREATE TRIGGER spec_block_notices BEFORE INSERT ON account_notices BEGIN SELECT RAISE(ABORT, 'spec: blocked'); END`,
    ).run();
    try {
      await expect(noticeOwnersOfAccountStop(h.deps, stop)).resolves.toBe('not-written');
    } finally {
      await env.DB.prepare('DROP TRIGGER spec_block_notices').run();
    }
    expect(await noticeRows()).toEqual([]);
  });
});
