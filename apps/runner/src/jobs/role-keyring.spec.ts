import {
  ed25519JwkThumbprintOf,
  type RegisterRoleKeyInput,
  type RoleKeyDto,
  type RunnerSelfDto,
} from '@shared/contracts';
import { RunnerApiError } from '../client/runner-client';
import { MemoryRoleKeyStore } from '../config/role-key';
import { generateRunnerKey, publicJwkOf } from '../config/runner-key';
import { ACCOUNT_ID, RUNNER_ID } from '../testing/fake-console';
import { RoleKeyError, RoleKeyring, type RoleKeyConsole } from './role-keyring';

/** The lazy role key (#1104, owner decision D2): made at the first review of a role, registered once, never forked. */

function selfWith(roleKeys: readonly RoleKeyDto[] | undefined): RunnerSelfDto {
  return {
    runner: {
      id: RUNNER_ID,
      name: 'r',
      accountId: ACCOUNT_ID,
      projectScope: 'all',
      allowedProjects: [],
      isolation: 'none',
      version: '0.0.0',
      belowMinimum: false,
      pausedUntil: null,
      lastSeenAt: null,
    },
    projects: [],
    ...(roleKeys === undefined ? {} : { roleKeys }),
  };
}

/** A console that registers keys like `POST /runner/keys` (idempotent on thumbprint) and lists them in `self`. */
function consoleFake(): RoleKeyConsole & {
  registered: RegisterRoleKeyInput[];
  live: RoleKeyDto[];
  revoked: Set<string>;
  selfCalls: number;
  roleKeysListed: boolean;
} {
  let nextId = 1;
  const fake = {
    registered: [] as RegisterRoleKeyInput[],
    live: [] as RoleKeyDto[],
    revoked: new Set<string>(),
    selfCalls: 0,
    roleKeysListed: true,
    self: async () => {
      fake.selfCalls += 1;
      return selfWith(fake.roleKeysListed ? fake.live : undefined);
    },
    registerRoleKey: async (input: RegisterRoleKeyInput) => {
      fake.registered.push(input);
      const thumbprint = await ed25519JwkThumbprintOf(input.publicKeyJwk);
      if (fake.revoked.has(thumbprint)) {
        throw new RunnerApiError(409, 'role-key-revoked', 'role key: 409');
      }
      const same = fake.live.find((key) => key.thumbprint === thumbprint);
      if (same !== undefined) {
        return same;
      }
      const other = fake.live.find((key) => key.role === input.role);
      if (other !== undefined) {
        if (!input.rotate) {
          throw new RunnerApiError(409, 'role-key-exists', 'role key: 409');
        }
        fake.revoked.add(other.thumbprint);
        fake.live.splice(fake.live.indexOf(other), 1);
      }
      const key = { id: nextId++, role: input.role, thumbprint };
      fake.live.push(key);
      return key;
    },
  };
  return fake;
}

const thumbprintOf = async (key: Parameters<typeof publicJwkOf>[0]): Promise<string> =>
  ed25519JwkThumbprintOf(publicJwkOf(key));

