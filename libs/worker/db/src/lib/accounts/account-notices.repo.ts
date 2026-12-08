import {
  ACCOUNT_NOTICE_RETENTION_DAYS,
  ACCOUNT_NOTICES_LIST_MAX,
  isAccountNoticeDedupeKey,
  isAccountNoticePayload,
  type AccountNoticeKind,
  type AccountNoticePayload,
} from '@shared/contracts';

/**
 * Per-account owner notices (#793, migration 0050; architect note "Data model", security pass). The only reader and
 * writer of `account_notices` and `account_notice_reads`. A notice names its account and nothing about who should see
 * it: recipients are derived in SQL here, from `account_members` at read time (`recipientSql`), never stored and never
 * taken from a client. The row is append-only; the one client write is a per-user read mark.
 */

/** One notice to write; `id` is a fresh ULID of the caller's, `at` the ISO 8601 UTC time of the event it tells of. */
export interface NewAccountNotice {
  readonly id: string;
  readonly accountId: string;
  readonly kind: AccountNoticeKind;
  readonly dedupeKey: string;
  readonly payload: AccountNoticePayload;
  readonly at: string;
}

/** A notice as one recipient sees it: `readAt` is that user's mark, `null` while unread. */
export interface AccountNoticeRecord {
  readonly id: string;
  readonly accountId: string;
  readonly kind: AccountNoticeKind;
  readonly dedupeKey: string;
  readonly payload: AccountNoticePayload;
  readonly createdAt: string;
  readonly readAt: string | null;
}

/** Who is reading: the user from the session and the account from the session's scope, never from a body or a path. */
export interface NoticeRecipient {
  readonly accountId: string;
  readonly userId: string;
}

export type MarkReadOutcome =
  | 'read'
  /** Already marked by this user: nothing written. */
  | 'already-read'
  /** No such notice for this recipient (another account, not an owner, joined after it): the same as none. */
  | 'not-found';

/** Thrown for a payload or dedupe key that is not of the fixed shape: a caller bug, caught before D1's CHECK is. */
export class InvalidAccountNoticeError extends Error {
  constructor(what: 'payload' | 'dedupe-key') {
    super(`account notice ${what} is not of the fixed shape`);
    this.name = 'InvalidAccountNoticeError';
  }
}

// The list cap is the contract's (`@shared/contracts`), so the console knows it too; re-exported for the Workers.
export { ACCOUNT_NOTICES_LIST_MAX };

interface NoticeRow {
  id: string;
  account_id: string;
  kind: AccountNoticeKind;
  dedupe_key: string;
  payload: string;
  created_at: string;
  read_at: string | null;
}

/**
 * The recipient rule (security pass "Who may receive it"): an owner of the account aliased `n`'s account at this
 * moment, whose membership started before the notice. A demoted owner drops out, a member never qualifies, an owner who
 * joined later does not see history. The 0050 trigger `account_notice_reads_by_recipient` holds the same rule.
 */
function recipientSql(userParam: string): string {
  return `EXISTS (
    SELECT 1 FROM account_members m
    WHERE m.account_id = n.account_id AND m.user_id = ${userParam} AND m.role = 'owner'
      AND julianday(m.joined_at) <= julianday(n.created_at)
  )`;
}

/** A row whose payload is not of the fixed shape: the column is CHECKed, so this is a broken database, not input. */
export class CorruptAccountNoticeError extends Error {
  constructor(id: string) {
    super(`account notice ${id} holds a payload outside its fixed shape`);
    this.name = 'CorruptAccountNoticeError';
  }
}

function payloadOf(row: NoticeRow): AccountNoticePayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.payload);
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) {
      throw error;
    }
    throw new CorruptAccountNoticeError(row.id);
  }
  if (!isAccountNoticePayload(row.kind, parsed)) {
    throw new CorruptAccountNoticeError(row.id);
  }
  return parsed;
}

function toRecord(row: NoticeRow): AccountNoticeRecord {
  return {
    id: row.id,
    accountId: row.account_id,
    kind: row.kind,
    dedupeKey: row.dedupe_key,
    payload: payloadOf(row),
    createdAt: row.created_at,
    readAt: row.read_at,
  };
}

