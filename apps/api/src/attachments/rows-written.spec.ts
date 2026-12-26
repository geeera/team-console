import { env } from 'cloudflare:test';
import {
  RUNNER_PROXY_HEADER,
  RUNNER_PROXY_STREAM,
  type AttachmentPartDto,
  type ChatSendDto,
} from '@shared/contracts';
import { AttachmentsRepo, ulidFloorOf } from '@worker/db';
import type { ApiEnv } from '../env';
import {
  P,
  call,
  claimJobOf,
  createFile,
  pngOf,
  resetFileCounters,
  seedFileOwner,
  setUsage,
  uploadFile,
} from '../testing/attachment-kit';
import { cancelJob, cancelJobsInFlight, sendAsJob } from '../testing/runner-kit';

// #1555 (ADR 0016 "Limits", threat model F20): the daily budgets are sized by D1's 100,000 rows written a day, on the
// estimate of about 5 written rows per counted write over a small file's upload (its row and indexes, the counter,
// the link) and at most 2 per read. This measures D1's own `rows_written` per route and fails above the estimate, so
// the caps are cut rather than this test loosened.

/** A D1 binding that adds up `meta.rows_written` and `meta.rows_read` of every statement the request runs. */
function meteredDb(real: D1Database): { db: D1Database; taken: () => number; read: () => number } {
  let rows = 0;
  let read = 0;
  const count = (meta: D1Meta | undefined): void => {
    rows += meta?.rows_written ?? 0;
    read += meta?.rows_read ?? 0;
  };
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
    const wrapped = {
      real: statement,
      bind: (...values: unknown[]) => wrap(statement.bind(...values)),
      run: async () => {
        const result = await statement.run();
        count(result.meta);
        return result;
      },
      all: async () => {
        const result = await statement.all();
        count(result.meta);
        return result;
      },
      // `first()` carries no meta: read through `all()` so a RETURNING write is counted too.
      first: async (column?: string) => {
        const result = await statement.all<Record<string, unknown>>();
        count(result.meta);
        const row = result.results[0] ?? null;
        return column === undefined ? row : (row?.[column] ?? null);
      },
      raw: (options?: { columnNames?: boolean }) => statement.raw(options as { columnNames: true }),
    };
    return wrapped as unknown as D1PreparedStatement;
  };
  const db = {
    prepare: (sql: string) => wrap(real.prepare(sql)),
    batch: async (statements: D1PreparedStatement[]) => {
      const results = await real.batch(
        statements.map((statement) => (statement as unknown as { real: D1PreparedStatement }).real),
      );
      for (const result of results) {
        count(result.meta);
      }
      return results;
    },
    exec: (sql: string) => real.exec(sql),
    withSession: () => {
      throw new Error('the metered binding has no sessions');
    },
    dump: () => real.dump(),
  };
  return { db: db as unknown as D1Database, taken: () => rows, read: () => read };
}

async function measured<T>(
  step: (bindings: ApiEnv) => Promise<T>,
): Promise<{ value: T; rows: number; read: number }> {
  const meter = meteredDb((env as ApiEnv).DB);
  const value = await step({ ...(env as ApiEnv), DB: meter.db });
  return { value, rows: meter.taken(), read: meter.read() };
}

beforeEach(async () => {
  await resetFileCounters();
  await cancelJobsInFlight();
});