describe('role keyring (#1104)', () => {
  it('makes, stores and registers a key at the first review of a role, without reading self first', async () => {
    const store = new MemoryRoleKeyStore();
    const fake = consoleFake();
    const { key, readiness } = await new RoleKeyring(store, fake).keyFor('reviewer');

    expect(readiness).toBe('registered');
    expect(fake.selfCalls).toBe(0);
    expect(fake.registered).toEqual([
      { role: 'reviewer', publicKeyJwk: publicJwkOf(key.privateKey), rotate: false },
    ]);
    expect(await store.load('reviewer')).toBe(key.privateKey);
    expect(key).toMatchObject({ id: 1, role: 'reviewer' });
  });

  it('never registers a key the console already lists live', async () => {
    const store = new MemoryRoleKeyStore();
    const fake = consoleFake();
    const keyring = new RoleKeyring(store, fake);
    const first = await keyring.keyFor('qa');
    const again = await keyring.keyFor('qa');

    expect(again.readiness).toBe('live');
    expect(again.key.id).toBe(first.key.id);
    expect(again.key.privateKey).toBe(first.key.privateKey);
    expect(fake.registered).toHaveLength(1);
  });

  it('keeps one key per role', async () => {
    const fake = consoleFake();
    const keyring = new RoleKeyring(new MemoryRoleKeyStore(), fake);
    const qa = await keyring.keyFor('qa');
    const security = await keyring.keyFor('security');
    expect(qa.key.id).not.toBe(security.key.id);
    expect(await thumbprintOf(qa.key.privateKey)).not.toBe(await thumbprintOf(security.key.privateKey));
  });

  it('makes one key when two reviews of a role start together', async () => {
    const fake = consoleFake();
    const keyring = new RoleKeyring(new MemoryRoleKeyStore(), fake);
    const [first, second] = await Promise.all([keyring.keyFor('qa'), keyring.keyFor('qa')]);
    expect(await thumbprintOf(second.key.privateKey)).toBe(await thumbprintOf(first.key.privateKey));
    expect(second.key.id).toBe(first.key.id);
    expect(fake.registered).toHaveLength(1);
  });

  it('registers a stored key the console does not list (an older console, or a lost answer), idempotently', async () => {
    const store = new MemoryRoleKeyStore();
    const { privateKey } = generateRunnerKey();
    await store.save('security', privateKey, { replace: false });
    const fake = consoleFake();
    fake.roleKeysListed = false;
    const keyring = new RoleKeyring(store, fake);

    const first = await keyring.keyFor('security');
    const second = await keyring.keyFor('security');
    expect(first.key.privateKey).toBe(privateKey);
    expect(second.key.id).toBe(first.key.id);
    expect(fake.live).toHaveLength(1);
  });

  it('replaces a key the owner revoked with a fresh one', async () => {
    const store = new MemoryRoleKeyStore();
    const fake = consoleFake();
    const keyring = new RoleKeyring(store, fake);
    const first = await keyring.keyFor('reviewer');
    fake.revoked.add(await thumbprintOf(first.key.privateKey));
    fake.live.length = 0;

    const next = await keyring.keyFor('reviewer');
    expect(next.readiness).toBe('registered');
    expect(next.key.privateKey).not.toBe(first.key.privateKey);
    expect(await store.load('reviewer')).toBe(next.key.privateKey);
  });

  it('refuses, and keeps both keys as they are, when the console holds another live key of the role', async () => {
    const store = new MemoryRoleKeyStore();
    const { privateKey } = generateRunnerKey();
    await store.save('qa', privateKey, { replace: false });
    const fake = consoleFake();
    await fake.registerRoleKey({ role: 'qa', publicKeyJwk: generateRunnerKey().publicJwk, rotate: false });

    const refusal = new RoleKeyring(store, fake).keyFor('qa');
    await expect(refusal).rejects.toBeInstanceOf(RoleKeyError);
    await expect(refusal).rejects.toMatchObject({ reason: 'role-key-mismatch' });
    await expect(refusal).rejects.toThrow(/role-keys rotate qa/);
    expect(await store.load('qa')).toBe(privateKey);
    expect(fake.live).toHaveLength(1);
  });

  it('rotate registers a new key with rotate: true, then stores it; the old one is revoked', async () => {
    const store = new MemoryRoleKeyStore();
    const fake = consoleFake();
    const keyring = new RoleKeyring(store, fake);
    const first = await keyring.keyFor('security');
    const rotated = await keyring.rotate('security');

    expect(fake.registered.at(-1)).toMatchObject({ role: 'security', rotate: true });
    expect(fake.revoked.has(await thumbprintOf(first.key.privateKey))).toBe(true);
    expect(await store.load('security')).toBe(rotated.privateKey);
    expect((await keyring.keyFor('security')).readiness).toBe('live');
  });

  it('names a console failure without its body', async () => {
    const fake = consoleFake();
    fake.registerRoleKey = async () => {
      throw new RunnerApiError(503, null, 'role key: the console answered 503');
    };
    await expect(new RoleKeyring(new MemoryRoleKeyStore(), fake).keyFor('qa')).rejects.toMatchObject({
      reason: 'role-key-console',
    });
  });

  it('names a store failure as the store’s', async () => {
    const store = new MemoryRoleKeyStore();
    store.load = async () => {
      throw new Error('keychain locked');
    };
    await expect(new RoleKeyring(store, consoleFake()).keyFor('qa')).rejects.toMatchObject({
      reason: 'role-key-store',
    });
  });
});
