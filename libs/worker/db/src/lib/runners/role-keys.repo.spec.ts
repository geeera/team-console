import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID, OWNER_USER_ID } from '@shared/contracts';
import type { NewAuditEvent } from '../accounts/audit.repo';
import { AT } from '../../testing/tracker-kit';
import { RoleKeysRepo, type NewRoleKey } from './role-keys.repo';

// #1102 (2-C S1): `RoleKeysRepo`, the only writer of `role_keys`, against a fresh D1 — every `register` outcome, the
// in-batch rotation, the owner's revoke, and 0055's thumbprint guards. The 0023/0024 guards are `role-key-guards.spec.ts`.

const keys = new RoleKeysRepo(env.DB);
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const randomBase64url = (length: number): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(length)), (byte) => ALPHABET.charAt(byte % 64)).join('');

const audit: NewAuditEvent = {
  accountId: OWNER_ACCOUNT_ID,
  at: AT,
  actorKind: 'runner',
  actor: 'runner',
  kind: 'runner.role-key-registered',
  target: 'runner',
  details: {},
};

let counter = 0;
async function runner(): Promise<string> {
  counter += 1;
  const id = `01M6YSNJ0000000000RR${String(counter).padStart(6, '0')}`;
  await env.DB.prepare(
    `INSERT INTO runners (id, account_id, name, public_key_jwk, isolation, version, enrolled_at)
     VALUES (?1, ?2, 'r', ?3, 'user', '0.1.0', ?4)`,
  )
    .bind(id, OWNER_ACCOUNT_ID, JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'x'.repeat(43) }), AT)
    .run();
  return id;
}

const newKey = (
  runnerId: string,
  role: NewRoleKey['role'],
  thumbprint = randomBase64url(43),
): NewRoleKey => ({
  runnerId,
  role,
  publicKeyJwk: { kty: 'OKP', crv: 'Ed25519', x: randomBase64url(43) },
  thumbprint,
  at: AT,
});

async function created(key: NewRoleKey): Promise<number> {
  const outcome = await keys.register(key, audit);
  if (outcome.kind !== 'created') {
    throw new Error(`no role key: ${outcome.kind}`);
  }
  return outcome.id;
}

async function auditCount(kind: string): Promise<number> {
  const row = await env.DB.prepare(`SELECT count(*) AS n FROM audit_events WHERE kind = ?1`)
    .bind(kind)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

describe('RoleKeysRepo.register', () => {
  it('creates a key with its audit row and lists it live', async () => {
    const runnerId = await runner();
    const before = await auditCount('runner.role-key-registered');
    const id = await created(newKey(runnerId, 'qa'));
    expect(await auditCount('runner.role-key-registered')).toBe(before + 1);
    expect((await keys.liveOf(runnerId)).map((key) => [key.id, key.role])).toEqual([[id, 'qa']]);
  });

  it('answers live-key for a second live key of the role, writing nothing', async () => {
    const runnerId = await runner();
    await created(newKey(runnerId, 'qa'));
    const before = await auditCount('runner.role-key-registered');
    expect(await keys.register(newKey(runnerId, 'qa'), audit)).toEqual({ kind: 'live-key' });
    expect(await auditCount('runner.role-key-registered')).toBe(before);
    expect(await keys.liveOf(runnerId)).toHaveLength(1);
  });

  it('answers thumbprint-taken for a key already registered for another runner', async () => {
    const first = await runner();
    const thumbprint = randomBase64url(43);
    await created(newKey(first, 'qa', thumbprint));
    expect(await keys.register(newKey(await runner(), 'qa', thumbprint), audit)).toEqual({
      kind: 'thumbprint-taken',
    });
  });

  it('answers runner-revoked for a runner revoked before the insert', async () => {
    const runnerId = await runner();
    await env.DB.prepare(`UPDATE runners SET revoked_at = ?2 WHERE id = ?1`).bind(runnerId, AT).run();
    expect(await keys.register(newKey(runnerId, 'reviewer'), audit)).toEqual({ kind: 'runner-revoked' });
    expect(await keys.liveOf(runnerId)).toEqual([]);
  });

  it('rotates in one batch: the old key revoked, the new one live', async () => {
    const runnerId = await runner();
    const old = await created(newKey(runnerId, 'security'));
    const rotated = await keys.register(
      newKey(runnerId, 'security'),
      { ...audit, kind: 'runner.role-key-rotated' },
      old,
    );
    expect(rotated.kind).toBe('created');
    expect((await keys.findOfRunner(runnerId, old))?.revokedAt).toBe(AT);
    expect((await keys.liveOf(runnerId)).map((key) => key.role)).toEqual(['security']);
  });

  it('keeps a key’s thumbprint once written (0055)', async () => {
    const id = await created(newKey(await runner(), 'qa'));
    await expect(
      env.DB.prepare(`UPDATE role_keys SET thumbprint = ?2 WHERE id = ?1`).bind(id, 'z'.repeat(43)).run(),
    ).rejects.toThrow(/keep their identity/);
  });
});

describe('RoleKeysRepo.revokeInAccount', () => {
  it('revokes a key only inside its account, once', async () => {
    const runnerId = await runner();
    const id = await created(newKey(runnerId, 'reviewer'));
    const revoke = (accountId: string) =>
      keys.revokeInAccount(accountId, runnerId, id, AT, {
        ...audit,
        actorKind: 'user',
        actor: OWNER_USER_ID,
        kind: 'runner.role-key-revoked',
      });
    expect(await revoke('01M6YSNJ00000000000000NN01')).toBe(false);
    expect(await keys.findInAccount('01M6YSNJ00000000000000NN01', runnerId, id)).toBeNull();
    expect(await revoke(OWNER_ACCOUNT_ID)).toBe(true);
    expect(await revoke(OWNER_ACCOUNT_ID)).toBe(false);
    expect((await keys.findInAccount(OWNER_ACCOUNT_ID, runnerId, id))?.revokedAt).toBe(AT);
  });
});
