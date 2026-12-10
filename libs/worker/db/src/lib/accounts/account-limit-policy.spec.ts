import { env } from 'cloudflare:test';
import { DEFAULT_LIMIT_POLICY, type LimitPolicyDto } from '@shared/contracts';
import { AccountsRepo, type LimitPolicyActor } from './accounts.repo';

// #1326 S1 (migration 0066): the account's limit policy, read and saved compare-and-set with its audit row.

const AT = '2026-12-10T12:00:00.000Z';
const OWNER: LimitPolicyActor = { at: AT, actorKind: 'user', actor: 'owner', ipCountry: null };
let counter = 0;

async function seedAccount(): Promise<string> {
  counter += 1;
  const id = `01M6YSNJ0000000000P6${String(counter).padStart(6, '0')}`;
  await env.DB.prepare(`INSERT INTO accounts (id, slug, name, created_at) VALUES (?1, ?2, 'A', ?3)`)
    .bind(id, `lp-${String(counter)}`, AT)
    .run();
  return id;
}

const auditsOf = async (account: string): Promise<{ kind: string; details: string }[]> =>
  (
    await env.DB.prepare(`SELECT kind, details FROM audit_events WHERE account_id = ?1 ORDER BY id`)
      .bind(account)
      .all<{ kind: string; details: string }>()
  ).results;

const STRICT: LimitPolicyDto = {
  ...DEFAULT_LIMIT_POLICY,
  tiers: [
    { belowPercent: 40, sessions: 2 },
    { belowPercent: 80, sessions: 1 },
  ],
};

describe('AccountsRepo limit policy', () => {
  const repo = new AccountsRepo(env.DB);

  it('reads the default (null) at revision 0 for a new account, and null for an unknown one', async () => {
    const account = await seedAccount();
    expect(await repo.limitPolicyOf(account)).toEqual({ policy: null, revision: 0 });
    expect(await repo.limitPolicyOf('01M6YSNJ0000000000000N0NE0')).toBeNull();
  });

  it('saves a policy, bumps the revision and audits numbers and enums only', async () => {
    const account = await seedAccount();
    expect(await repo.setLimitPolicy(account, STRICT, 0, OWNER)).toEqual({ kind: 'saved', revision: 1 });
    expect(await repo.limitPolicyOf(account)).toEqual({ policy: STRICT, revision: 1 });
    const audits = await auditsOf(account);
    expect(audits).toHaveLength(1);
    expect(audits[0]?.kind).toBe('limit-policy.changed');
    expect(JSON.parse(audits[0]?.details ?? '{}')).toEqual({
      revision: 1,
      reset: 0,
      enabled: true,
      tiers: [
        [40, 2],
        [80, 1],
      ],
      allowedWarning: 1,
    });
  });

  it('refuses a save from a stale revision, writing and auditing nothing', async () => {
    const account = await seedAccount();
    await repo.setLimitPolicy(account, STRICT, 0, OWNER);
    expect(await repo.setLimitPolicy(account, DEFAULT_LIMIT_POLICY, 0, OWNER)).toEqual({ kind: 'stale' });
    expect(await repo.limitPolicyOf(account)).toEqual({ policy: STRICT, revision: 1 });
    expect(await auditsOf(account)).toHaveLength(1);
  });

  it('resets to the default with null, audited as a reset', async () => {
    const account = await seedAccount();
    await repo.setLimitPolicy(account, STRICT, 0, OWNER);
    expect(await repo.setLimitPolicy(account, null, 1, OWNER)).toEqual({ kind: 'saved', revision: 2 });
    expect(await repo.limitPolicyOf(account)).toEqual({ policy: null, revision: 2 });
    expect(JSON.parse((await auditsOf(account))[1]?.details ?? '{}')).toEqual({ revision: 2, reset: 1 });
  });

  it('reads a stored policy the guard no longer accepts as the default', async () => {
    const account = await seedAccount();
    await env.DB.prepare(`UPDATE accounts SET limit_policy = ?2 WHERE id = ?1`)
      .bind(account, JSON.stringify({ v: 9 }))
      .run();
    expect(await repo.limitPolicyOf(account)).toEqual({ policy: null, revision: 0 });
  });

  it('refuses a column value that is not a small JSON object (the 0066 CHECK)', async () => {
    const account = await seedAccount();
    const set = (value: string) =>
      env.DB.prepare(`UPDATE accounts SET limit_policy = ?2 WHERE id = ?1`).bind(account, value).run();
    await expect(set('not json')).rejects.toThrow(/CHECK/);
    await expect(set('[1]')).rejects.toThrow(/CHECK/);
    await expect(set(JSON.stringify({ pad: 'x'.repeat(2100) }))).rejects.toThrow(/CHECK/);
  });
});
