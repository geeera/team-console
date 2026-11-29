import { ACCOUNT_NOTICE_PUSH_PER_WINDOW, ACCOUNT_NOTICE_PUSH_WINDOW_MS } from '@shared/contracts';

/**
 * The spam cap of account notice pushes (#793 slice 3, migration 0051; security pass "Abuse and spam limits",
 * decision 6a). The only reader and writer of `account_push_sends`: one counter row per account, claimed in one
 * statement, so two notices written in the same instant never both slip under the cap. The notice row itself is never
 * held back by this: a claim decides only whether its push goes out now or is folded into a later digest.
 */

export interface PushCapRule {
  /** Pushes admitted per window. */
  readonly perWindow: number;
  /** The window's length in milliseconds, from its first push. */
  readonly windowMs: number;
}

export const DEFAULT_PUSH_CAP: PushCapRule = {
  perWindow: ACCOUNT_NOTICE_PUSH_PER_WINDOW,
  windowMs: ACCOUNT_NOTICE_PUSH_WINDOW_MS,
};

export interface PushCapClaim {
  /** Whether this push is inside the window's cap; `false` counts it towards the window's digest. */
  readonly admitted: boolean;
  /** Pushes asked for in the window so far, this one included. */
  readonly attempts: number;
}

/** One digest the sweep took: how many notices of the account were pushed as none and are owed one summary. */
export interface PushDigestDue {
  readonly accountId: string;
  readonly count: number;
}

function checkRule(rule: PushCapRule): void {
  if (!Number.isInteger(rule.perWindow) || rule.perWindow < 1) {
    throw new Error(`pushes per window must be a positive integer: ${String(rule.perWindow)}`);
  }
  if (!Number.isInteger(rule.windowMs) || rule.windowMs < 1) {
    throw new Error(`the window must be a positive number of milliseconds: ${String(rule.windowMs)}`);
  }
}

function checkNow(nowMs: number): void {
  if (!Number.isInteger(nowMs) || nowMs < 0) {
    throw new Error(`now must be epoch milliseconds: ${String(nowMs)}`);
  }
}

export class AccountPushSendsRepo {
  constructor(private readonly db: D1Database) {}

  /**
   * Counts one push of the account at `nowMs` and says whether it is inside the cap. One UPSERT: a row whose window
   * has closed (an hour old) opens a new one, parking the closed window's overflow in `pending` for the sweep's digest;
   * an open window counts one more attempt. Admitted while the count is at most `perWindow`.
   */
  async claim(accountId: string, nowMs: number, rule: PushCapRule = DEFAULT_PUSH_CAP): Promise<PushCapClaim> {
    checkRule(rule);
    checkNow(nowMs);
    const row = await this.db
      .prepare(
        `INSERT INTO account_push_sends (account_id, window_start, attempts, pending) VALUES (?1, ?2, 1, 0)
         ON CONFLICT (account_id) DO UPDATE SET
           pending = CASE WHEN account_push_sends.window_start <= ?2 - ?3
                          THEN account_push_sends.pending + max(account_push_sends.attempts - ?4, 0)
                          ELSE account_push_sends.pending END,
           attempts = CASE WHEN account_push_sends.window_start <= ?2 - ?3 THEN 1 ELSE account_push_sends.attempts + 1 END,
           window_start = CASE WHEN account_push_sends.window_start <= ?2 - ?3 THEN ?2 ELSE account_push_sends.window_start END
         RETURNING attempts`,
      )
      .bind(accountId, nowMs, rule.windowMs, rule.perWindow)
      .first<{ attempts: number }>();
    if (row === null) {
      throw new Error('the push cap claim wrote no row');
    }
    return { admitted: row.attempts <= rule.perWindow, attempts: row.attempts };
  }

  /** Whether `takeDigests` would answer anything at `nowMs`: a read, so a sweep with nothing to send touches no row. */
  async hasDigestsDue(nowMs: number, rule: PushCapRule = DEFAULT_PUSH_CAP): Promise<boolean> {
    checkRule(rule);
    checkNow(nowMs);
    const row = await this.db
      .prepare(
        `SELECT 1 AS due FROM account_push_sends
         WHERE pending > 0 OR (window_start <= ?1 - ?2 AND attempts > ?3) LIMIT 1`,
      )
      .bind(nowMs, rule.windowMs, rule.perWindow)
      .first<{ due: number }>();
    return row !== null;
  }

  /**
   * The digests owed at `nowMs`, at most `limit` accounts, oldest window first: a parked overflow, or the overflow of
   * a window that has closed without a new push opening the next one. Both are folded into one count per account and
   * cleared in the same transaction as they are read, so one sweep sends each digest once and a sweep that runs twice
   * finds nothing the second time. A closed window's `attempts` goes to 0: the next claim opens a new window anyway.
   */
  async takeDigests(
    nowMs: number,
    limit: number,
    rule: PushCapRule = DEFAULT_PUSH_CAP,
  ): Promise<PushDigestDue[]> {
    checkRule(rule);
    checkNow(nowMs);
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error(`limit must be a positive integer: ${String(limit)}`);
    }
    const closed = `window_start <= ?1 - ?2`;
    const overflow = `max(attempts - ?3, 0)`;
    const due = `SELECT account_id FROM account_push_sends
                 WHERE pending > 0 OR (${closed} AND attempts > ?3)
                 ORDER BY window_start, account_id LIMIT ?4`;
    const [read] = await this.db.batch<{ account_id: string; count: number }>([
      this.db
        .prepare(
          `SELECT account_id, pending + CASE WHEN ${closed} THEN ${overflow} ELSE 0 END AS count
           FROM account_push_sends WHERE account_id IN (${due}) ORDER BY window_start, account_id`,
        )
        .bind(nowMs, rule.windowMs, rule.perWindow, limit),
      this.db
        .prepare(
          `UPDATE account_push_sends
           SET pending = 0, attempts = CASE WHEN ${closed} THEN 0 ELSE attempts END
           WHERE account_id IN (${due})`,
        )
        .bind(nowMs, rule.windowMs, rule.perWindow, limit),
    ]);
    return (read?.results ?? [])
      .filter((row) => row.count > 0)
      .map((row) => ({ accountId: row.account_id, count: row.count }));
  }
}
