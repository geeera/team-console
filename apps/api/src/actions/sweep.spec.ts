import {
  createExecutionContext,
  createScheduledController,
  env,
  waitOnExecutionContext,
} from 'cloudflare:test';
import { createLogger } from '@worker/core';
import type { PushNotification } from '@worker/push';
import { FakePushService } from '@worker/push/testing';
import type { ApiEnv } from '../env';
import { localEnv } from '../testing/github-kit';
import { seedPushDevice } from '../testing/push-kit';
import worker from '../main';
import {
  runLoggedSweep,
  sweepAccountNotices,
  sweepEnrolmentIntents,
  sweepLimitReadings,
  sweepNoticeDigests,
} from './sweep';

// #821: the Cron's retention sweep of `runner_enrolment_requests`. What a row's retention is, boundary included, is
// `EnrolmentIntentsRepo.deleteRetired`'s spec; here it is the wiring and what a failure leaves behind.

const ACCOUNT = '01M6YSNJ0000000000000SW821';
const NOW = Date.parse('2026-11-26T12:00:00.000Z');
const ago = (hours: number): string => new Date(NOW - hours * 3600_000).toISOString();

let counter = 0;
async function intentExpiredAt(expiresAt: string): Promise<string> {
  counter += 1;
  const id = `01M6YSNJ0000000000000SW${String(counter).padStart(3, '0')}`;
  const createdAt = new Date(Date.parse(expiresAt) - 600_000).toISOString();
  await env.DB.prepare(
    `INSERT INTO runner_enrolment_requests (id, account_id, name, project_scope, isolation, created_by, created_at, expires_at)
     VALUES (?1, ?2, 'mac', 'all', 'user', 'owner', ?3, ?4)`,
  )
    .bind(id, ACCOUNT, createdAt, expiresAt)
    .run();
  return id;
}

const exists = async (id: string): Promise<boolean> =>
  (await env.DB.prepare(`SELECT 1 AS hit FROM runner_enrolment_requests WHERE id = ?1`).bind(id).first()) !==
  null;

function capturingLogger(): { logger: ReturnType<typeof createLogger>; lines: Record<string, unknown>[] } {
  const lines: Record<string, unknown>[] = [];
  const logger = createLogger({ service: 'spec' }, (line) => {
    lines.push(JSON.parse(line) as Record<string, unknown>);
  });
  return { logger, lines };
}

beforeAll(async () => {
  await env.DB.prepare(`INSERT INTO accounts (id, slug, name, created_at) VALUES (?1, 'sw821', 'S', ?2)`)
    .bind(ACCOUNT, ago(48))
    .run();
});

beforeEach(async () => {
  await env.DB.prepare(`DELETE FROM runner_enrolment_requests`).run();
});

describe('the Cron sweep: enrolment intent retention (#821)', () => {
  it('deletes the rows a day past their use and keeps the recent ones, logging the count', async () => {
    const old = await intentExpiredAt(ago(25));
    const recent = await intentExpiredAt(ago(23));
    const { logger, lines } = capturingLogger();

    await sweepEnrolmentIntents(localEnv(), new Date(NOW), logger);

    expect(await exists(old)).toBe(false);
    expect(await exists(recent)).toBe(true);
    expect(lines).toEqual([
      expect.objectContaining({ level: 'info', message: 'enrolment intents swept', deleted: 1 }),
    ]);
  });

  it('logs nothing when there is nothing to delete', async () => {
    await intentExpiredAt(ago(1));
    const { logger, lines } = capturingLogger();
    await sweepEnrolmentIntents(localEnv(), new Date(NOW), logger);
    expect(lines).toEqual([]);
  });

  it('runs from the Worker’s scheduled handler', async () => {
    const old = await intentExpiredAt(ago(25));
    const ctx = createExecutionContext();
    worker.scheduled(createScheduledController({ scheduledTime: NOW, cron: '*/5 * * * *' }), localEnv(), ctx);
    await waitOnExecutionContext(ctx);
    expect(await exists(old)).toBe(false);
  });

  it('logs a failed sweep by the error’s name only and rethrows it, so the invocation fails', async () => {
    const broken = {
      ...localEnv(),
      DB: {
        prepare: () => {
          throw new Error('D1_ERROR: no such table: runner_enrolment_requests');
        },
      },
    } as unknown as ApiEnv;
    const { logger, lines } = capturingLogger();

    await expect(
      runLoggedSweep(logger, 'enrolment intent sweep failed', () =>
        sweepEnrolmentIntents(broken, new Date(NOW), logger),
      ),
    ).rejects.toThrow(/D1_ERROR/);
    expect(lines).toEqual([
      expect.objectContaining({ level: 'error', message: 'enrolment intent sweep failed', error: 'Error' }),
    ]);
    expect(JSON.stringify(lines)).not.toContain('no such table');
  });
});

