import {
  checkLimitPolicy,
  isReservedSlug,
  isUlid,
  isValidSlug,
  type AccountPlan,
  type LimitPolicyDto,
  type MemberRole,
} from '@shared/contracts';
import { isConstraintError } from '../tracker/constraint-error';
import { hostedRunnerAdmittedSql } from '../team-config/access-source';
import { auditEventStatement, auditedWrite, type NewAuditEvent } from './audit.repo';

/**
 * A placement write: `access-source-hosted` (ADR 0009 d.3). A `pinned`/`failover` policy on a project dispatched to
 * GitHub Actions is no refusal (#728): the claim applies it to the project's pull jobs, its `needs_local` ones.
 */
export type PlacementWriteOutcome = 'ok' | 'access-source-hosted';

/** One `accounts` row (migration 0018). `entitlements` is the operator's parsed override; read it via `entitlementsOf`. */
export interface AccountRecord {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly plan: AccountPlan;
  readonly entitlements: unknown;
  readonly createdAt: string;
  readonly suspendedAt: string | null;
  /** The account-wide placement policy JSON (ADR 0008 decision 12, #467); `null` means `any`. */
  readonly defaultRunnerPolicy: string | null;
}

export interface Membership {
  readonly accountId: string;
  readonly role: MemberRole;
}

export interface MemberRecord {
  readonly userId: string;
  readonly login: string;
  readonly avatarUrl: string | null;
  readonly role: MemberRole;
  readonly joinedAt: string;
}

/** A self-service account (decision 1, T-3): its creator becomes its first owner in the same batch. */
export interface NewAccount {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly ownerUserId: string;
  readonly at: string;
}

export type CreateAccountResult = 'created' | 'slug-invalid' | 'slug-reserved' | 'slug-taken';

/** `accounts.limit_policy` (#1326, migration 0066). `policy` `null` means `DEFAULT_LIMIT_POLICY`. */
export interface AccountLimitPolicy {
  readonly policy: LimitPolicyDto | null;
  readonly revision: number;
}

/** Who saved a policy; the audit row's kind, target and details are the repo's. */
export type LimitPolicyActor = Pick<NewAuditEvent, 'at' | 'actorKind' | 'actor' | 'ipCountry'>;

/** `stale`: the revision moved since the caller read it (another save won); nothing was written. */
export type LimitPolicyWrite =
  { readonly kind: 'saved'; readonly revision: number } | { readonly kind: 'stale' };

interface AccountRow {
  id: string;
  slug: string;
  name: string;
  plan: AccountPlan;
  entitlements: string;
  created_at: string;
  suspended_at: string | null;
  default_runner_policy: string | null;
}

const COLUMNS = 'id, slug, name, plan, entitlements, created_at, suspended_at, default_runner_policy';

/**
 * D1 binds at most 100 parameters per statement; `findByIds` walks the ids in slices of this size, so a request's
 * own memberships (never more than a handful) still cost one query.
 */
const ACCOUNT_IDS_PER_QUERY = 100;

function toRecord(row: AccountRow): AccountRecord {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    plan: row.plan,
    // CHECKed as a JSON object; `entitlementsOf` guards the content and fails closed.
    entitlements: JSON.parse(row.entitlements) as unknown,
    createdAt: row.created_at,
    suspendedAt: row.suspended_at,
    defaultRunnerPolicy: row.default_runner_policy,
  };
}

/** Accounts and their memberships (ADR 0008 decisions 1 and 3). Every query is parameterised. */
export class AccountsRepo {
  constructor(private readonly db: D1Database) {}

  /**
   * The account's default placement (ADR 0008 decision 12, #467), validated by the route, with its audit row.
   * `access-source-hosted` (ADR 0009 d.3) when a `subscription` project that falls back to the default would then
   * admit a hosted runner — judged by the UPDATE itself, so nothing is written then.
   */
  async setDefaultRunnerPolicy(
    accountId: string,
    policyJson: string | null,
    audit: NewAuditEvent,
  ): Promise<PlacementWriteOutcome> {
    const [write] = await this.db.batch([
      ...auditedWrite(
        this.db,
        this.db
          .prepare(
            `UPDATE accounts SET default_runner_policy = ?2 WHERE id = ?1
             AND NOT EXISTS (
               SELECT 1 FROM projects sp
               WHERE sp.account_id = ?1 AND sp.runner_policy IS NULL AND sp.access_source = 'subscription'
                 AND ${hostedRunnerAdmittedSql('sp.slug', '?2')})`,
          )
          .bind(accountId, policyJson),
        audit,
      ),
    ]);
    return write?.meta.changes === 1 ? 'ok' : 'access-source-hosted';
  }

