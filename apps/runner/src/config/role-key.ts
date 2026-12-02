import { createPrivateKey, type KeyObject } from 'node:crypto';
import type { ReviewJobRole } from '@shared/contracts';
import { keysDirOf, roleKeyPathOf } from './config';
import { KeychainError, type Keychain } from './keychain';
import {
  RunnerFileError,
  ensurePrivateDir,
  pathExists,
  readPrivateFile,
  replacePrivateFile,
} from './private-files';
import {
  hostKeyStoreDeps,
  keyStoreKeychainOf,
  keyStoreUnavailable,
  realHomeOf,
  type RunnerKeyDeps,
} from './runner-key';

/**
 * Where a runner keeps its role keys (#1104, Phase 2-C S3; ADR 0006 "Role keys and the gate"): one Ed25519 key per
 * review role, generated lazily at the first `review` job of that role (owner decision D2). The store follows the
 * runner key's (`runner-key.ts`, #585) and its `TC_RUNNER_KEY_STORE` pin: the macOS keychain of the runner's user
 * when it has one (item `role-key:<role>:<home>`), else `keys/role-<role>.key` 0600 under the runner's user — on the
 * `user` backend that is `_tcrunner`, whose `keys/` is 0700, so `_tcjob` never reaches it; on `container` nothing of
 * `TC_RUNNER_HOME` is mounted. An `actions-ephemeral` run keeps its key in memory only (owner decision D3): the VM is
 * discarded after the one job, and the console revokes the identity, and with it the key, at `finish`.
 */

export type RoleKeyStoreKind = 'keychain' | 'file' | 'memory';

export const ROLE_KEY_LABEL = 'Team Console role key';

export interface RoleKeyStore {
  readonly kind: RoleKeyStoreKind;
  /** The role's key, or null when there is none yet. Anything but an Ed25519 private key is refused. */
  load(role: ReviewJobRole): Promise<KeyObject | null>;
  /** Stores the role's key; `replace` overwrites an existing one (after a rotation or an owner's revoke). */
  save(role: ReviewJobRole, key: KeyObject, options: { readonly replace: boolean }): Promise<void>;
}

const pkcs8Base64Of = (key: KeyObject): string =>
  key.export({ format: 'der', type: 'pkcs8' }).toString('base64');

function ed25519Of(key: KeyObject, where: string): KeyObject {
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new RunnerFileError('file-unsafe', `${where} is not an Ed25519 key`);
  }
  return key;
}

function assertPrivate(key: KeyObject): void {
  if (key.type !== 'private' || key.asymmetricKeyType !== 'ed25519') {
    throw new TypeError('a role key is an Ed25519 private key');
  }
}

/** The account of a role's keychain item: one per role and runner home, as the runner key's is one per home. */
export async function roleKeyAccountOf(home: string, role: ReviewJobRole): Promise<string> {
  return `role-key:${role}:${await realHomeOf(home)}`;
}

class FileRoleKeyStore implements RoleKeyStore {
  readonly kind = 'file' as const;

  constructor(private readonly home: string) {}

  async load(role: ReviewJobRole): Promise<KeyObject | null> {
    const path = roleKeyPathOf(this.home, role);
    if (!(await pathExists(path))) {
      return null;
    }
    // The 0600 and ownership checks run before the content is trusted.
    const pem = await readPrivateFile(path);
    let key: KeyObject;
    try {
      key = createPrivateKey({ key: pem, format: 'pem' });
    } catch {
      // The parser's message can quote the file; the path is enough to act on.
      throw new RunnerFileError('file-unsafe', `${path} is not a PEM private key`);
    }
    return ed25519Of(key, path);
  }

  async save(role: ReviewJobRole, key: KeyObject, options: { readonly replace: boolean }): Promise<void> {
    assertPrivate(key);
    await ensurePrivateDir(keysDirOf(this.home));
    const pem = key.export({ format: 'pem', type: 'pkcs8' });
    await replacePrivateFile(
      roleKeyPathOf(this.home, role),
      typeof pem === 'string' ? pem : pem.toString('utf8'),
      {
        replace: options.replace,
      },
    );
  }
}

class KeychainRoleKeyStore implements RoleKeyStore {
  readonly kind = 'keychain' as const;

  constructor(
    private readonly home: string,
    private readonly keychain: Keychain,
  ) {}

  async load(role: ReviewJobRole): Promise<KeyObject | null> {
    const account = await roleKeyAccountOf(this.home, role);
    let secret: string | null;
    try {
      secret = await this.keychain.read(account);
    } catch (error: unknown) {
      throw keyStoreUnavailable(error);
    }
    return secret === null ? null : this.keyOf(secret, account);
  }

  async save(role: ReviewJobRole, key: KeyObject, options: { readonly replace: boolean }): Promise<void> {
    assertPrivate(key);
    const account = await roleKeyAccountOf(this.home, role);
    const secret = pkcs8Base64Of(key);
    try {
      if ((await this.keychain.read(account)) !== null) {
        if (!options.replace) {
          throw new RunnerFileError(
            'file-exists',
            `the keychain item ${account} in ${this.keychain.path} already exists`,
          );
        }
        await this.keychain.remove(account);
      }
      await this.keychain.add(account, secret, ROLE_KEY_LABEL);
      // Read back, so a key is never reported stored when the keychain did not keep it.
      if ((await this.keychain.read(account)) !== secret) {
        throw new KeychainError(`${this.keychain.path} did not keep the item ${account}`);
      }
    } catch (error: unknown) {
      throw keyStoreUnavailable(error);
    }
  }

  private keyOf(secret: string, account: string): KeyObject {
    const where = `the keychain item ${account} in ${this.keychain.path}`;
    let key: KeyObject;
    try {
      key = createPrivateKey({ key: Buffer.from(secret, 'base64'), format: 'der', type: 'pkcs8' });
    } catch {
      throw new RunnerFileError('file-unsafe', `${where} is not a PKCS#8 private key`);
    }
    return ed25519Of(key, where);
  }
}

/** An `actions-ephemeral` run's store: this process's memory, gone with it. */
export class MemoryRoleKeyStore implements RoleKeyStore {
  readonly kind = 'memory' as const;
  private readonly keys = new Map<ReviewJobRole, KeyObject>();

  async load(role: ReviewJobRole): Promise<KeyObject | null> {
    return this.keys.get(role) ?? null;
  }

  async save(role: ReviewJobRole, key: KeyObject, options: { readonly replace: boolean }): Promise<void> {
    assertPrivate(key);
    if (this.keys.has(role) && !options.replace) {
      throw new RunnerFileError('file-exists', `a ${role} key is already held`);
    }
    this.keys.set(role, key);
  }
}

/** The persistent store of an enrolled runner's home: its keychain where the runner key's would be, else `keys/`. */
export async function openRoleKeyStore(
  home: string,
  deps: RunnerKeyDeps = hostKeyStoreDeps(),
): Promise<RoleKeyStore> {
  const keychain = await keyStoreKeychainOf(deps);
  return keychain === null ? new FileRoleKeyStore(home) : new KeychainRoleKeyStore(home, keychain);
}
