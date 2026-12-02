import type { Ed25519PublicJwk, ReviewJobRole } from '@shared/contracts';
import { auditEventStatement, auditedWrite, type NewAuditEvent } from '../accounts/audit.repo';
import { isConstraintError } from '../tracker/constraint-error';

/**
 * Role keys (#1102, Phase 2-C S1; migrations 0021, 0023, 0024, 0055): the public half of the Ed25519 key a runner signs
 * a role's verdicts with. The only writer of `role_keys`. A key never changes and is never deleted; it ends by
 * revocation — its runner's (0023 trigger), a rotation, or the owner's — and a revoked key never comes back.
 */

export interface RoleKeyRecord {
  readonly id: number;
  readonly runnerId: string;
  readonly role: string;
  readonly publicKeyJwk: Ed25519PublicJwk;
  readonly thumbprint: string | null;
  readonly createdAt: string;
  readonly revokedAt: string | null;
}

export interface NewRoleKey {
  readonly runnerId: string;
  readonly role: ReviewJobRole;
  readonly publicKeyJwk: Ed25519PublicJwk;
  readonly thumbprint: string;
  readonly at: string;
}

/**
 * What `register` did: `created` with the new id; `live-key` another live key of the runner's role exists (or a race
 * made one); `thumbprint-taken` the key is already a row (of this runner and role, or of another); `runner-revoked`
 * the runner was revoked since the route read it.
 */
export type RoleKeyRegistration =
  | { readonly kind: 'created'; readonly id: number }
  | { readonly kind: 'live-key' }
  | { readonly kind: 'thumbprint-taken' }
  | { readonly kind: 'runner-revoked' };

interface RoleKeyRow {
  id: number;
  runner_id: string;
  role: string;
  public_key_jwk: string;
  thumbprint: string | null;
  created_at: string;
  revoked_at: string | null;
}

const COLUMNS = 'id, runner_id, role, public_key_jwk, thumbprint, created_at, revoked_at';

function toRecord(row: RoleKeyRow): RoleKeyRecord {
  return {
    id: row.id,
    runnerId: row.runner_id,
    role: row.role,
    publicKeyJwk: JSON.parse(row.public_key_jwk) as Ed25519PublicJwk,
    thumbprint: row.thumbprint,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
  };
}

export class RoleKeysRepo {
  constructor(private readonly db: D1Database) {}

  /** The runner's live keys, one per role at most (0021 `role_keys_live`), in role order. */
  async liveOf(runnerId: string): Promise<RoleKeyRecord[]> {
    const { results } = await this.db
      .prepare(`SELECT ${COLUMNS} FROM role_keys WHERE runner_id = ?1 AND revoked_at IS NULL ORDER BY role`)
      .bind(runnerId)
      .all<RoleKeyRow>();
    return results.map(toRecord);
  }

  /** A key of `runnerId` by id, live or not; `null` for another runner's key or none. */
  async findOfRunner(runnerId: string, id: number): Promise<RoleKeyRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${COLUMNS} FROM role_keys WHERE runner_id = ?1 AND id = ?2`)
      .bind(runnerId, id)
      .first<RoleKeyRow>();
    return row === null ? null : toRecord(row);
  }

  /** A key of a runner of `accountId` by id, live or not; `null` outside the account. */
  async findInAccount(accountId: string, runnerId: string, id: number): Promise<RoleKeyRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM role_keys
         WHERE id = ?3 AND runner_id = ?2 AND EXISTS (SELECT 1 FROM runners WHERE id = ?2 AND account_id = ?1)`,
      )
      .bind(accountId, runnerId, id)
      .first<RoleKeyRow>();
    return row === null ? null : toRecord(row);
  }

  async findByThumbprint(thumbprint: string): Promise<RoleKeyRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${COLUMNS} FROM role_keys WHERE thumbprint = ?1`)
      .bind(thumbprint)
      .first<RoleKeyRow>();
    return row === null ? null : toRecord(row);
  }

  /**
   * Inserts the key with its audit row in one batch. With `replacing`, that live key of the same runner and role is
   * revoked in the same batch first (a rotation); the INSERT is refused by 0023 if another live key exists by then, so
   * two racing rotations leave one winner and nothing half-written.
   */
  async register(
    key: NewRoleKey,
    audit: NewAuditEvent,
    replacing: number | null = null,
  ): Promise<RoleKeyRegistration> {
    const insert = this.db
      .prepare(
        `INSERT INTO role_keys (runner_id, role, public_key_jwk, thumbprint, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5) RETURNING id`,
      )
      .bind(key.runnerId, key.role, JSON.stringify(key.publicKeyJwk), key.thumbprint, key.at);
    const revoke =
      replacing === null
        ? []
        : [
            this.db
              .prepare(
                `UPDATE role_keys SET revoked_at = ?3
                 WHERE id = ?1 AND runner_id = ?2 AND revoked_at IS NULL`,
              )
              .bind(replacing, key.runnerId, key.at),
          ];
    try {
      const results = await this.db.batch([...revoke, insert, auditEventStatement(this.db, audit)]);
      const row = results[revoke.length]?.results[0] as { id: number } | undefined;
      if (row === undefined) {
        throw new Error('the role key insert returned no id');
      }
      return { kind: 'created', id: row.id };
    } catch (error: unknown) {
      if (isConstraintError(error, 'role keys are never replaced')) {
        return { kind: 'live-key' };
      }
      if (isConstraintError(error, 'UNIQUE constraint failed: role_keys.thumbprint')) {
        return { kind: 'thumbprint-taken' };
      }
      if (isConstraintError(error, 'a role key needs a live runner')) {
        return { kind: 'runner-revoked' };
      }
      throw error;
    }
  }

  /** The owner's revocation of one live key of a runner of `accountId`; `false` when nothing was live to revoke. */
  async revokeInAccount(
    accountId: string,
    runnerId: string,
    id: number,
    at: string,
    audit: NewAuditEvent,
  ): Promise<boolean> {
    const [write] = await this.db.batch([
      ...auditedWrite(
        this.db,
        this.db
          .prepare(
            `UPDATE role_keys SET revoked_at = ?4
             WHERE id = ?3 AND runner_id = ?2 AND revoked_at IS NULL
               AND EXISTS (SELECT 1 FROM runners WHERE id = ?2 AND account_id = ?1)`,
          )
          .bind(accountId, runnerId, id, at),
        audit,
      ),
    ]);
    return (write?.meta.changes ?? 0) > 0;
  }
}
