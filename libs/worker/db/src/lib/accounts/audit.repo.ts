import { redact } from '@worker/core';
import {
  AUDIT_DETAILS_MAX_BYTES,
  AUDIT_PAGE_MAX,
  type AuditActorKind,
  type AuditEventKind,
} from '@shared/contracts';

/** One audit row to write (ADR 0008 decision 5). Who acted is derived by the server, never taken from a body. */
export interface NewAuditEvent {
  /** `null` only for operator and system events outside an account (the table CHECKs it). */
  readonly accountId: string | null;
  readonly at: string;
  readonly actorKind: AuditActorKind;
  readonly actor: string;
  readonly kind: AuditEventKind;
  readonly target: string | null;
  readonly details?: Readonly<Record<string, unknown>>;
  /** ISO 3166-1 alpha-2 from `CF-IPCountry`, when there is one. */
  readonly ipCountry?: string | null;
}

export interface AuditEventRecord {
  readonly id: number;
  readonly accountId: string | null;
  readonly at: string;
  readonly actorKind: AuditActorKind;
  readonly actor: string;
  readonly kind: AuditEventKind;
  readonly target: string | null;
  readonly details: Readonly<Record<string, unknown>>;
  readonly ipCountry: string | null;
}

export interface AuditPage {
  readonly events: readonly AuditEventRecord[];
  /** Pass as `before` for the next (older) page; `null` at the end. */
  readonly nextCursor: number | null;
}

interface AuditEventRow {
  id: number;
  account_id: string | null;
  at: string;
  actor_kind: AuditActorKind;
  actor: string;
  kind: AuditEventKind;
  target: string | null;
  details: string;
  ip_country: string | null;
}

/** Thrown for details that stay over the column's bound after redaction: a caller bug, never truncated silently. */
export class AuditDetailsTooLargeError extends Error {
  constructor(bytes: number) {
    super(`audit details are ${bytes} bytes, more than ${AUDIT_DETAILS_MAX_BYTES}`);
    this.name = 'AuditDetailsTooLargeError';
  }
}

const COUNTRY = /^[A-Z]{2}$/;
const REDACTED = '[redacted]';
/**
 * Keys whose values are credentials whatever they look like. The value patterns know prefixed formats only (`ghs_`,
 * `tcj_`, `sk-ant-`, JWTs, PEM), but invite tokens and session ids are bare random strings, and an append-only row
 * can never be cleaned later. Over-matching (`errorCode`) costs a display value, never a secret.
 */
const SECRET_KEY = /token|secret|password|passphrase|credential|cookie|session|code|key$/i;
/** As deep as `redact` goes; deeper values are cut by it anyway. */
const MAX_DEPTH = 6;

/**
 * `details` holds ids and enums (#474 security re-check): credential-like keys are masked here, every string value
 * by `redact` below — the one pattern list in its loose mode, one pass (#488 review) — because an append-only row
 * can never be scrubbed.
 */
function withoutSecretKeys(value: unknown, depth: number): unknown {
  if (value === null || typeof value !== 'object' || depth >= MAX_DEPTH) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => withoutSecretKeys(item, depth + 1));
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => [
      key,
      SECRET_KEY.test(key) ? REDACTED : withoutSecretKeys(field, depth + 1),
    ]),
  );
}

/**
 * The redacted, bounded JSON of `details`: a credential that slipped into it, by key or by format, never lands in D1.
 * The bound is UTF-8 bytes, as the column's CHECK counts them.
 */
export function auditDetailsJson(details: Readonly<Record<string, unknown>> | undefined): string {
  const json = JSON.stringify(redact(withoutSecretKeys(details ?? {}, 0)));
  const bytes = new TextEncoder().encode(json).length;
  if (bytes > AUDIT_DETAILS_MAX_BYTES) {
    throw new AuditDetailsTooLargeError(bytes);
  }
  return json;
}

/**
 * A condition on the audit row, judged inside the action's batch after the action's own statements (#492): a subquery
 * the row is written only if it `EXISTS`, so an action whose guarded write took no effect leaves no audit row. Its
 * placeholders are plain `?`; SQLite numbers them after the row's own `?1`–`?8`.
 */
export interface AuditCondition {
  readonly exists: string;
  readonly params: readonly (string | number | null)[];
}

/**
 * Writes the audit row only when the statement just before it in the batch changed a row (#492). `changes()` still
 * holds that statement's count here, because the audit INSERT has not finished when its WHERE is evaluated; it counts
 * the statement's own rows, never a trigger's. Module-private (#522): `auditedWrite` is the only way to use it, so the
 * audit row always sits directly after its write.
 */
const WROTE_PREVIOUS_STATEMENT: AuditCondition = {
  exists: 'SELECT 1 WHERE changes() > 0',
  params: [],
};