/**
 * The INSERT of a notice, for the caller's own D1 batch (slice 3 of #793 puts it beside its `auditEventStatement`, so
 * the audit row and the notice land together or not at all). `WHERE NOT EXISTS` on `(account_id, dedupe_key)` instead
 * of `ON CONFLICT DO NOTHING`, which the 0050 `*_never_replaced` guard would abort: the statement's `meta.changes` is
 * 1 for a new notice and 0 for a replay, which is what decides whether a push follows.
 */
export function accountNoticeStatement(db: D1Database, notice: NewAccountNotice): D1PreparedStatement {
  if (!isAccountNoticePayload(notice.kind, notice.payload)) {
    throw new InvalidAccountNoticeError('payload');
  }
  if (!isAccountNoticeDedupeKey(notice.dedupeKey)) {
    throw new InvalidAccountNoticeError('dedupe-key');
  }
  return db
    .prepare(
      `INSERT INTO account_notices (id, account_id, kind, dedupe_key, payload, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6
       WHERE NOT EXISTS (SELECT 1 FROM account_notices WHERE account_id = ?2 AND dedupe_key = ?4)`,
    )
    .bind(
      notice.id,
      notice.accountId,
      notice.kind,
      notice.dedupeKey,
      JSON.stringify(notice.payload),
      notice.at,
    );
}

export class AccountNoticesRepo {
  constructor(private readonly db: D1Database) {}

  /** Writes the notice unless one with its dedupe key exists in the account; the new id, or `null` for a replay. */
  async insertIfAbsent(notice: NewAccountNotice): Promise<string | null> {
    const result = await accountNoticeStatement(this.db, notice).run();
    return result.meta.changes === 1 ? notice.id : null;
  }

  /**
   * Whether a notice with this id is stored: how a trigger learns, after a D1 batch that reported an error, whether
   * the batch committed all the same (#793 slice 4 follow-up: never a second audit row for one event). By the fresh
   * id, never by the dedupe key: an older notice with the same key says nothing about this batch.
   */
  async exists(id: string): Promise<boolean> {
    const row = await this.db
      .prepare(`SELECT 1 AS found FROM account_notices WHERE id = ?1`)
      .bind(id)
      .first<{ found: number }>();
    return row !== null;
  }

  /** The recipient's notices of the account, unread first, then newest first; at most `limit` (1–100). */
  async listFor(
    recipient: NoticeRecipient,
    limit: number = ACCOUNT_NOTICES_LIST_MAX,
  ): Promise<AccountNoticeRecord[]> {
    const size = Math.min(Math.max(Math.trunc(limit), 1), ACCOUNT_NOTICES_LIST_MAX);
    const { results } = await this.db
      .prepare(
        `SELECT n.id, n.account_id, n.kind, n.dedupe_key, n.payload, n.created_at, r.read_at
         FROM account_notices n
         LEFT JOIN account_notice_reads r ON r.notice_id = n.id AND r.user_id = ?2
         WHERE n.account_id = ?1 AND ${recipientSql('?2')}
         ORDER BY (r.read_at IS NULL) DESC, n.created_at DESC, n.id DESC
         LIMIT ?3`,
      )
      .bind(recipient.accountId, recipient.userId, size)
      .all<NoticeRow>();
    return results.map(toRecord);
  }