describe('D1 rows written per counted request', () => {
  it('stays within 5 per counted write over a small file’s upload and link, and 2 per read', async () => {
    const { owner, slug } = await seedFileOwner();
    const item = await call('POST', `${P}/${slug}/items`, { kind: 'chore', title: 'x' }, { as: owner });
    const number = ((await item.json()) as { number: number }).number;
    const bytes = pngOf();

    const create = await measured((bindings) => createFile(slug, bytes, { as: owner, bindings }));
    const id = create.value.attachment.id;
    const part = await measured(async (bindings) => {
      const response = await call('PUT', `${P}/${slug}/attachments/${id}/parts/1`, bytes, {
        as: owner,
        bindings,
      });
      expect(response.status).toBe(200);
      return (await response.json()) as AttachmentPartDto;
    });
    const complete = await measured(async (bindings) => {
      const response = await call(
        'POST',
        `${P}/${slug}/attachments/${id}/complete`,
        { parts: [part.value] },
        { as: owner, bindings },
      );
      expect(response.status).toBe(200);
    });
    const link = await measured(async (bindings) => {
      const response = await call(
        'POST',
        `${P}/${slug}/items/${String(number)}/attachments`,
        { ids: [id] },
        { as: owner, bindings },
      );
      expect(response.status).toBe(200);
    });
    const personRead = await measured(async (bindings) => {
      const response = await call('GET', `${P}/${slug}/attachments/${id}/content`, undefined, {
        as: owner,
        bindings,
      });
      expect(response.status).toBe(200);
      await response.arrayBuffer();
    });
    // What any request of the same identity writes before a route runs (a session's or a runner's sighting, a JWT's
    // nonce), measured on the metadata read, which writes nothing of its own.
    const personBase = await measured(async (bindings) => {
      expect(
        (await call('GET', `${P}/${slug}/attachments/${id}`, undefined, { as: owner, bindings })).status,
      ).toBe(200);
    });
    const job = await claimJobOf(owner, slug, 'slot-dev');
    const jobBase = await measured(async (bindings) => {
      const response = await sendAsJob(
        job.runner,
        job.jobToken,
        'GET',
        `${P}/${slug}/attachments/${id}`,
        undefined,
        { bindings },
      );
      expect(response.status).toBe(200);
    });
    const jobRead = await measured(async (bindings) => {
      const response = await sendAsJob(
        job.runner,
        job.jobToken,
        'GET',
        `${P}/${slug}/attachments/${id}/content`,
        undefined,
        {
          bindings,
          headers: { [RUNNER_PROXY_HEADER]: RUNNER_PROXY_STREAM },
        },
      );
      expect(response.status).toBe(200);
      await response.arrayBuffer();
    });

    const base = personBase.rows;
    const rows = {
      create: create.rows - base,
      part: part.rows - base,
      complete: complete.rows - base,
      link: link.rows - base,
      personRead: personRead.rows - base,
      jobRead: jobRead.rows - jobBase.rows,
    };
    // The measured numbers, for the pull request's report.
    console.info(
      'attachment rows_written',
      JSON.stringify({ ...rows, personBase: base, jobBase: jobBase.rows }),
    );
    const countedWrites = 3;
    expect((rows.create + rows.part + rows.complete + rows.link) / countedWrites).toBeLessThanOrEqual(5);
    expect(rows.personRead).toBeLessThanOrEqual(2);
    expect(rows.jobRead).toBeLessThanOrEqual(2);
  });
});

/**
 * #1577 (threat model F20): D1's 5 million rows read a day are shared by every database of the Cloudflare account, so
 * no file route and no Cron pass may read a number of rows that grows with the files ever written. Each request is
 * measured once on a fresh table and again after a few thousand deleted and old files were added to the same
 * accounts (behind the Cron's cursors, as history is), and must read exactly as many rows both times.
 */
