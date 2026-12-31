import { env } from 'cloudflare:test';
import type { ApiEnv } from '../env';

// D1's own `rows_written` and `rows_read` per request (#1555 F20, #1553 slice 5a): the cost specs measure a route
// through this binding and fail above their estimate, so a cap is cut rather than a test loosened.

/** A D1 binding that adds up `meta.rows_written` and `meta.rows_read` of every statement the request runs. */
export function meteredDb(real: D1Database): { db: D1Database; taken: () => number; read: () => number } {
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

export async function measured<T>(
  step: (bindings: ApiEnv) => Promise<T>,
): Promise<{ value: T; rows: number; read: number }> {
  const meter = meteredDb((env as ApiEnv).DB);
  const value = await step({ ...(env as ApiEnv), DB: meter.db });
  return { value, rows: meter.taken(), read: meter.read() };
}