/**
 * A WHERE term for a statement placed directly after an `auditedWrite` pair (#533): true only when the audit row was
 * written, that is when the write itself took effect, so a side effect riding in the same batch (a job cancel) is
 * skipped for a write that lost a race or changed nothing. Only the first statement after the pair may use it.
 */
export const AUDITED_WRITE_HAPPENED_SQL = 'changes() > 0';

/**
 * A conditional write and its audit row, adjacent and in that order, for the action's batch (#522): the row is written
 * only when `write` itself changed a row. Spread the pair into the batch as it is: a statement put between the two
 * would become the one `changes()` reads.
 */
export function auditedWrite(
  db: D1Database,
  write: D1PreparedStatement,
  audit: NewAuditEvent,
): readonly [D1PreparedStatement, D1PreparedStatement] {
  return [write, auditEventStatement(db, audit, WROTE_PREVIOUS_STATEMENT)];
}

/**
 * `auditedWrite` with several rows (#1131: an owner's act and the system's outcome of it): each row is written only
 * when the one before it was, so all of them only when `write` changed a row. Spread as it is, like the pair.
 */
export function auditedWriteAll(
  db: D1Database,
  write: D1PreparedStatement,
  audits: readonly [NewAuditEvent, ...NewAuditEvent[]],
): readonly D1PreparedStatement[] {
  return [write, ...audits.map((audit) => auditEventStatement(db, audit, WROTE_PREVIOUS_STATEMENT))];
}

/**
 * The audit row of an action, for the action's own batch, so both land in one transaction or neither does; with
 * `onlyIf`, only when the action took effect. There is deliberately no update or delete statement for `audit_events`
 * anywhere in @worker/db (tested); triggers refuse both.
 */
export function auditEventStatement(
  db: D1Database,
  event: NewAuditEvent,
  onlyIf?: AuditCondition,
): D1PreparedStatement {
  const ipCountry =
    event.ipCountry !== undefined && event.ipCountry !== null && COUNTRY.test(event.ipCountry)
      ? event.ipCountry
      : null;
  const values = `?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8`;
  return db
    .prepare(
      `INSERT INTO audit_events (account_id, at, actor_kind, actor, kind, target, details, ip_country)
       ${onlyIf === undefined ? `VALUES (${values})` : `SELECT ${values} WHERE EXISTS (${onlyIf.exists})`}`,
    )
    .bind(
      event.accountId,
      event.at,
      event.actorKind,
      event.actor,
      event.kind,
      event.target,
      auditDetailsJson(event.details),
      ipCountry,
      ...(onlyIf?.params ?? []),
    );
}

function toRecord(row: AuditEventRow): AuditEventRecord {
  return {
    id: row.id,
    accountId: row.account_id,
    at: row.at,
    actorKind: row.actor_kind,
    actor: row.actor,
    kind: row.kind,
    target: row.target,
    // The column is CHECKed as a JSON object, so a parse failure is a broken database, not input.
    details: JSON.parse(row.details) as Record<string, unknown>,
    ipCountry: row.ip_country,
  };
}

/** The account audit (`audit_events`): append and read, nothing else. */
export class AuditRepo {
  constructor(private readonly db: D1Database) {}

  /** A standalone audit row; an action with its own writes uses `auditEventStatement` in its batch instead. */
  async append(event: NewAuditEvent): Promise<void> {
    await auditEventStatement(this.db, event).run();
  }

  /** Newest first, older than the event id `before` (`null`: from the newest), at most `limit` (1–100). */
  async listForAccount(accountId: string, before: number | null, limit: number): Promise<AuditPage> {
    const size = Math.min(Math.max(Math.trunc(limit), 1), AUDIT_PAGE_MAX);
    const { results } = await this.db
      .prepare(
        `SELECT id, account_id, at, actor_kind, actor, kind, target, details, ip_country FROM audit_events
         WHERE account_id = ?1 AND (?2 IS NULL OR id < ?2) ORDER BY id DESC LIMIT ?3`,
      )
      .bind(accountId, before, size + 1)
      .all<AuditEventRow>();
    const page = results.slice(0, size).map(toRecord);
    const last = page.at(-1);
    return { events: page, nextCursor: results.length > size && last !== undefined ? last.id : null };
  }

  /** The account's newest row of one kind (#1326: «Изменено: вы, …» under the limit policy); `null` with none. */
  async latestOfKind(accountId: string, kind: AuditEventKind): Promise<AuditEventRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT id, account_id, at, actor_kind, actor, kind, target, details, ip_country FROM audit_events
         WHERE account_id = ?1 AND kind = ?2 ORDER BY id DESC LIMIT 1`,
      )
      .bind(accountId, kind)
      .first<AuditEventRow>();
    return row === null ? null : toRecord(row);
  }
}