describe('D1 rows read per request (#1577)', () => {
  const HISTORY = 3_000;
  const AT = new Date(Date.now() + 25 * 3_600_000);

  /** `count` files of `accountId`'s project made in 2025, deleted (or ready and never sent), all 1 byte. */
  async function seedHistory(
    accountId: string,
    slug: string,
    count: number,
    state: 'deleted' | 'ready',
    tag: string,
  ) {
    const prefix = ulidFloorOf(new Date('2025-06-01T00:00:00.000Z')).slice(0, 10);
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1)
       INSERT INTO attachments (id, account_id, project_slug, name, size_bytes, media_type, kind, state, client_key,
         created_at, ready_at, deleted_at, deleted_reason)
       SELECT ?2 || ?6 || printf('%015d', i), ?3, ?4, 'f', 1, 'image/png', 'image', ?5, 'history-' || ?6 || i,
         '2025-06-01T00:00:00.000Z', '2025-06-01T00:00:00.000Z',
         CASE WHEN ?5 = 'deleted' THEN '2025-06-02T00:00:00.000Z' END, CASE WHEN ?5 = 'deleted' THEN 'owner' END
       FROM n`,
    )
      .bind(count, prefix, accountId, slug, state, tag)
      .run();
  }

  /** Links every ready history file `tag` to one old task or chat message, as years of sent files leave them. */
  async function linkHistory(column: 'item_id' | 'chat_message_id', target: string | number, tag: string) {
    await env.DB.prepare(
      `INSERT INTO attachment_links (attachment_id, ${column}, created_at)
       SELECT id, ?1, '2025-06-01T00:00:00.000Z' FROM attachments WHERE client_key LIKE 'history-' || ?2 || '%'`,
    )
      .bind(target, tag)
      .run();
  }

  /** `count` outbox entries of `accountId` that R2 has refused `attempts` times. */
  async function seedPurges(accountId: string, count: number, attempts: number, tag: string) {
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1)
       INSERT INTO attachment_purges (account_id, object_key, size_bytes, created_at, attempts)
       SELECT ?2, 'a/' || ?2 || '/' || ?3 || printf('%025d', i), 0, '2025-06-01T00:00:00.000Z', ?4 FROM n`,
    )
      .bind(count, accountId, tag, attempts)
      .run();
  }

  it('reads as many rows with thousands of deleted and old files as without them', async () => {
    const { owner, slug } = await seedFileOwner();
    const item = await call('POST', `${P}/${slug}/items`, { kind: 'chore', title: 'x' }, { as: owner });
    const number = ((await item.json()) as { number: number }).number;
    const sent = await uploadFile(slug, pngOf(), { as: owner });
    expect(
      (
        await call(
          'POST',
          `${P}/${slug}/items/${String(number)}/attachments`,
          { ids: [sent.id] },
          { as: owner },
        )
      ).status,
    ).toBe(200);
    const message = await call(
      'POST',
      `${P}/${slug}/chat`,
      { clientKey: 'chat-0001', attachments: [sent.id] },
      { as: owner },
    );
    expect(message.status).toBe(201);
    // The message queued its own job, which the claim below would take first.
    await cancelJob(((await message.json()) as ChatSendDto).status.job?.id ?? '')();
    const full = await seedFileOwner();
    const oldItem = await call('POST', `${P}/${slug}/items`, { kind: 'chore', title: 'old' }, { as: owner });
    const oldItemNumber = ((await oldItem.json()) as { number: number }).number;
    const oldMessage = await call(
      'POST',
      `${P}/${full.slug}/chat`,
      { body: 'old', clientKey: 'chat-0002' },
      { as: full.owner },
    );
    // The account is full by its counter: ten 200 MB files of last year.
    const fullPrefix = ulidFloorOf(new Date('2025-07-01T00:00:00.000Z')).slice(0, 10);
    for (let index = 0; index < 10; index += 1) {
      await env.DB.prepare(
        `INSERT INTO attachments (id, account_id, project_slug, name, size_bytes, media_type, kind, state, client_key,
           created_at, ready_at)
         VALUES (?1, ?2, ?3, 'big', 200000000, 'image/png', 'image', 'ready', ?4, '2025-07-01T00:00:00.000Z',
           '2025-07-01T00:00:00.000Z')`,
      )
        .bind(
          `${fullPrefix}FFFF${String(index).padStart(12, '0')}`,
          full.owner.account.id,
          full.slug,
          `full-${String(index)}0000`,
        )
        .run();
    }
    // An index seek also reads the entry next to the last match, so the old task and message have a file from the start.
    const oldMessageId = ((await oldMessage.json()) as ChatSendDto).message.id;
    await seedHistory(full.owner.account.id, full.slug, 1, 'ready', 'B');
    await linkHistory('chat_message_id', oldMessageId, 'B');
    const oldItemRow = await env.DB.prepare('SELECT id FROM items WHERE project_slug = ?1 AND number = ?2')
      .bind(slug, oldItemNumber)
      .first<{ id: number }>();
    const oldItemId = oldItemRow?.id ?? 0;
    await seedHistory(owner.account.id, slug, 1, 'ready', 'A');
    await linkHistory('item_id', oldItemId, 'A');
    const job = await claimJobOf(owner, slug, 'slot-dev');
    // More entries due than one tick takes, so the drain reads a full tick both times.
    await seedPurges(full.owner.account.id, 25, 0, 'P');
    // The Cron's passes catch up first; from then on each starts where the last stopped.
    const repo = new AttachmentsRepo(env.DB);
    const catchUpExpiry = async () => {
      while ((await repo.sweepExpired(AT, 200)).holders > 0) {
        /* catching up */
      }
    };
    while ((await repo.sweepAbandoned(AT, 200)).examined > 0) {
      /* catching up */
    }
    await catchUpExpiry();

    const measureAll = async () => {
      const bytes = pngOf();
      const create = await measured((bindings) => createFile(slug, bytes, { as: owner, bindings }));
      const id = create.value.attachment.id;
      const part = await measured(async (bindings) => {
        const response = await call('PUT', `${P}/${slug}/attachments/${id}/parts/1`, bytes, {
          as: owner,
          bindings,
        });
        expect(response.status).toBe(200);
        return (await response.json()) as AttachmentPartDto;
      });
      const complete = await measured(async (bindings) => {
        const response = await call(
          'POST',
          `${P}/${slug}/attachments/${id}/complete`,
          { parts: [part.value] },
          { as: owner, bindings },
        );
        expect(response.status).toBe(200);
      });
      const link = await measured(async (bindings) => {
        const response = await call(
          'POST',
          `${P}/${slug}/items/${String(number)}/attachments`,
          { ids: [id] },
          { as: owner, bindings },
        );
        expect(response.status).toBe(200);
      });
      const quota = await measured(async (bindings) => {
        const response = await call(
          'POST',
          `${P}/${full.slug}/attachments`,
          { name: 'a', sizeBytes: 1, clientKey: `quota-${crypto.randomUUID().slice(0, 12)}` },
          { as: full.owner, bindings },
        );
        expect(response.status).toBe(409);
      });
      await setUsage(owner.account.id, { writes: 1_000_000 });
      const budget = await measured(async (bindings) => {
        const response = await call(
          'POST',
          `${P}/${slug}/attachments`,
          { name: 'a', sizeBytes: 1, clientKey: `budget-${crypto.randomUUID().slice(0, 12)}` },
          { as: owner, bindings },
        );
        expect(response.status).toBe(503);
      });
      await setUsage(owner.account.id, { writes: 0 });
      const limits = await measured(async (bindings) => {
        expect(
          (await call('GET', `${P}/${slug}/attachments/limits`, undefined, { as: owner, bindings })).status,
        ).toBe(200);
      });
      const personRead = await measured(async (bindings) => {
        const response = await call('GET', `${P}/${slug}/attachments/${sent.id}/content`, undefined, {
          as: owner,
          bindings,
        });
        expect(response.status).toBe(200);
        await response.arrayBuffer();
      });
      const jobRead = await measured(async (bindings) => {
        const response = await sendAsJob(
          job.runner,
          job.jobToken,
          'GET',
          `${P}/${slug}/attachments/${sent.id}/content`,
          undefined,
          { bindings, headers: { [RUNNER_PROXY_HEADER]: RUNNER_PROXY_STREAM } },
        );
        expect(response.status).toBe(200);
        await response.arrayBuffer();
      });
      const itemList = await measured(async (bindings) => {
        const response = await call('GET', `${P}/${slug}/items/${String(number)}/attachments`, undefined, {
          as: owner,
          bindings,
        });
        expect(response.status).toBe(200);
      });
      const chat = await measured(async (bindings) => {
        const response = await call('GET', `${P}/${slug}/chat`, undefined, { as: owner, bindings });
        expect(response.status).toBe(200);
      });
      const abandoned = await measured(async (bindings) => {
        // The file this round sent is the only one new since the last pass: judged, and kept.
        expect(await new AttachmentsRepo(bindings.DB).sweepAbandoned(AT, 200)).toEqual({
          abandoned: 0,
          examined: 1,
        });
      });
      const expired = await measured(async (bindings) => {
        await new AttachmentsRepo(bindings.DB).sweepExpired(AT, 200);
      });
      const drain = await measured(async (bindings) => {
        expect(await new AttachmentsRepo(bindings.DB).duePurges(20)).toHaveLength(20);
      });
      const entries = {
        drain,
        create,
        part,
        complete,
        link,
        quota,
        budget,
        limits,
        personRead,
        jobRead,
        itemList,
        chat,
        abandoned,
        expired,
      };
      return Object.fromEntries(Object.entries(entries).map(([name, value]) => [name, value.read]));
    };

    // One round first, so both measured rounds start from the same counters (the day's usage and the job's total
    // exist from then on): what differs between them is the history alone.
    await measureAll();
    const fresh = await measureAll();
    await seedHistory(owner.account.id, slug, HISTORY, 'deleted', 'D');
    await seedHistory(owner.account.id, slug, HISTORY / 3, 'ready', 'R');
    await seedHistory(full.owner.account.id, full.slug, HISTORY, 'deleted', 'E');
    // Sent files of the same project's other task, and of a chat message elsewhere.
    await seedHistory(owner.account.id, slug, HISTORY / 3, 'ready', 'T');
    await linkHistory('item_id', oldItemId, 'T');
    await seedHistory(full.owner.account.id, full.slug, HISTORY / 3, 'ready', 'C');
    await linkHistory('chat_message_id', oldMessageId, 'C');
    await catchUpExpiry();
    // A backlog R2 keeps refusing.
    await seedPurges(full.owner.account.id, HISTORY, 9, 'Q');
    const withHistory = await measureAll();
    console.info('attachment rows_read', JSON.stringify({ history: HISTORY * 4, fresh, withHistory }));
    // Each round leaves one more upload in the account's last hour, which the hourly count and bytes read (two rows,
    // bounded by `ATTACHMENT_UPLOADS_PER_HOUR`), and one more file on the item, which its list reads (the link route
    // answers the same list); the history adds nothing anywhere.
    const listGrowth = (withHistory['itemList'] ?? 0) - (fresh['itemList'] ?? 0);
    expect(withHistory).toEqual({
      ...fresh,
      create: (fresh['create'] ?? 0) + 2,
      link: (fresh['link'] ?? 0) + listGrowth,
      itemList: (fresh['itemList'] ?? 0) + listGrowth,
    });
    expect(listGrowth, 'one file more on the item, not the history').toBeLessThanOrEqual(5);
  });
});

