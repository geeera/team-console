import { env } from 'cloudflare:test';
import { RUNNER_PROXY_HEADER, RUNNER_PROXY_STREAM, type AttachmentPartDto } from '@shared/contracts';
import type { ApiEnv } from '../env';
import {
  P,
  call,
  claimJobOf,
  createFile,
  pngOf,
  resetFileCounters,
  seedFileOwner,
} from '../testing/attachment-kit';
import { cancelJobsInFlight, sendAsJob } from '../testing/runner-kit';

// #1555 (ADR 0016 "Limits", threat model F20): the daily budgets are sized by D1's 100,000 rows written a day, on the
// estimate of about 5 written rows per counted write over a small file's upload (its row and indexes, the counter,
// the link) and at most 2 per read. This measures D1's own `rows_written` per route and fails above the estimate, so
// the caps are cut rather than this test loosened.

/** A D1 binding that adds up `meta.rows_written` of every statement the request runs. */
function meteredDb(real: D1Database): { db: D1Database; taken: () => number } {
  let rows = 0;
  const count = (meta: D1Meta | undefined): void => {
    rows += meta?.rows_written ?? 0;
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
  return { db: db as unknown as D1Database, taken: () => rows };
}

async function measured<T>(step: (bindings: ApiEnv) => Promise<T>): Promise<{ value: T; rows: number }> {
  const meter = meteredDb((env as ApiEnv).DB);
  const value = await step({ ...(env as ApiEnv), DB: meter.db });
  return { value, rows: meter.taken() };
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
