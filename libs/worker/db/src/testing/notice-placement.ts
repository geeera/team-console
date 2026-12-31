/**
 * #1553 slice 5a (S1): a D1 binding for specs that runs every batch as it is or without its chat-notice statements,
 * and keeps each batch's `meta.changes` per host statement, so a spec can show that a notice changes no host
 * statement's outcome. It reads only the SQL text the caller prepared, never D1's internals.
 */

const NOTICE_WRITE = /\b(INSERT INTO|UPDATE) chat_notices\b/;

export interface NoticePlacementDb {
  readonly db: D1Database;
  /** Per batch the request ran, `meta.changes` of each statement that is not a notice, in order. */
  readonly hostChanges: () => number[][];
  /** How many notice statements the batches carried (dropped ones included). */
  readonly noticeStatements: () => number;
}

interface Wrapped {
  readonly real: D1PreparedStatement;
  readonly isNotice: boolean;
}

export function noticePlacementDb(
  real: D1Database,
  { dropNotices }: { readonly dropNotices: boolean },
): NoticePlacementDb {
  const batches: number[][] = [];
  let notices = 0;
  const wrap = (statement: D1PreparedStatement, isNotice: boolean): D1PreparedStatement => {
    const wrapped = {
      real: statement,
      isNotice,
      bind: (...values: unknown[]) => wrap(statement.bind(...values), isNotice),
      run: () => statement.run(),
      all: () => statement.all(),
      first: (column?: string) => (column === undefined ? statement.first() : statement.first(column)),
      raw: (options?: { columnNames?: boolean }) => statement.raw(options as { columnNames: true }),
    };
    return wrapped as unknown as D1PreparedStatement;
  };
  const db = {
    prepare: (sql: string) => wrap(real.prepare(sql), NOTICE_WRITE.test(sql)),
    batch: async (statements: D1PreparedStatement[]) => {
      const parts = statements.map((statement) => statement as unknown as Wrapped);
      notices += parts.filter((part) => part.isNotice).length;
      const kept = dropNotices ? parts.filter((part) => !part.isNotice) : parts;
      const results = await real.batch(kept.map((part) => part.real));
      batches.push(
        kept.flatMap((part, index) => (part.isNotice ? [] : [results[index]?.meta.changes ?? -1])),
      );
      return results;
    },
    exec: (sql: string) => real.exec(sql),
    withSession: () => {
      throw new Error('the placement binding has no sessions');
    },
    dump: () => real.dump(),
  };
  return {
    db: db as unknown as D1Database,
    hostChanges: () => batches.map((batch) => [...batch]),
    noticeStatements: () => notices,
  };
}