  /**
   * A project's own placement, with its audit row; the project was reached through the scoped lookup.
   * `access-source-hosted` (ADR 0009 d.3) when the project runs on a subscription and the new effective policy would
   * admit a hosted runner — judged by the UPDATE itself, so nothing is written then.
   */
  async setProjectRunnerPolicy(
    slug: string,
    policyJson: string | null,
    audit: NewAuditEvent,
  ): Promise<PlacementWriteOutcome> {
    const effective = `COALESCE(?2, (SELECT default_runner_policy FROM accounts WHERE id = projects.account_id))`;
    const [write] = await this.db.batch([
      ...auditedWrite(
        this.db,
        this.db
          .prepare(
            `UPDATE projects SET runner_policy = ?2
             WHERE slug = ?1
               AND NOT (projects.access_source = 'subscription' AND ${hostedRunnerAdmittedSql('?1', effective)})`,
          )
          .bind(slug, policyJson),
        audit,
      ),
    ]);
    return write?.meta.changes === 1 ? 'ok' : 'access-source-hosted';
  }

  async findById(id: string): Promise<AccountRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${COLUMNS} FROM accounts WHERE id = ?1`)
      .bind(id)
      .first<AccountRow>();
    return row === null ? null : toRecord(row);
  }

  async findBySlug(slug: string): Promise<AccountRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${COLUMNS} FROM accounts WHERE slug = ?1`)
      .bind(slug)
      .first<AccountRow>();
    return row === null ? null : toRecord(row);
  }

  /**
   * These accounts, by id (#525): one query per 100 ids instead of one `findById` per caller's membership. An
   * unknown id is simply absent from the map — the caller decides what a missing account means.
   */
  async findByIds(ids: readonly string[]): Promise<ReadonlyMap<string, AccountRecord>> {
    const distinct = [...new Set(ids)];
    if (distinct.length === 0) {
      return new Map();
    }
    const records = new Map<string, AccountRecord>();
    for (let start = 0; start < distinct.length; start += ACCOUNT_IDS_PER_QUERY) {
      const slice = distinct.slice(start, start + ACCOUNT_IDS_PER_QUERY);
      const placeholders = slice.map((_, index) => `?${String(index + 1)}`).join(', ');
      const { results } = await this.db
        .prepare(`SELECT ${COLUMNS} FROM accounts WHERE id IN (${placeholders})`)
        .bind(...slice)
        .all<AccountRow>();
      for (const row of results) {
        const record = toRecord(row);
        records.set(record.id, record);
      }
    }
    return records;
  }

  /**
   * The account, its owner membership and the `account.created` audit row in one batch: all or nothing. A reserved
   * or malformed slug is refused before any write; a taken one by the UNIQUE constraint, so two concurrent creates
   * cannot both win.
   */
  async create(account: NewAccount): Promise<CreateAccountResult> {
    if (!isValidSlug(account.slug)) {
      return 'slug-invalid';
    }
    if (isReservedSlug(account.slug)) {
      return 'slug-reserved';
    }
    if (!isUlid(account.id)) {
      throw new Error('account ids are ULIDs');
    }
    try {
      await this.db.batch([
        this.db
          .prepare(`INSERT INTO accounts (id, slug, name, created_at) VALUES (?1, ?2, ?3, ?4)`)
          .bind(account.id, account.slug, account.name, account.at),
        this.db
          .prepare(
            `INSERT INTO account_members (account_id, user_id, role, invited_by, joined_at)
             VALUES (?1, ?2, 'owner', NULL, ?3)`,
          )
          .bind(account.id, account.ownerUserId, account.at),
        auditEventStatement(this.db, {
          accountId: account.id,
          at: account.at,
          actorKind: 'user',
          actor: account.ownerUserId,
          kind: 'account.created',
          target: account.slug,
        }),
      ]);
      return 'created';
    } catch (error: unknown) {
      // 0018's `accounts_slug_taken` trigger answers before the UNIQUE index (it also stops REPLACE).
      if (isConstraintError(error, 'accounts.slug is taken')) {
        return 'slug-taken';
      }
      throw error;
    }
  }

  /**
   * Every account the user belongs to, read per request (memberships are never cached in a cookie, C9). Suspended
   * accounts are included: a membership is still a membership, and "suspended: reads only, no jobs claimed" is the
   * T-2 chokepoint's rule to apply with `AccountRecord.suspendedAt`, not something this list hides.
   */
  async membershipsOf(userId: string): Promise<Membership[]> {
    const { results } = await this.db
      .prepare(
        `SELECT m.account_id, m.role FROM account_members m JOIN accounts a ON a.id = m.account_id
         WHERE m.user_id = ?1 ORDER BY m.joined_at, m.account_id`,
      )
      .bind(userId)
      .all<{ account_id: string; role: MemberRole }>();
    return results.map((row) => ({ accountId: row.account_id, role: row.role }));
  }

  /** The user's role in the account, or `null` when they are not a member. */
  async roleOf(accountId: string, userId: string): Promise<MemberRole | null> {
    const role = await this.db
      .prepare('SELECT role FROM account_members WHERE account_id = ?1 AND user_id = ?2')
      .bind(accountId, userId)
      .first<MemberRole>('role');
    return role ?? null;
  }

  /**
   * The account's owners who have a display name (#775, migration 0038), by user id, in the order they joined: for the
   * member's line and the D3 copy. Only the name leaves this method's callers; the id stays a lookup key, never sent.
   */
  async ownerDisplayNamesOf(accountId: string): Promise<ReadonlyMap<string, string>> {
    const { results } = await this.db
      .prepare(
        `SELECT m.user_id, u.display_name
         FROM account_members m JOIN users u ON u.id = m.user_id
         WHERE m.account_id = ?1 AND m.role = 'owner' AND u.display_name IS NOT NULL
         ORDER BY m.joined_at, m.user_id`,
      )
      .bind(accountId)
      .all<{ user_id: string; display_name: string }>();
    return new Map(results.map((row) => [row.user_id, row.display_name] as const));
  }

  /**
   * The account's owners by user id, in the order they joined (#793 slice 3): who a digest of the account's notices is
   * pushed to. A lookup key for the devices, never sent anywhere.
   */
  async ownerIdsOf(accountId: string): Promise<string[]> {
    const { results } = await this.db
      .prepare(
        `SELECT user_id FROM account_members WHERE account_id = ?1 AND role = 'owner' ORDER BY joined_at, user_id`,
      )
      .bind(accountId)
      .all<{ user_id: string }>();
    return results.map((row) => row.user_id);
  }

  /** How many owners the account has (#825): D3 and #795 hold nothing back while it is at most one. */
  async ownerCountOf(accountId: string): Promise<number> {
    const count = await this.db
      .prepare(`SELECT COUNT(*) AS owners FROM account_members WHERE account_id = ?1 AND role = 'owner'`)
      .bind(accountId)
      .first<number>('owners');
    return count ?? 0;
  }

  /**
   * The account's limit policy and its revision; `null` for an unknown account. A stored value that no longer passes
   * `checkLimitPolicy` reads as the default: the policy can only lower caps, so the default is the safe reading.
   */
  async limitPolicyOf(accountId: string): Promise<AccountLimitPolicy | null> {
    const row = await this.db
      .prepare(`SELECT limit_policy, limit_policy_revision FROM accounts WHERE id = ?1`)
      .bind(accountId)
      .first<{ limit_policy: string | null; limit_policy_revision: number }>();
    if (row === null) {
      return null;
    }
    if (row.limit_policy === null) {
      return { policy: null, revision: row.limit_policy_revision };
    }
    const checked = checkLimitPolicy(JSON.parse(row.limit_policy) as unknown);
    return { policy: checked.ok ? checked.value : null, revision: row.limit_policy_revision };
  }

  /**
   * Saves the policy (`null` resets to the default) compare-and-set on `expectedRevision`, with its audit row in the
   * same batch: of two saves from the same revision only one lands and audits. The caller checked the policy.
   */
  async setLimitPolicy(
    accountId: string,
    policy: LimitPolicyDto | null,
    expectedRevision: number,
    actor: LimitPolicyActor,
  ): Promise<LimitPolicyWrite> {
    const revision = expectedRevision + 1;
    const [write] = await this.db.batch<{ limit_policy_revision: number }>([
      ...auditedWrite(
        this.db,
        this.db
          .prepare(
            `UPDATE accounts SET limit_policy = ?2, limit_policy_revision = ?4
             WHERE id = ?1 AND limit_policy_revision = ?3 RETURNING limit_policy_revision`,
          )
          .bind(accountId, policy === null ? null : JSON.stringify(policy), expectedRevision, revision),
        {
          ...actor,
          accountId,
          kind: 'limit-policy.changed',
          target: accountId,
          details:
            policy === null
              ? { revision, reset: 1 }
              : {
                  revision,
                  reset: 0,
                  enabled: policy.enabled,
                  tiers: policy.tiers.map((tier) => [tier.belowPercent, tier.sessions]),
                  allowedWarning: policy.statusOnly.allowedWarning,
                },
        },
      ),
    ]);
    return (write?.results.length ?? 0) === 1 ? { kind: 'saved', revision } : { kind: 'stale' };
  }

  /** Owners first, then by join date. */
  async membersOf(accountId: string): Promise<MemberRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT m.user_id, u.login, u.avatar_url, m.role, m.joined_at
         FROM account_members m JOIN users u ON u.id = m.user_id
         WHERE m.account_id = ?1 ORDER BY m.role = 'owner' DESC, m.joined_at, m.user_id`,
      )
      .bind(accountId)
      .all<{
        user_id: string;
        login: string;
        avatar_url: string | null;
        role: MemberRole;
        joined_at: string;
      }>();
    return results.map((row) => ({
      userId: row.user_id,
      login: row.login,
      avatarUrl: row.avatar_url,
      role: row.role,
      joinedAt: row.joined_at,
    }));
  }
}
