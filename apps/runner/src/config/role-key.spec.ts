import { createPublicKey } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeKeychain } from '../testing/fake-keychain';
import { canRead, type LocalUser } from '../testing/posix-access';
import { keysDirOf, roleKeyPathOf } from './config';
import { KEYCHAIN_SERVICE } from './keychain';
import { MemoryRoleKeyStore, openRoleKeyStore, roleKeyAccountOf } from './role-key';
import { RUNNER_KEY_STORE_ENV, generateRunnerKey, publicJwkOf, type RunnerKeyDeps } from './runner-key';

/**
 * Where role keys live (#1104): the runner key's store and pin, `keys/role-<role>.key` 0600 without a keychain, the
 * keychain item `role-key:<role>:<home>` with one, memory on `actions-ephemeral`.
 */

const linux: RunnerKeyDeps = {
  platform: 'linux',
  exec: async () => ({ code: 0, stdout: '', stderr: '' }),
  env: {},
};
const xOf = (key: Parameters<typeof publicJwkOf>[0]): string => publicJwkOf(key).x;

describe('role key store (#1104)', () => {
  let parent: string;
  let home: string;

  beforeEach(async () => {
    parent = await mkdtemp(join(tmpdir(), 'tcr-rk-'));
    home = join(parent, 'home');
    await mkdir(home, { mode: 0o700 });
  });

  afterEach(async () => {
    await rm(parent, { recursive: true, force: true });
  });

  describe('without a keychain: keys/role-<role>.key', () => {
    it('stores each role in its own 0600 file under a 0700 keys/ and loads the same key back', async () => {
      const store = await openRoleKeyStore(home, linux);
      expect(store.kind).toBe('file');
      const qa = generateRunnerKey().privateKey;
      const security = generateRunnerKey().privateKey;
      await store.save('qa', qa, { replace: false });
      await store.save('security', security, { replace: false });

      expect((await readdir(keysDirOf(home))).sort()).toEqual(['role-qa.key', 'role-security.key']);
      expect((await stat(keysDirOf(home))).mode & 0o777).toBe(0o700);
      expect((await stat(roleKeyPathOf(home, 'qa'))).mode & 0o777).toBe(0o600);
      const loaded = await store.load('qa');
      expect(loaded === null ? null : xOf(loaded)).toBe(xOf(qa));
      expect(await store.load('reviewer')).toBeNull();
    });

    it('never replaces a key unless asked, and then replaces it whole', async () => {
      const store = await openRoleKeyStore(home, linux);
      const first = generateRunnerKey().privateKey;
      const second = generateRunnerKey().privateKey;
      await store.save('reviewer', first, { replace: false });
      await expect(store.save('reviewer', second, { replace: false })).rejects.toMatchObject({
        problem: 'file-exists',
      });
      await store.save('reviewer', second, { replace: true });
      const loaded = await store.load('reviewer');
      expect(loaded === null ? null : xOf(loaded)).toBe(xOf(second));
    });

    it('refuses a key file anyone else can read, or one that is no Ed25519 key', async () => {
      const store = await openRoleKeyStore(home, linux);
      await store.save('qa', generateRunnerKey().privateKey, { replace: false });
      await chmod(roleKeyPathOf(home, 'qa'), 0o644);
      await expect(store.load('qa')).rejects.toMatchObject({ name: 'RunnerFileError' });
      await writeFile(roleKeyPathOf(home, 'security'), 'not a key', { mode: 0o600 });
      await expect(store.load('security')).rejects.toMatchObject({ problem: 'file-unsafe' });
    });

    it('`user` backend: the file is unreadable by _tcjob, a uid in the job group, under the 0710 home', async () => {
      // The `user` layout: the runner home 0710 owned by _tcrunner, its group the job group, so _tcjob may pass
      // through it to its own `jobs/<id>/sock` (0750) and nothing else.
      await chmod(home, 0o710);
      const store = await openRoleKeyStore(home, linux);
      await store.save('security', generateRunnerKey().privateKey, { replace: false });
      const homeInfo = await stat(home);
      const tcjob: LocalUser = { uid: homeInfo.uid + 4242, gids: [homeInfo.gid] };

      expect(await canRead(home, roleKeyPathOf(home, 'security'), tcjob)).toBe(false);
      expect(await canRead(home, roleKeyPathOf(home, 'security'), { uid: homeInfo.uid, gids: [] })).toBe(
        true,
      );
      // The control: what the job group is meant to reach stays reachable, so the false above is the keys' own.
      const shared = join(home, 'jobs', 'sock');
      await mkdir(shared, { recursive: true, mode: 0o750 });
      await chmod(join(home, 'jobs'), 0o750);
      await writeFile(join(shared, 'probe'), '', { mode: 0o640 });
      expect(await canRead(home, join(shared, 'probe'), tcjob)).toBe(true);
    });

    it('`TC_RUNNER_KEY_STORE=file` keeps a macOS user with a keychain on files too', async () => {
      const keychainFile = join(parent, 'login.keychain-db');
      await writeFile(keychainFile, '');
      const fake = fakeKeychain({ defaultKeychain: keychainFile });
      const store = await openRoleKeyStore(home, {
        platform: 'darwin',
        exec: fake.exec,
        env: { [RUNNER_KEY_STORE_ENV]: 'file' },
      });
      expect(store.kind).toBe('file');
      expect(fake.calls).toEqual([]);
    });
  });

  describe('with a macOS user keychain', () => {
    it('keeps one item per role and home, writes no key file, and replaces only when asked', async () => {
      const keychainFile = join(parent, 'login.keychain-db');
      await writeFile(keychainFile, '');
      const fake = fakeKeychain({ defaultKeychain: keychainFile });
      const store = await openRoleKeyStore(home, { platform: 'darwin', exec: fake.exec, env: {} });
      expect(store.kind).toBe('keychain');
      const first = generateRunnerKey().privateKey;
      await store.save('qa', first, { replace: false });

      const account = await roleKeyAccountOf(home, 'qa');
      expect(account).toMatch(/^role-key:qa:\//);
      expect(fake.items.has(`${keychainFile}\0${KEYCHAIN_SERVICE}\0${account}`)).toBe(true);
      await expect(stat(keysDirOf(home))).rejects.toMatchObject({ code: 'ENOENT' });
      // The secret travels on stdin only, never in argv.
      const secret = fake.items.get(`${keychainFile}\0${KEYCHAIN_SERVICE}\0${account}`) ?? '';
      expect(fake.calls.some((call) => call.args.join(' ').includes(secret))).toBe(false);

      const loaded = await store.load('qa');
      expect(loaded === null ? null : xOf(loaded)).toBe(xOf(first));
      const second = generateRunnerKey().privateKey;
      await expect(store.save('qa', second, { replace: false })).rejects.toMatchObject({
        problem: 'file-exists',
      });
      await store.save('qa', second, { replace: true });
      const replaced = await store.load('qa');
      expect(replaced === null ? null : xOf(replaced)).toBe(xOf(second));
    });

    it('refuses rather than falls back when the keychain does not keep the item', async () => {
      const keychainFile = join(parent, 'login.keychain-db');
      await writeFile(keychainFile, '');
      const fake = fakeKeychain({ defaultKeychain: keychainFile, dropAdds: true });
      const store = await openRoleKeyStore(home, { platform: 'darwin', exec: fake.exec, env: {} });
      await expect(
        store.save('reviewer', generateRunnerKey().privateKey, { replace: false }),
      ).rejects.toMatchObject({
        problem: 'key-unavailable',
      });
      await expect(stat(keysDirOf(home))).rejects.toMatchObject({ code: 'ENOENT' });
    });
  });

  describe('actions-ephemeral: memory only', () => {
    it('holds the key in this process and writes nothing anywhere', async () => {
      const store = new MemoryRoleKeyStore();
      const key = generateRunnerKey().privateKey;
      await store.save('reviewer', key, { replace: false });
      expect(await store.load('reviewer')).toBe(key);
      await expect(store.save('reviewer', key, { replace: false })).rejects.toMatchObject({
        problem: 'file-exists',
      });
      expect(await readdir(home)).toEqual([]);
    });

    it('takes a private Ed25519 key only', async () => {
      const store = new MemoryRoleKeyStore();
      const { privateKey } = generateRunnerKey();
      await expect(store.save('qa', createPublicKey(privateKey), { replace: false })).rejects.toBeInstanceOf(
        TypeError,
      );
    });
  });
});
