import { env } from 'cloudflare:test';
import { createLogger, type Logger } from '@worker/core';
import { attachmentObjectKeyOf } from '@worker/db';
import type { ApiEnv } from '../env';
import {
  P,
  call,
  createFile,
  filesOff,
  pngOf,
  resetFileCounters,
  seedFileOwner,
  uploadFile,
} from '../testing/attachment-kit';
import { ATTACHMENT_EXPIRED_FILES_PER_RUN, ATTACHMENT_PURGE_ALARM_ATTEMPTS, sweepAttachments } from './sweep';

// #1555 (ADR 0016 decision 9, threat model F11, F17): the Cron empties the outbox into R2 and retires files, and an
// owner's delete, an expiry and an abandoned upload each leave no object behind.

const files = (): R2Bucket => (env as ApiEnv).FILES as R2Bucket;

interface LogLine {
  readonly level: string;
  readonly message: string;
}

function logged(): { lines: LogLine[]; text: () => string; logger: Logger } {
  const raw: string[] = [];
  const logger = createLogger({ service: 'api' }, (line) => raw.push(line));
  return {
    get lines() {
      return raw.map((line) => JSON.parse(line) as LogLine);
    },
    text: () => raw.join('\n'),
    logger,
  };
}

/** A bucket whose deletes fail while `failing` is set. */
function flakyBucket(state: { failing: boolean }): R2Bucket {
  const real = files();
  return new Proxy(real, {
    get(target, property: string | symbol) {
      if (property === 'delete') {
        return async (keys: string | string[]) => {
          if (state.failing) {
            throw new Error('R2 is unavailable');
          }
          await target.delete(keys);
        };
      }
      const member: unknown = Reflect.get(target, property);
      return typeof member === 'function' ? (member as (...args: unknown[]) => unknown).bind(target) : member;
    },
  });
}

const purgesFor = async (key: string) =>
  (
    await env.DB.prepare(`SELECT attempts FROM attachment_purges WHERE object_key = ?1`)
      .bind(key)
      .all<{ attempts: number }>()
  ).results;

beforeEach(async () => {
  await resetFileCounters();
  // The outbox is the environment's: each case drains what the previous one queued.
  await sweepAttachments(env as ApiEnv, new Date('2026-12-23T10:30:00.000Z'), logged().logger);
});