/**
 * #1584 (threat model F20): what one expiry run may cost at most, and that a backlog costs a run no more. The holders
 * hold one file each, over both links' passes and both tasks' passes.
 */
describe('D1 rows per expiry run (#1584)', () => {
  const HOLDERS = 20;
  const FILES = 36;
  const AT = new Date('2028-06-01T03:00:00.000Z');

  /** `count` tasks closed on 2026-01-01, a second apart, each with one file sent before that. */
  async function seedDue(slug: string, accountId: string, count: number, tag: string) {
    const old = '2025-12-01T00:00:00.000Z';
    const prefix = ulidFloorOf(new Date(old)).slice(0, 10);
    const numbers = `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1)`;
    const base = tag === 'A' ? 1_000 : 5_000;
    await env.DB.batch([
      env.DB.prepare(
        `${numbers} INSERT INTO items (project_slug, number, kind, status, title, body, closed_at, closed_reason,
           created_by_kind, created_by, created_at, updated_at, version, source, rank)
         SELECT ?2, ?3 + i, 'chore', 'done', 'x', '',
           strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || CAST(?3 + i AS INTEGER) || ' seconds'), 'done', 'owner', 'o',
           ?4, ?4, 1, 'console', ?3 + i FROM n`,
      ).bind(count, slug, base, old),
      env.DB.prepare(
        `${numbers} INSERT INTO attachments (id, account_id, project_slug, name, size_bytes, media_type, kind, state,
           client_key, created_at, ready_at)
         SELECT ?2 || ?5 || printf('%015d', i), ?3, ?4, 'f', 1, 'image/png', 'image', 'ready', 'due-file-' || ?5 || i,
           ?6, ?6 FROM n`,
      ).bind(count, prefix, accountId, slug, tag, old),
      env.DB.prepare(
        `${numbers} INSERT INTO attachment_links (attachment_id, item_id, created_at)
         SELECT ?2 || ?5 || printf('%015d', i),
           (SELECT id FROM items WHERE project_slug = ?3 AND number = ?4 + i), ?6 FROM n`,
      ).bind(count, prefix, slug, base, tag, old),
    ]);
  }

  it('stays within its bound on a full run, whatever the backlog, and reads nothing on an hour with none', async () => {
    const { owner, slug } = await seedFileOwner();
    const repo = new AttachmentsRepo(env.DB);
    while ((await repo.sweepExpired(AT, 200)).holders > 0) {
      /* what other cases left */
    }
    const run = (options: { onlyBehind?: boolean } = {}) =>
      measured((bindings) =>
        new AttachmentsRepo(bindings.DB).sweepExpired(AT, HOLDERS, { files: FILES, ...options }),
      );
    const quietHour = await run({ onlyBehind: true });
    expect({ rows: quietHour.rows, read: quietHour.read }).toEqual({ rows: 0, read: 0 });

    await seedDue(slug, owner.account.id, 60, 'A');
    const small = await run();
    expect(small.value.expired).toBeGreaterThan(0);
    expect(small.value.expired).toBeLessThanOrEqual(FILES);
    expect(small.value.behind).toBe(6);
    await seedDue(slug, owner.account.id, 1_500, 'B');
    const large = await run({ onlyBehind: true });
    expect(large.value.expired).toBeLessThanOrEqual(FILES);
    expect(large.value.behind).toBe(6);
    console.info(
      'attachment expiry rows',
      JSON.stringify({
        small: { rows: small.rows, read: small.read },
        large: { rows: large.rows, read: large.read },
      }),
    );
    for (const { value, rows, read } of [small, large]) {
      // ADR 0016 "Limits": 4 written rows per file and 2 per pass; 20 read per holder of one file.
      expect(rows).toBeLessThanOrEqual(value.expired * 4 + 6 * 2);
      expect(read).toBeLessThanOrEqual(6 * HOLDERS * 20);
    }
    const [purge] = await repo.duePurges(1);
    const drained = await measured((bindings) => new AttachmentsRepo(bindings.DB).purgeDone(purge?.id ?? 0));
    console.info('attachment purge rows', JSON.stringify({ rows: drained.rows, read: drained.read }));
    expect(drained.rows).toBeGreaterThan(0);
    expect(drained.rows).toBeLessThanOrEqual(3);
    let runs = 0;
    while ((await repo.sweepExpired(AT, 200, { onlyBehind: true })).behind > 0) {
      runs += 1;
      expect(runs).toBeLessThan(50);
    }
  });
});