// #1326 S1: the readings' retention on the Cron, once an hour. The boundary and the per-runner cap are
// `RunnerLimitsRepo.sweep`'s spec; here it is the wiring and the hourly gate.
describe('the Cron sweep: limit reading retention (#1326)', () => {
  const RUNNER = '01M6YSNJ0000000000000SWR01';
  beforeAll(async () => {
    await env.DB.prepare(
      `INSERT INTO runners (id, account_id, name, public_key_jwk, capabilities, isolation, version, enrolled_at)
       VALUES (?1, ?2, 'mac', ?3, '{"local":true,"maxConcurrency":1}', 'user', '0.1.0', ?4)`,
    )
      .bind(RUNNER, ACCOUNT, JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 's'.repeat(43) }), ago(48))
      .run();
  });
  const readingAt = (observedAt: string) =>
    env.DB.prepare(
      `INSERT INTO runner_limit_readings (runner_id, account_id, limit_window, status, limiting, observed_at, received_at)
       VALUES (?1, ?2, 'five_hour', 'allowed', 0, ?3, ?3)`,
    )
      .bind(RUNNER, ACCOUNT, observedAt)
      .run();
  const countAt = async (observedAt: string): Promise<number> =>
    (await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM runner_limit_readings WHERE runner_id = ?1 AND observed_at = ?2`,
    )
      .bind(RUNNER, observedAt)
      .first<number>('n')) ?? 0;

  it('deletes readings past 8 days in the first tick of the hour, logging the count', async () => {
    const old = ago(9 * 24);
    const recent = ago(7 * 24);
    await readingAt(old);
    await readingAt(recent);
    const { logger, lines } = capturingLogger();

    // Ten past: not this tick.
    await sweepLimitReadings(localEnv(), new Date(NOW + 10 * 60_000), logger);
    expect(await countAt(old)).toBe(1);

    await sweepLimitReadings(localEnv(), new Date(NOW), logger);
    expect(await countAt(old)).toBe(0);
    expect(await countAt(recent)).toBe(1);
    expect(lines).toEqual([
      expect.objectContaining({ level: 'info', message: 'limit readings swept', deleted: 1 }),
    ]);
  });

  it('runs from the Worker’s scheduled handler', async () => {
    const old = ago(10 * 24);
    await readingAt(old);
    const ctx = createExecutionContext();
    worker.scheduled(createScheduledController({ scheduledTime: NOW, cron: '*/5 * * * *' }), localEnv(), ctx);
    await waitOnExecutionContext(ctx);
    expect(await countAt(old)).toBe(0);
  });
});

// #793: the Cron's retention sweep of `account_notices`. The boundary and the read marks going with a notice are
// `AccountNoticesRepo.prune`'s spec; here it is the wiring.
describe('the Cron sweep: account notice retention (#793)', () => {
  let noticeCounter = 0;
  async function noticeCreatedAt(createdAt: string): Promise<string> {
    noticeCounter += 1;
    const id = `01M6YSNJ0000000000000SN${String(noticeCounter).padStart(3, '0')}`;
    await env.DB.prepare(
      `INSERT INTO account_notices (id, account_id, kind, dedupe_key, payload, created_at)
       VALUES (?1, ?2, 'runner.scope_serving', ?3, ?4, ?5)`,
    )
      .bind(
        id,
        ACCOUNT,
        `created:sw-${String(noticeCounter)}`,
        JSON.stringify({ projectSlug: `sw-${String(noticeCounter)}`, trigger: 'created', runnerCount: 1 }),
        createdAt,
      )
      .run();
    return id;
  }
  const noticeExists = async (id: string): Promise<boolean> =>
    (await env.DB.prepare(`SELECT 1 AS hit FROM account_notices WHERE id = ?1`).bind(id).first()) !== null;

  beforeEach(async () => {
    await env.DB.prepare(`DELETE FROM account_notices`).run();
  });

  it('deletes the notices past 90 days and keeps the recent ones, logging the count', async () => {
    const old = await noticeCreatedAt(ago(91 * 24));
    const recent = await noticeCreatedAt(ago(89 * 24));
    const { logger, lines } = capturingLogger();

    await sweepAccountNotices(localEnv(), new Date(NOW), logger);

    expect(await noticeExists(old)).toBe(false);
    expect(await noticeExists(recent)).toBe(true);
    expect(lines).toEqual([
      expect.objectContaining({ level: 'info', message: 'account notices swept', deleted: 1 }),
    ]);
  });

  it('logs nothing when there is nothing to delete', async () => {
    await noticeCreatedAt(ago(1));
    const { logger, lines } = capturingLogger();
    await sweepAccountNotices(localEnv(), new Date(NOW), logger);
    expect(lines).toEqual([]);
  });

  it('runs from the Worker’s scheduled handler', async () => {
    const old = await noticeCreatedAt(ago(91 * 24));
    const ctx = createExecutionContext();
    worker.scheduled(createScheduledController({ scheduledTime: NOW, cron: '*/5 * * * *' }), localEnv(), ctx);
    await waitOnExecutionContext(ctx);
    expect(await noticeExists(old)).toBe(false);
  });
});

// #793 slice 3: the Cron's digest of notice pushes the spam cap held back. What is owed and when is
// `AccountPushSendsRepo`'s spec; here it is the wiring and the push that goes out.
describe('the Cron sweep: notice push digests (#793)', () => {
  const OWNER = '01M6YSNJ0000000000000SW793';
  const HOUR = 3600_000;

  beforeAll(async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO users (id, provider, provider_user_id, login, created_at, last_seen_at)
         VALUES (?1, 'github', '793793', 'sw793', ?2, ?2)`,
      ).bind(OWNER, ago(48)),
      env.DB.prepare(
        `INSERT INTO account_members (account_id, user_id, role, joined_at) VALUES (?1, ?2, 'owner', ?3)`,
      ).bind(ACCOUNT, OWNER, ago(48)),
    ]);
  });

  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM account_push_sends`),
      env.DB.prepare(`DELETE FROM push_subscriptions`),
    ]);
  });

  async function windowClosedWithOverflow(attempts: number): Promise<void> {
    await env.DB.prepare(
      `INSERT INTO account_push_sends (account_id, window_start, attempts, pending) VALUES (?1, ?2, ?3, 0)`,
    )
      .bind(ACCOUNT, NOW - 2 * HOUR, attempts)
      .run();
  }

  it('sends one digest per account to its owners’ devices once the hour has closed, and logs the count', async () => {
    await windowClosedWithOverflow(7);
    const service = new FakePushService();
    const ru = await seedPushDevice(service, OWNER, 'ru');
    const { logger, lines } = capturingLogger();

    await sweepNoticeDigests(localEnv(), new Date(NOW), logger, { pushFetch: service.fetch });

    expect(service.deliveriesTo(ru)).toHaveLength(1);
    expect((service.deliveriesTo(ru)[0]?.payload as PushNotification).notification).toMatchObject({
      title: '[Local] 2 уведомления о раннерах',
      tag: 'account-notice-digest',
    });
    expect(lines).toContainEqual(
      expect.objectContaining({ level: 'info', message: 'account notice digests sent', sent: 1 }),
    );
    // Taken once.
    await sweepNoticeDigests(localEnv(), new Date(NOW), logger, { pushFetch: service.fetch });
    expect(service.deliveriesTo(ru)).toHaveLength(1);
  });

  it('logs nothing and builds no sender when nothing is owed', async () => {
    const service = new FakePushService();
    await seedPushDevice(service, OWNER, 'ru');
    const { logger, lines } = capturingLogger();
    await sweepNoticeDigests(localEnv({ VAPID_PRIVATE_KEY: undefined }), new Date(NOW), logger, {
      pushFetch: service.fetch,
    });
    expect(lines).toEqual([]);
    expect(service.deliveries).toEqual([]);
  });

  it('runs from the Worker’s scheduled handler', async () => {
    // No device: the digest is taken and nothing leaves the Worker (the suite never reaches a real push service).
    await windowClosedWithOverflow(6);
    const ctx = createExecutionContext();
    worker.scheduled(createScheduledController({ scheduledTime: NOW, cron: '*/5 * * * *' }), localEnv(), ctx);
    await waitOnExecutionContext(ctx);
    expect(
      await env.DB.prepare('SELECT attempts, pending FROM account_push_sends WHERE account_id = ?1')
        .bind(ACCOUNT)
        .first(),
    ).toEqual({ attempts: 0, pending: 0 });
  });
});
