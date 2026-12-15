import { sha256Hex } from '@worker/core';

export type OwnWriteKind = 'answer' | 'chat' | 'pause' | 'resume' | 'request';

/** A comment the console wrote with the owner's token (`own_writes`, migration 0007). */
export interface OwnWrite {
  readonly commentId: number;
  readonly repo: string;
  readonly issueNumber: number;
  readonly kind: OwnWriteKind;
  readonly bodyHash: string | null;
  readonly url: string;
  /** ISO 8601 UTC on the Worker's clock: the replay window compares it with that clock, never with GitHub's. */
  readonly createdAt: string;
  /**
   * #1323 (migration 0065): the revision of the owner questions an answer on an option card bound to; absent or
   * `null` for every other write.
   */
  readonly revision?: string | null;
}

/**
 * The key of a comment body on an issue: an answer's claim holds it, and so does a team command's in-flight mark
 * (#1131), so the hooks Worker can tell the console's comment before its comment id is recorded. Its own `content`
 * namespace keeps it apart from a team command's replay key in the same table. Line ends and trailing whitespace are
 * normalised: GitHub may hand a body back with CRLF or trimmed, and the match must survive either.
 */
export async function ownWriteContentHash(repo: string, issueNumber: number, body: string): Promise<string> {
  const normalised = body.replaceAll('\r\n', '\n').trimEnd();
  return sha256Hex(`content\n${repo}\n${String(issueNumber)}\n${normalised}`);
}

/** A delivered comment, as the hooks Worker matches it against the console's own writes. */
export interface DeliveredComment {
  readonly commentId: number;
  /** `owner/name` as registered. */
  readonly repo: string;
  readonly issueNumber: number;
  readonly body: string;
}

interface OwnWriteRow {
  comment_id: number;
  repo: string;
  issue_number: number;
  kind: OwnWriteKind;
  body_hash: string | null;
  url: string;
  created_at: string;
  revision: string | null;
}

function toOwnWrite(row: OwnWriteRow): OwnWrite {
  return {
    commentId: row.comment_id,
    repo: row.repo,
    issueNumber: row.issue_number,
    kind: row.kind,
    bodyHash: row.body_hash,
    url: row.url,
    createdAt: row.created_at,
    revision: row.revision,
  };
}

const COLUMNS = 'comment_id, repo, issue_number, kind, body_hash, url, created_at, revision';

/**
 * The console's own writes (#10, #12). `record` after GitHub accepted a comment; `findRecentByHash` answers a
 * repeat of the same body; `claim`/`release` make sure two requests with the same body never post together.
 */
export class OwnWritesRepo {
  constructor(private readonly db: D1Database) {}

  async record(write: OwnWrite): Promise<void> {
    await this.db
      .prepare(`INSERT INTO own_writes (${COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`)
      .bind(
        write.commentId,
        write.repo,
        write.issueNumber,
        write.kind,
        write.bodyHash,
        write.url,
        write.createdAt,
        write.revision ?? null,
      )
      .run();
  }

  /** The latest write of this body on this issue created after `since` (ISO 8601 UTC), or `null`. */
  async findRecentByHash(
    repo: string,
    issueNumber: number,
    bodyHash: string,
    since: string,
  ): Promise<OwnWrite | null> {
    const row = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM own_writes
         WHERE repo = ?1 AND issue_number = ?2 AND created_at > ?3 AND body_hash = ?4
         ORDER BY created_at DESC LIMIT 1`,
      )
      .bind(repo, issueNumber, since, bodyHash)
      .first<OwnWriteRow>();
    return row === null ? null : toOwnWrite(row);
  }

  /**
   * The first answer the console wrote on this issue bound to `revision` (#1323): an option card's questions are
   * answered once per revision, whenever that was. Seeks `own_writes_revision` (migration 0065).
   */
  async findByRevision(repo: string, issueNumber: number, revision: string): Promise<OwnWrite | null> {
    const row = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM own_writes
         WHERE repo = ?1 AND issue_number = ?2 AND revision = ?3 AND kind = 'answer'
         ORDER BY created_at LIMIT 1`,
      )
      .bind(repo, issueNumber, revision)
      .first<OwnWriteRow>();
    return row === null ? null : toOwnWrite(row);
  }

  /**
   * The answer the console wrote as comment `commentId` (#1327 S4): what admits a `decision`-form comment into the
   * log on import. Comment ids are global on GitHub, so the id alone names the write.
   */
  async answerOf(commentId: number): Promise<OwnWrite | null> {
    const row = await this.db
      .prepare(`SELECT ${COLUMNS} FROM own_writes WHERE comment_id = ?1 AND kind = 'answer'`)
      .bind(commentId)
      .first<OwnWriteRow>();
    return row === null ? null : toOwnWrite(row);
  }

  /**
   * Whether the console wrote this comment (#12's own-write filter; GitHub comment ids are global), or is writing it
   * right now (#1131): the record lands only after GitHub answered the POST, so a delivery can come first, and an
   * unexpired claim on the comment's issue and body says it is ours. One statement, so a claim released for its
   * record in between is never missed.
   */
  async isOwnComment(comment: DeliveredComment, nowMs: number): Promise<boolean> {
    const contentHash = await ownWriteContentHash(comment.repo, comment.issueNumber, comment.body);
    const row = await this.db
      .prepare(
        `SELECT EXISTS (SELECT 1 FROM own_writes WHERE comment_id = ?1)
           OR EXISTS (SELECT 1 FROM own_write_claims WHERE body_hash = ?2 AND expires_at > ?3) AS own`,
      )
      .bind(comment.commentId, contentHash, nowMs)
      .first<{ own: number }>();
    return row?.own === 1;
  }

  /**
   * Marks a comment about to be posted whose replay key is not its body (a team command): what `isOwnComment` matches
   * until `release(contentHash)`, or until `holdMs` passes when GitHub may have written it.
   */
  async markInFlight(contentHash: string, nowMs: number, holdMs: number): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO own_write_claims (body_hash, expires_at) VALUES (?1, ?2)
         ON CONFLICT (body_hash) DO UPDATE SET expires_at = max(expires_at, excluded.expires_at)`,
      )
      .bind(contentHash, nowMs + holdMs)
      .run();
  }

  /** Takes the in-flight claim on `bodyHash` unless another request holds one that has not expired. */
  async claim(bodyHash: string, nowMs: number, holdMs: number): Promise<boolean> {
    const result = await this.db
      .prepare(
        `INSERT INTO own_write_claims (body_hash, expires_at) VALUES (?1, ?2)
         ON CONFLICT (body_hash) DO UPDATE SET expires_at = excluded.expires_at
         WHERE own_write_claims.expires_at <= ?3`,
      )
      .bind(bodyHash, nowMs + holdMs, nowMs)
      .run();
    return result.meta.changes === 1;
  }

  async release(bodyHash: string): Promise<void> {
    await this.db.prepare('DELETE FROM own_write_claims WHERE body_hash = ?1').bind(bodyHash).run();
  }
}