describe('sweepAttachments', () => {
  it('deletes an owner-deleted object, then its outbox entry', async () => {
    const { owner, slug } = await seedFileOwner();
    const file = await uploadFile(slug, pngOf(), { as: owner });
    const key = attachmentObjectKeyOf(owner.account.id, file.id);
    expect(await files().head(key)).not.toBeNull();
    expect(
      (await call('DELETE', `${P}/${slug}/attachments/${file.id}`, undefined, { as: owner })).status,
    ).toBe(204);
    await sweepAttachments(env as ApiEnv, new Date('2026-12-23T10:30:00.000Z'), logged().logger);
    expect(await files().head(key)).toBeNull();
    expect(await purgesFor(key)).toEqual([]);
  });

  it('aborts an abandoned upload after a day, at the hourly tick only', async () => {
    const { owner, slug } = await seedFileOwner();
    const upload = await createFile(slug, pngOf(), { as: owner });
    const key = attachmentObjectKeyOf(owner.account.id, upload.attachment.id);
    const created = Date.parse(upload.attachment.createdAt);
    // The minute is set, not added: ten minutes on from :50 to :54 is the next hour's own tick.
    const between = new Date(created + 26 * 3_600_000);
    between.setUTCMinutes(10);
    await sweepAttachments(env as ApiEnv, between, logged().logger);
    const still = await env.DB.prepare(`SELECT state FROM attachments WHERE id = ?1`)
      .bind(upload.attachment.id)
      .first();
    expect(still, 'not at minute 10').toEqual({ state: 'uploading' });
    const hourly = new Date(created + 27 * 3_600_000);
    hourly.setUTCMinutes(0);
    await sweepAttachments(env as ApiEnv, hourly, logged().logger);
    expect(
      await env.DB.prepare(`SELECT state, deleted_reason FROM attachments WHERE id = ?1`)
        .bind(upload.attachment.id)
        .first(),
    ).toEqual({
      state: 'deleted',
      deleted_reason: 'abandoned',
    });
    expect(await purgesFor(key), 'the abort and the delete both went through').toEqual([]);
  });

  it('expires a file on a closed task after its days and leaves no object', async () => {
    const { owner, slug } = await seedFileOwner();
    const file = await uploadFile(slug, pngOf(), { as: owner });
    const created = await call(
      'POST',
      `${P}/${slug}/items`,
      { kind: 'chore', title: 'x', attachments: [file.id] },
      { as: owner },
    );
    const item = (await created.json()) as { number: number };
    await env.DB.prepare(
      `UPDATE items SET status = 'done', closed_at = '2026-01-01T00:00:00.000Z', closed_reason = 'done' WHERE project_slug = ?1 AND number = ?2`,
    )
      .bind(slug, item.number)
      .run();
    const key = attachmentObjectKeyOf(owner.account.id, file.id);
    // A year on: the file was sent today, so its days count from today, not from the task's closing.
    await sweepAttachments(env as ApiEnv, new Date('2027-12-24T03:00:00.000Z'), logged().logger);
    expect(await files().head(key)).toBeNull();
    expect(
      await env.DB.prepare(`SELECT deleted_reason FROM attachments WHERE id = ?1`).bind(file.id).first(),
    ).toEqual({
      deleted_reason: 'expired',
    });
  });

  it('goes on with a pass that ended full at the next hour, and says so in one line of counts (#1584)', async () => {
    const { owner, slug } = await seedFileOwner();
    const sentAt = '2026-01-01T00:00:00.000Z';
    const first = await uploadFile(slug, pngOf(), { as: owner, name: 'never-logged.png' });
    const created = await call(
      'POST',
      `${P}/${slug}/items`,
      { kind: 'chore', title: 'x', attachments: [first.id] },
      { as: owner },
    );
    const { number } = (await created.json()) as { number: number };
    // More files than a run retires, all on one task closed long ago.
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1)
       INSERT INTO attachments (id, account_id, project_slug, name, size_bytes, media_type, kind, state, client_key,
         created_at, ready_at)
       SELECT '01FXXXPASS' || printf('%016d', i), ?2, ?3, 'never-logged', 1, 'image/png', 'image', 'ready',
         'full-pass-' || i, ?4, ?4 FROM n`,
    )
      .bind(ATTACHMENT_EXPIRED_FILES_PER_RUN + 1, owner.account.id, slug, sentAt)
      .run();
    await env.DB.prepare(
      `INSERT INTO attachment_links (attachment_id, item_id, created_at)
       SELECT a.id, i.id, ?2 FROM attachments a JOIN items i ON i.project_slug = a.project_slug
       WHERE a.project_slug = ?1 AND a.id LIKE '01FXXXPASS%'`,
    )
      .bind(slug, sentAt)
      .run();
    // The links' pass is past them; only the task's closing can bring the clean-up to these files.
    await env.DB.prepare(
      `INSERT INTO attachment_sweeps (name, at, ref)
       SELECT 'expired-links-other', ?1, CAST(MAX(id) AS TEXT) FROM attachment_links WHERE true
       ON CONFLICT (name) DO UPDATE SET at = excluded.at, ref = excluded.ref, behind = 0`,
    )
      .bind(sentAt)
      .run();
    await env.DB.prepare(
      `UPDATE items SET status = 'done', closed_at = ?3, closed_reason = 'done' WHERE project_slug = ?1 AND number = ?2`,
    )
      .bind(slug, number, '2030-01-01T00:00:00.000Z')
      .run();
    const left = async () =>
      (
        await env.DB.prepare(
          `SELECT count(*) AS n FROM attachments WHERE project_slug = ?1 AND state = 'ready' AND id LIKE '01FXXXPASS%'`,
        )
          .bind(slug)
          .first<{ n: number }>()
      )?.n;
    const daily = logged();
    await sweepAttachments(env as ApiEnv, new Date('2031-01-01T03:00:00.000Z'), daily.logger);
    expect(await left(), 'the bound of one run').toBeGreaterThan(0);
    const behind = daily.lines.filter((line) => line.message === 'attachment expiry behind');
    expect(behind).toHaveLength(1);
    expect(behind[0]).toMatchObject({
      level: 'warn',
      passes: expect.any(Number),
      expired: expect.any(Number),
    });
    expect(daily.text()).not.toContain('never-logged');
    expect(daily.text()).not.toContain(first.id);
    expect(daily.text()).not.toContain('01FXXXPASS');

    const between = logged();
    await sweepAttachments(env as ApiEnv, new Date('2031-01-01T03:30:00.000Z'), between.logger);
    expect(await left(), 'hourly, not on every tick').toBeGreaterThan(0);
    const next = logged();
    await sweepAttachments(env as ApiEnv, new Date('2031-01-01T04:00:00.000Z'), next.logger);
    expect(await left()).toBe(0);
    expect(next.text()).not.toContain('attachment expiry behind');
    // More entries than one tick drains: the next case's own would wait behind them.
    await env.DB.prepare(`DELETE FROM attachment_purges`).run();
  });

  it('keeps an entry after an R2 failure, counts the attempts, alarms from the fifth, and finishes once R2 answers', async () => {
    const { owner, slug } = await seedFileOwner();
    const file = await uploadFile(slug, pngOf(), { as: owner, name: 'never-logged.png' });
    await call('DELETE', `${P}/${slug}/attachments/${file.id}`, undefined, { as: owner });
    const key = attachmentObjectKeyOf(owner.account.id, file.id);
    const state = { failing: true };
    const bindings = { ...(env as ApiEnv), FILES: flakyBucket(state) };
    const log = logged();
    const { logger } = log;
    for (let attempt = 1; attempt <= ATTACHMENT_PURGE_ALARM_ATTEMPTS; attempt += 1) {
      await sweepAttachments(bindings, new Date('2026-12-23T10:30:00.000Z'), logger);
      expect(await purgesFor(key)).toEqual([{ attempts: attempt }]);
    }
    expect(log.lines.filter((line) => line.level === 'warn')).toHaveLength(
      ATTACHMENT_PURGE_ALARM_ATTEMPTS - 1,
    );
    expect(log.lines.filter((line) => line.level === 'error')).toHaveLength(1);
    const text = log.text();
    expect(text).not.toContain(key);
    expect(text).not.toContain('never-logged');
    state.failing = false;
    await sweepAttachments(bindings, new Date('2026-12-23T10:30:00.000Z'), logger);
    expect(await purgesFor(key)).toEqual([]);
    expect(await files().head(key)).toBeNull();
  });

  it('does nothing without the bucket', async () => {
    const { owner, slug } = await seedFileOwner();
    const file = await uploadFile(slug, pngOf(), { as: owner });
    await call('DELETE', `${P}/${slug}/attachments/${file.id}`, undefined, { as: owner });
    const key = attachmentObjectKeyOf(owner.account.id, file.id);
    await sweepAttachments(filesOff(), new Date('2026-12-23T10:00:00.000Z'), logged().logger);
    expect(await purgesFor(key)).toEqual([{ attempts: 0 }]);
  });
});
