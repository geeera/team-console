import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ACCOUNT_ID, RUNNER_ID } from '../testing/fake-console';
import {
  apiOriginOf,
  configPathOf,
  loadRunnerConfig,
  parseRunnerConfig,
  runnerHomeOf,
  runnerKeyPathOf,
  saveRunnerConfig,
  updatePolicyOf,
  updateRunnerConfig,
  watchSettingsOf,
  WATCH_DEFAULTS,
  type RunnerConfig,
} from './config';
import { RunnerFileError, readPrivateFile, writePrivateFile } from './private-files';
import { generateRunnerKey, loadRunnerKey, saveRunnerKey } from './runner-key';

const config: RunnerConfig = {
  schema: 1,
  apiUrl: 'https://team-console-dev.geeera.workers.dev',
  runnerId: RUNNER_ID,
  accountId: ACCOUNT_ID,
  name: 'Owner Mac',
  audience: 'team-console:dev',
  allowedProjects: ['team-console'],
  pollSeconds: 60,
  backend: 'user',
};

const modeOf = async (path: string): Promise<number> => (await stat(path)).mode & 0o777;

describe('runner config (ADR 0008 decision 2, threat model C4 row 1)', () => {
  let parent: string;
  let home: string;

  beforeEach(async () => {
    parent = await mkdtemp(join(tmpdir(), 'tcr-config-'));
    home = join(parent, 'home');
    await mkdir(home, { mode: 0o700 });
  });

  afterEach(async () => {
    await rm(parent, { recursive: true, force: true });
  });

  describe('TC_RUNNER_HOME', () => {
    it('defaults to ~/.team-console-runner', () => {
      expect(runnerHomeOf({}, '/Users/someone')).toBe('/Users/someone/.team-console-runner');
      expect(runnerHomeOf({ TC_RUNNER_HOME: '' }, '/Users/someone')).toBe(
        '/Users/someone/.team-console-runner',
      );
    });

    it('takes an absolute TC_RUNNER_HOME', () => {
      expect(runnerHomeOf({ TC_RUNNER_HOME: '/var/lib/tcrunner' }, '/Users/someone')).toBe(
        '/var/lib/tcrunner',
      );
    });

    it('refuses a relative TC_RUNNER_HOME', () => {
      expect(() => runnerHomeOf({ TC_RUNNER_HOME: 'runner-home' }, '/Users/someone')).toThrow(
        RunnerFileError,
      );
    });

    it.each([0o770, 0o777, 0o720, 0o702])(
      'refuses a home with mode %o (group/world-writable)',
      async (mode) => {
        await saveRunnerConfig(home, config);
        await chmod(home, mode);
        await expect(loadRunnerConfig(home)).rejects.toMatchObject({ problem: 'home-unsafe' });
      },
    );

    it('refuses a home that is a symlink', async () => {
      const link = join(parent, 'link');
      await symlink(home, link);
      await expect(loadRunnerConfig(link)).rejects.toMatchObject({ problem: 'home-unsafe' });
    });

    it.each([0o700, 0o750, 0o755])('accepts a home with mode %o (not writable by others)', async (mode) => {
      await saveRunnerConfig(home, config);
      await chmod(home, mode);
      await expect(loadRunnerConfig(home)).resolves.toEqual(config);
    });
  });

  describe('config.json', () => {
    it('is written 0600 and read back as it was', async () => {
      await saveRunnerConfig(home, config);
      expect(await modeOf(configPathOf(home))).toBe(0o600);
      await expect(loadRunnerConfig(home)).resolves.toEqual(config);
    });

    it('is never overwritten', async () => {
      await saveRunnerConfig(home, config);
      await expect(saveRunnerConfig(home, { ...config, name: 'Other' })).rejects.toMatchObject({
        problem: 'file-exists',
      });
      expect(JSON.parse(await readFile(configPathOf(home), 'utf8'))).toMatchObject({ name: 'Owner Mac' });
    });

    it('is changed in place by updateRunnerConfig: judged again, 0600, nothing left beside it', async () => {
      await saveRunnerConfig(home, config);
      const toolchain = { path: '/opt/homebrew/bin:/usr/bin:/bin', claude: '/opt/homebrew/bin/claude' };
      await expect(updateRunnerConfig(home, (current) => ({ ...current, toolchain }))).resolves.toMatchObject(
        { toolchain },
      );
      await expect(loadRunnerConfig(home)).resolves.toEqual({ ...config, toolchain });
      expect(await modeOf(configPathOf(home))).toBe(0o600);
      expect(await readdir(home)).toEqual(['config.json']);
    });

    it('refuses an update the parser would refuse, leaving the file as it was', async () => {
      await saveRunnerConfig(home, config);
      await expect(
        updateRunnerConfig(home, (current) => ({ ...current, toolchain: { path: 'relative' } })),
      ).rejects.toMatchObject({ problem: 'config-invalid' });
      await expect(loadRunnerConfig(home)).resolves.toEqual(config);
    });

    it('updateRunnerConfig refuses a config that is a symlink and never writes through it', async () => {
      const elsewhere = join(parent, 'elsewhere.json');
      await writeFile(elsewhere, JSON.stringify(config), { mode: 0o600 });
      await symlink(elsewhere, configPathOf(home));
      await expect(updateRunnerConfig(home, (current) => current)).rejects.toMatchObject({
        problem: 'file-unsafe',
      });
      expect(JSON.parse(await readFile(elsewhere, 'utf8'))).toEqual(config);
      expect((await lstat(configPathOf(home))).isSymbolicLink()).toBe(true);
    });

    it.each([0o640, 0o604, 0o644, 0o660, 0o666])('refuses a config with mode %o', async (mode) => {
      await saveRunnerConfig(home, config);
      await chmod(configPathOf(home), mode);
      await expect(loadRunnerConfig(home)).rejects.toMatchObject({ problem: 'file-unsafe' });
    });

    it('refuses a config that is a symlink', async () => {
      const elsewhere = join(parent, 'elsewhere.json');
      await writeFile(elsewhere, JSON.stringify(config), { mode: 0o600 });
      await symlink(elsewhere, configPathOf(home));
      await expect(loadRunnerConfig(home)).rejects.toMatchObject({ problem: 'file-unsafe' });
    });

    it('says the config is missing on a home that was never enrolled', async () => {
      await expect(loadRunnerConfig(home)).rejects.toMatchObject({ problem: 'file-missing' });
    });

    it('refuses a config that is not JSON', async () => {
      await writePrivateFile(configPathOf(home), '{ not json');
      await expect(loadRunnerConfig(home)).rejects.toMatchObject({ problem: 'config-invalid' });
    });

    it.each<[string, Record<string, unknown>]>([
      ['an unknown key', { extra: true }],
      ['another schema', { schema: 2 }],
      ['a plain-http origin off loopback', { apiUrl: 'http://console.example' }],
      ['an origin with a path', { apiUrl: 'https://console.example/api' }],
      ['a runner id that is not a ULID', { runnerId: 'runner-1' }],
      ['an account id that is not a ULID', { accountId: 'owner' }],
      ['an empty name', { name: '' }],
      ['an audience of another shape', { audience: 'other:dev' }],
      ['a project that is not a slug', { allowedProjects: ['../x'] }],
      ['a poll interval below 5 s', { pollSeconds: 1 }],
      ['the actions-ephemeral backend', { backend: 'actions-ephemeral' }],
      ['an unknown backend', { backend: 'vm' }],
    ])('refuses %s', (_label, change) => {
      expect(() => parseRunnerConfig({ ...config, ...change })).toThrow(/config\.json/);
    });
  });

  describe('the console origin', () => {
    it.each([
      ['https://team-console-dev.geeera.workers.dev', 'https://team-console-dev.geeera.workers.dev'],
      ['https://console.example/', 'https://console.example'],
      ['https://console.example:8443', 'https://console.example:8443'],
      ['http://127.0.0.1:22300', 'http://127.0.0.1:22300'],
      ['http://localhost:8787', 'http://localhost:8787'],
      ['http://[::1]:8787', 'http://[::1]:8787'],
    ])('accepts %s', (value, origin) => {
      expect(apiOriginOf(value)).toBe(origin);
    });

    it.each([
      'http://console.example',
      'http://192.168.1.10:8787',
      'ftp://console.example',
      'https://user:pass@console.example',
      'https://console.example/api/v1',
      'https://console.example?x=1',
      'https://console.example#x',
      'console.example',
      '',
      'javascript:alert(1)',
    ])('refuses %s', (value) => {
      expect(apiOriginOf(value)).toBeNull();
    });
  });

  describe('runner key (keys/runner.key)', () => {
    it('is written 0600 in a 0700 keys directory and loads as the same Ed25519 key', async () => {
      const key = generateRunnerKey();
      await saveRunnerKey(home, key.privateKey);

      expect(await modeOf(runnerKeyPathOf(home))).toBe(0o600);
      expect(await modeOf(join(home, 'keys'))).toBe(0o700);
      expect((await readFile(runnerKeyPathOf(home), 'utf8')).startsWith('-----BEGIN PRIVATE KEY-----')).toBe(
        true,
      );
      const loaded = await loadRunnerKey(home);
      expect(loaded.asymmetricKeyType).toBe('ed25519');
      expect(loaded.export({ format: 'jwk' }).x).toBe(key.publicJwk.x);
    });

    it('posts only the public half: kty, crv and x, never d', () => {
      const { publicJwk } = generateRunnerKey();
      expect(Object.keys(publicJwk).sort()).toEqual(['crv', 'kty', 'x']);
      expect(publicJwk).toMatchObject({ kty: 'OKP', crv: 'Ed25519' });
    });

    it('is never replaced', async () => {
      await saveRunnerKey(home, generateRunnerKey().privateKey);
      await expect(saveRunnerKey(home, generateRunnerKey().privateKey)).rejects.toMatchObject({
        problem: 'file-exists',
      });
    });

    it.each([0o640, 0o604, 0o644])('refuses a key with mode %o', async (mode) => {
      await saveRunnerKey(home, generateRunnerKey().privateKey);
      await chmod(runnerKeyPathOf(home), mode);
      await expect(loadRunnerKey(home)).rejects.toMatchObject({ problem: 'file-unsafe' });
    });

    it('refuses a keys directory others can write', async () => {
      await mkdir(join(home, 'keys'), { mode: 0o700 });
      await chmod(join(home, 'keys'), 0o777);
      await expect(saveRunnerKey(home, generateRunnerKey().privateKey)).rejects.toMatchObject({
        problem: 'home-unsafe',
      });
    });

    it('refuses a file that is not an Ed25519 private key, without quoting it', async () => {
      await mkdir(join(home, 'keys'), { mode: 0o700 });
      await writePrivateFile(runnerKeyPathOf(home), 'not a key at all');
      const failure = loadRunnerKey(home);
      await expect(failure).rejects.toMatchObject({ problem: 'file-unsafe' });
      await expect(failure).rejects.not.toThrow(/not a key at all/);
    });
  });

  describe('private files', () => {
    it('writes 0600 even under a permissive umask', async () => {
      const previous = process.umask(0o000);
      try {
        await writePrivateFile(join(home, 'f'), 'x');
      } finally {
        process.umask(previous);
      }
      expect(await modeOf(join(home, 'f'))).toBe(0o600);
    });

    it('refuses to read a directory as a file', async () => {
      await mkdir(join(home, 'd'));
      await expect(readPrivateFile(join(home, 'd'))).rejects.toMatchObject({ problem: 'file-unsafe' });
    });
  });

  describe('job settings (ADR 0008 decisions 4, 5, 7, 8)', () => {
    const settings = {
      credential: { kind: 'api-key', file: 'credentials/anthropic.key' },
      toolchain: { path: '/opt/homebrew/bin:/usr/bin:/bin', claude: '/opt/homebrew/bin/claude' },
      env: { passthrough: ['PT_TEAM_APP_ID'] },
      repositories: {
        'team-console': 'https://github.com/geeera/team-console.git',
        local: '/srv/repos/local',
      },
    };

    it('accepts them and keeps them through a save', async () => {
      expect(parseRunnerConfig({ ...config, ...settings })).toEqual({ ...config, ...settings });
      await saveRunnerConfig(home, parseRunnerConfig({ ...config, ...settings }));
      await expect(loadRunnerConfig(home)).resolves.toEqual({ ...config, ...settings });
    });

    it.each([
      ['credential', { kind: 'api-key', file: '/etc/passwd' }],
      ['toolchain', { path: 'relative/bin' }],
      ['toolchain', { path: '/usr/bin', claude: '--dangerous' }],
      ['env', { passthrough: 'PT_TEAM_APP_ID' }],
      ['repositories', { 'team-console': 'https://user:pass@example.com/x.git' }],
      ['repositories', { 'team-console': 'ssh://example.com/x/y.git' }],
      ['repositories', { 'Not A Slug': 'https://example.com/x.git' }],
      ['update', { policy: 'always' }],
      ['update', { policy: 'auto', channel: 'beta' }],
      ['update', 'auto'],
    ])('refuses %s = %j', (key, value) => {
      expect(() => parseRunnerConfig({ ...config, [key]: value })).toThrow(RunnerFileError);
    });

    it('refuses the removed per-runner roles override and says why (ADR 0009 "Migration" 4)', () => {
      const parse = (): unknown =>
        parseRunnerConfig({ ...config, roles: { reviewer: { model: 'claude-opus-5-5' } } });
      expect(parse).toThrow(RunnerFileError);
      expect(parse).toThrow(/roles is no longer read: .*team configuration in the console/);
    });
  });

  describe('watch (#1320)', () => {
    it('defaults to a 300k threshold and 3 restarts, and takes values within the bounds', () => {
      expect(WATCH_DEFAULTS).toEqual({
        contextTokens: 300_000,
        maxRestarts: 3,
        silentMinutes: 10,
        stallMinutes: 20,
        maxNudges: 2,
      });
      expect(watchSettingsOf(parseRunnerConfig(config))).toEqual(WATCH_DEFAULTS);
      const parsed = parseRunnerConfig({ ...config, watch: { contextTokens: 60_000, maxRestarts: 0 } });
      expect(parsed.watch).toEqual({ contextTokens: 60_000, maxRestarts: 0 });
      expect(watchSettingsOf(parseRunnerConfig({ ...config, watch: { maxRestarts: 5 } }))).toEqual({
        ...WATCH_DEFAULTS,
        maxRestarts: 5,
      });
      expect(parseRunnerConfig({ ...config, watch: { contextTokens: 2_000_000 } }).watch).toEqual({
        contextTokens: 2_000_000,
      });
    });

    it('takes the stall watcher’s keys within their bounds (#1320 S2)', () => {
      const watch = { silentMinutes: 5, stallMinutes: 15, maxNudges: 0 };
      expect(parseRunnerConfig({ ...config, watch }).watch).toEqual(watch);
      expect(
        watchSettingsOf(parseRunnerConfig({ ...config, watch: { stallMinutes: 120, maxNudges: 4 } })),
      ).toEqual({ ...WATCH_DEFAULTS, stallMinutes: 120, maxNudges: 4 });
      expect(parseRunnerConfig({ ...config, watch: { silentMinutes: 30, stallMinutes: 45 } }).watch).toEqual({
        silentMinutes: 30,
        stallMinutes: 45,
      });
    });

    it.each<[string, unknown]>([
      ['a threshold under 50k', { contextTokens: 49_999 }],
      ['a threshold over 2M', { contextTokens: 2_000_001 }],
      ['a fractional threshold', { contextTokens: 100_000.5 }],
      ['a string threshold', { contextTokens: '300000' }],
      ['more than 5 restarts', { maxRestarts: 6 }],
      ['negative restarts', { maxRestarts: -1 }],
      ['an unknown member', { maxRestarts: 1, nudge: true }],
      ['more than 4 nudges', { maxNudges: 5 }],
      ['negative nudges', { maxNudges: -1 }],
      ['a silence notice under 5 minutes', { silentMinutes: 4 }],
      ['a stall under the CLI’s 10-minute command cap', { stallMinutes: 10 }],
      ['a stall over 2 hours', { stallMinutes: 121 }],
      ['a silence notice at or after the stall', { silentMinutes: 20, stallMinutes: 20 }],
      ['a silence notice after the default stall', { silentMinutes: 30 }],
      ['fractional minutes', { stallMinutes: 20.5 }],
      ['a prototype member', JSON.parse('{"__proto__": {"maxRestarts": 99}}')],
      ['no object', 3],
    ])('refuses %s', (_label, watch) => {
      expect(() => parseRunnerConfig({ ...config, watch })).toThrow(/watch must be/);
    });
  });

  describe('update policy (ADR 0008 decision 10)', () => {
    it('defaults to notify', () => {
      expect(updatePolicyOf(parseRunnerConfig(config))).toBe('notify');
    });

    it.each(['off', 'notify', 'auto'] as const)('takes %s', (policy) => {
      expect(updatePolicyOf(parseRunnerConfig({ ...config, update: { policy } }))).toBe(policy);
    });
  });
});