  /** One notice as the recipient sees it; a foreign or unseen id is `null`, the same as none. */
  async findFor(recipient: NoticeRecipient, id: string): Promise<AccountNoticeRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT n.id, n.account_id, n.kind, n.dedupe_key, n.payload, n.created_at, r.read_at
         FROM account_notices n
         LEFT JOIN account_notice_reads r ON r.notice_id = n.id AND r.user_id = ?2
         WHERE n.id = ?3 AND n.account_id = ?1 AND ${recipientSql('?2')}`,
      )
      .bind(recipient.accountId, recipient.userId, id)
      .first<NoticeRow>();
    return row === null ? null : toRecord(row);
  }

  /**
   * Who the notice is pushed to (#793 slice 3): the same recipient rule as the reads, judged against the notice's
   * own account and time, so the push never reaches a device the list would not show the notice on. Never from a
   * client-supplied list. An unknown id is nobody.
   */
  async recipientsOf(noticeId: string): Promise<string[]> {
    const { results } = await this.db
      .prepare(
        `SELECT m.user_id FROM account_notices n
         JOIN account_members m ON m.account_id = n.account_id
         WHERE n.id = ?1 AND m.role = 'owner' AND julianday(m.joined_at) <= julianday(n.created_at)
         ORDER BY m.joined_at, m.user_id`,
      )
      .bind(noticeId)
      .all<{ user_id: string }>();
    return results.map((row) => row.user_id);
  }

  async unreadCountFor(recipient: NoticeRecipient): Promise<number> {
    const row = await this.db
      .prepare(
        `SELECT COUNT(*) AS unread FROM account_notices n
         WHERE n.account_id = ?1 AND ${recipientSql('?2')}
           AND NOT EXISTS (SELECT 1 FROM account_notice_reads r WHERE r.notice_id = n.id AND r.user_id = ?2)`,
      )
      .bind(recipient.accountId, recipient.userId)
      .first<{ unread: number }>();
    return row?.unread ?? 0;
  }

  /**
   * Marks one notice read for the recipient. One INSERT that requires the notice to be theirs (account, owner role,
   * joined before it) and unmarked; only when it wrote nothing is the notice looked up to tell a replay from a foreign
   * id.
   */
  async markRead(recipient: NoticeRecipient, id: string, at: string): Promise<MarkReadOutcome> {
    const result = await this.db
      .prepare(
        `INSERT INTO account_notice_reads (notice_id, user_id, read_at)
         SELECT n.id, ?2, ?4 FROM account_notices n
         WHERE n.id = ?3 AND n.account_id = ?1 AND ${recipientSql('?2')}
           AND NOT EXISTS (SELECT 1 FROM account_notice_reads r WHERE r.notice_id = n.id AND r.user_id = ?2)`,
      )
      .bind(recipient.accountId, recipient.userId, id, at)
      .run();
    if (result.meta.changes === 1) {
      return 'read';
    }
    const notice = await this.findFor(recipient, id);
    return notice === null ? 'not-found' : 'already-read';
  }

  /** Marks every unread notice of the recipient's account read; returns how many were marked. */
  async markAllRead(recipient: NoticeRecipient, at: string): Promise<number> {
    const result = await this.db
      .prepare(
        `INSERT INTO account_notice_reads (notice_id, user_id, read_at)
         SELECT n.id, ?2, ?3 FROM account_notices n
         WHERE n.account_id = ?1 AND ${recipientSql('?2')}
           AND NOT EXISTS (SELECT 1 FROM account_notice_reads r WHERE r.notice_id = n.id AND r.user_id = ?2)`,
      )
      .bind(recipient.accountId, recipient.userId, at)
      .run();
    return result.meta.changes;
  }

  /**
   * Retention (architect note): notices older than `retentionDays` before `now` go, oldest first, at most `limit` per
   * call so one sweep's statement stays bounded; their read marks go with them (the 0050 trigger). Account-wide on
   * purpose: this is the server's sweep, not a client's delete.
   */
  async prune(
    now: string,
    limit: number,
    retentionDays: number = ACCOUNT_NOTICE_RETENTION_DAYS,
  ): Promise<number> {
    if (!Number.isInteger(limit) || limit < 1 || !Number.isInteger(retentionDays) || retentionDays < 1) {
      throw new Error(
        `prune limit and retention must be positive integers: ${String(limit)}, ${String(retentionDays)}`,
      );
    }
    // `RETURNING`, not `meta.changes`: D1 counts the read marks the 0050 trigger deletes along with the notices.
    const { results } = await this.db
      .prepare(
        `DELETE FROM account_notices WHERE id IN (
           SELECT id FROM account_notices
           WHERE julianday(created_at) < julianday(?1, '-' || ?2 || ' days')
           ORDER BY created_at, id LIMIT ?3
         ) RETURNING id`,
      )
      .bind(now, retentionDays, limit)
      .all<{ id: string }>();
    return results.length;
  }
}
