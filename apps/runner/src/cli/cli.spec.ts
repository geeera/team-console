import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ACCOUNT_ID,
  RUNNER_ID,
  fakeConsole,
  json,
  problem,
  sentinels,
  type FakeAnswer,
} from '../testing/fake-console';
import type { RunnerKeyDeps } from '../config/runner-key';
import type { Exec } from '../host/exec';
import { fakeKeychain } from '../testing/fake-keychain';
import type { InstallHost } from '../install/install';
import type { SetupHost } from '../setup/self-check';
import { RUNNER_VERSION } from '../version';
import type { Confirm } from './confirm';
import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, runCli } from './cli';

describe('team-console-runner CLI', () => {
  let parent: string;
  let out: string[];
  let err: string[];

  beforeEach(async () => {
    parent = await mkdtemp(join(tmpdir(), 'tcr-cli-'));
    out = [];
    err = [];
  });

  afterEach(async () => {
    await rm(parent, { recursive: true, force: true });
  });

  function run(
    argv: readonly string[],
    answer: FakeAnswer = () => json(500, {}),
    extra: {
      env?: Record<string, string>;
      readCodeLine?: () => Promise<string>;
      keys?: RunnerKeyDeps;
      confirm?: Confirm;
    } = {},
  ) {
    const fake = fakeConsole(answer);
    const exit = runCli(argv, {
      env: { TC_RUNNER_HOME: join(parent, 'home'), ...extra.env },
      ...(extra.readCodeLine === undefined ? {} : { readCodeLine: extra.readCodeLine }),
      ...(extra.confirm === undefined ? {} : { confirm: extra.confirm }),
      ...(extra.keys === undefined ? {} : { keys: extra.keys }),
      homeDir: parent,
      host: { os: 'linux', arch: 'x64', hostname: 'ci' },
      fetch: fake.fetch,
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
    });
    return { exit, requests: fake.requests };
  }

  const enrolArgs = [
    'enrol',
    '--url',
    'http://127.0.0.1:22300',
    '--code',
    sentinels.enrolmentCode,
    '--backend',
    'none',
  ];

  it('enrols and says where the config is, without printing the code', async () => {
    // `runEnrol` has no hook to inject a fake keychain (unlike enrol.spec.ts / runner-key.spec.ts), so the real
    // store is chosen by `process.env.TC_RUNNER_KEY_STORE` (hostDeps(), not CliDeps.env). Pinned here explicitly
    // (#676) so the assertion on the key's location does not depend on whether this host has a usable keychain —
    // it must read "file" on every platform, not just under the suite-wide default in vitest.config.mts.
    const previousStore = process.env['TC_RUNNER_KEY_STORE'];
    process.env['TC_RUNNER_KEY_STORE'] = 'file';
    try {
      const { exit } = run(enrolArgs, () =>
        json(201, {
          runnerId: RUNNER_ID,
          accountId: ACCOUNT_ID,
          name: 'CI box',
          audience: 'team-console:local',
          projectScope: 'selected',
          allowedProjects: [],
          pollSeconds: 60,
        }),
      );

      expect(await exit).toBe(EXIT_OK);
      expect(out.join('\n')).toContain(`Enrolled "CI box" (${RUNNER_ID})`);
      expect(out.join('\n')).toContain('no projects yet');
      expect(out.join('\n')).toMatch(/the key is in .*keys[\\/]runner\.key/);
      expect([...out, ...err].join('\n')).not.toContain(sentinels.enrolmentCode);
    } finally {
      if (previousStore === undefined) {
        delete process.env['TC_RUNNER_KEY_STORE'];
      } else {
        process.env['TC_RUNNER_KEY_STORE'] = previousStore;
      }
    }
  });

  const enrolled = (): ReturnType<FakeAnswer> =>
    json(201, {
      runnerId: RUNNER_ID,
      accountId: ACCOUNT_ID,
      name: 'CI box',
      audience: 'team-console:local',
      projectScope: 'selected',
      allowedProjects: [],
      pollSeconds: 60,
    });
  describe('the key location in the enrol confirmation (#677)', () => {
    async function keychainDeps() {
      const keychainFile = join(parent, 'login.keychain-db');
      await writeFile(keychainFile, '');
      return fakeKeychain({ defaultKeychain: keychainFile });
    }

    it('names the keychain item when the key is in the keychain', async () => {
      const fake = await keychainDeps();
      const { exit } = run(enrolArgs, enrolled, { keys: { platform: 'darwin', exec: fake.exec, env: {} } });

      expect(await exit).toBe(EXIT_OK);
      expect(out.join('\n')).toMatch(
        /the key is in the keychain item runner-key:.* in .*login\.keychain-db\./,
      );
    });

    it('stays enrolled and says the location is unknown, not the home, when the lookup then fails', async () => {
      const fake = await keychainDeps();
      let enrolledLineSeen = false;
      // The keychain works for the write and breaks right after the "Enrolled" line, before the location lookup.
      const exec: Exec = async (command, args, options) => {
        if (enrolledLineSeen) {
          throw new Error('keychain went away');
        }
        return await fake.exec(command, args, options);
      };
      const exit = await runCli(enrolArgs, {
        env: { TC_RUNNER_HOME: join(parent, 'home') },
        homeDir: parent,
        host: { os: 'linux', arch: 'x64', hostname: 'ci' },
        fetch: fakeConsole(enrolled).fetch,
        stdout: (line) => {
          out.push(line);
          enrolledLineSeen ||= line.startsWith('Enrolled ');
        },
        stderr: (line) => err.push(line),
        keys: { platform: 'darwin', exec, env: {} },
      });

      expect(exit).toBe(EXIT_OK);
      expect(out.join('\n')).toContain('Enrolled "CI box"');
      expect(out).toContain(
        `Config is in ${join(parent, 'home')}; the key is in a location that could not be determined (the runner key's keychain: keychain went away).`,
      );
      expect(err.join('\n')).not.toContain('enrol failed');
    });
  });

  const codeless = ['enrol', '--url', 'http://127.0.0.1:22300', '--backend', 'none'];

  it.each([
    ['TC_ENROL_CODE', codeless, { env: { TC_ENROL_CODE: sentinels.enrolmentCode } }],
    [
      '--code - (stdin)',
      [...codeless, '--code', '-'],
      { readCodeLine: async () => await Promise.resolve(sentinels.enrolmentCode) },
    ],
  ])('enrols with the code from %s, which is never in argv (#582)', async (_, argv, extra) => {
    const { exit, requests } = run(argv, enrolled, extra);

    expect(await exit).toBe(EXIT_OK);
    expect(argv).not.toContain(sentinels.enrolmentCode);
    expect(requests).toHaveLength(1);
    expect(JSON.parse(requests[0]?.body ?? '{}')).toMatchObject({ code: sentinels.enrolmentCode });
    expect([...out, ...err].join('\n')).not.toContain(sentinels.enrolmentCode);
  });

  it('warns on stderr when the code is an argument, without echoing it', async () => {
    const { exit } = run(enrolArgs, enrolled);
    expect(await exit).toBe(EXIT_OK);
    expect(err.join('\n')).toMatch(
      /^warning: --code <value> .* ps; use TC_ENROL_CODE or --code - instead\.$/m,
    );
    expect(err.join('\n')).not.toContain(sentinels.enrolmentCode);
  });

  it('refuses --code together with TC_ENROL_CODE before any request', async () => {
    const { exit, requests } = run(enrolArgs, enrolled, { env: { TC_ENROL_CODE: sentinels.enrolmentCode } });
    expect(await exit).toBe(EXIT_USAGE);
    expect(err.join('\n')).toMatch(/not both/);
    expect(requests).toEqual([]);
  });

  it('does not read stdin when a flag is missing', async () => {
    let read = false;
    const { exit } = run(['enrol', '--url', 'http://127.0.0.1:22300', '--code', '-'], enrolled, {
      readCodeLine: async () => {
        read = true;
        return await Promise.resolve(sentinels.enrolmentCode);
      },
    });
    expect(await exit).toBe(EXIT_USAGE);
    expect(read).toBe(false);
  });

  it.each([
    [401, 'enrolment-code-invalid', /wrong, already used or expired/],
    [422, 'runner-isolation-none', /choose --backend container or user/],
    [429, 'rate-limited', /wait a minute/],
    [403, 'account-suspended', /403 \(account-suspended\)/],
  ])('reports %i %s in words and exits 1', async (status, slug, message) => {
    const { exit } = run(enrolArgs, () => problem(status, slug));

    expect(await exit).toBe(EXIT_FAILED);
    expect(err.join('\n')).toMatch(message);
    expect(err.join('\n')).not.toContain(sentinels.enrolmentCode);
  });

  it('reports an unreachable console without its error text', async () => {
    const { exit } = run(enrolArgs, () => {
      throw new TypeError('fetch failed');
    });
    expect(await exit).toBe(EXIT_FAILED);
    expect(err.join('\n')).toContain('could not be reached');
  });

  it.each([
    [['enrol'], /needs --url, --backend and the code/],
    [['enrol', '--url', 'https://x.example', '--code', 'tce_x'], /needs --url, --backend and the code/],
    [['enrol', '--url', 'https://x.example', '--backend', 'none'], /needs --url, --backend and the code/],
    [['enrol', '--token', 'x'], /Unknown option/],
    [['enrol', 'positional'], /Unexpected argument|positional/i],
    [
      ['enrol', '--url', 'http://console.example', '--code', sentinels.enrolmentCode, '--backend', 'user'],
      /--url must be/,
    ],
    [['frobnicate'], /Unknown command "frobnicate"/],
  ])('exits 2 with usage for %j', async (argv, message) => {
    const { exit, requests } = run(argv);
    expect(await exit).toBe(EXIT_USAGE);
    expect(err.join('\n')).toMatch(message);
    expect(requests).toEqual([]);
  });

  it('prints its version', async () => {
    expect(await run(['version']).exit).toBe(EXIT_OK);
    expect(out).toEqual([RUNNER_VERSION]);
  });

  it('prints usage for help (0) and for no command (2)', async () => {
    expect(await run(['--help']).exit).toBe(EXIT_OK);
    expect(await run([]).exit).toBe(EXIT_USAGE);
    expect(out.join('\n')).toContain(
      'enrol --url <console origin> --backend container|user|none [--code -] [--enrolment <request id>]',
    );
  });

  it('refuses run without --loop and run-once with arguments', async () => {
    expect(await run(['run']).exit).toBe(EXIT_USAGE);
    expect(await run(['run', '--forever']).exit).toBe(EXIT_USAGE);
    expect(await run(['run-once', '--loop']).exit).toBe(EXIT_USAGE);
    expect(err.join('\n')).toContain('run needs --loop');
  });

  // #772: a node path that broke shows in logs/runner.log instead of a silent KeepAlive loop.
  it('run --loop logs the node it runs as paths only, before anything can fail', async () => {
    const exit = await runCli(['run', '--loop'], {
      env: { TC_RUNNER_HOME: join(parent, 'home'), TC_ENROL_CODE: sentinels.enrolmentCode },
      homeDir: parent,
      host: { os: 'linux', arch: 'x64', hostname: 'ci' },
      fetch: fakeConsole(() => json(500, {})).fetch,
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
      argv0: '/opt/homebrew/opt/node/bin/node',
      execPath: '/opt/homebrew/Cellar/node/26.0.0/bin/node',
    });
    expect(exit).toBe(EXIT_FAILED);
    expect(out[0]).toBe(
      `team-console-runner ${RUNNER_VERSION} starting with node /opt/homebrew/opt/node/bin/node (/opt/homebrew/Cellar/node/26.0.0/bin/node)`,
    );
    expect([...out, ...err].join('\n')).not.toContain(sentinels.enrolmentCode);
    expect(out.join('\n')).not.toContain(parent);
  });

  it('run-once logs no node line', async () => {
    await run(['run-once']).exit;
    expect(out.join('\n')).not.toContain('starting with node');
  });

  it('fails run-once on a home that was never enrolled, touching no network', async () => {
    const { exit, requests } = run(['run-once']);
    expect(await exit).toBe(EXIT_FAILED);
    expect(err.join('\n')).toMatch(/^run failed: /);
    expect(requests).toEqual([]);
  });

  it('refuses enrol with a credential the backend may not use, before any request (RR11)', async () => {
    const { exit, requests } = run([
      ...enrolArgs.slice(0, -2),
      '--backend',
      'container',
      '--credential',
      'setup-token',
    ]);
    expect(await exit).toBe(EXIT_USAGE);
    expect(err.join('\n')).toMatch(/--credential setup-token is not allowed with --backend container/);
    expect(requests).toEqual([]);
  });

  describe('repository accept (#1612)', () => {
    it('writes the address for the project and says so', async () => {
      const { exit } = run(enrolArgs, enrolled);
      expect(await exit).toBe(EXIT_OK);
      const confirm = async () => true;
      expect(await run(['repository', 'accept', 'app', 'acme/app'], undefined, { confirm }).exit).toBe(
        EXIT_OK,
      );
      const config = JSON.parse(await readFile(join(parent, 'home', 'config.json'), 'utf8')) as object;
      expect(config).toMatchObject({ repositories: { app: 'https://github.com/acme/app.git' } });
      expect(out.at(-1)).toBe('Jobs of app use acme/app from now on, and this computer accepts its owner.');
    });

    it('shows what this computer accepts now and what the yes adds, before it asks', async () => {
      expect(await run(enrolArgs, enrolled).exit).toBe(EXIT_OK);
      const yes = async () => true;
      await run(['repository', 'accept', 'app', 'acme/app'], undefined, { confirm: yes }).exit;
      out.length = 0;
      let shown: string[] = [];
      const confirm = async () => {
        shown = [...out];
        return false;
      };
      const before = await readFile(join(parent, 'home', 'config.json'), 'utf8');
      expect(await run(['repository', 'accept', 'app', 'umbrella/app'], undefined, { confirm }).exit).toBe(
        EXIT_FAILED,
      );
      expect(shown).toEqual([
        'Project app uses here now: https://github.com/acme/app.git',
        'GitHub owners accepted here now: acme',
        'You are about to accept: https://github.com/umbrella/app',
        'New projects may then use every repository of umbrella on this computer.',
      ]);
      expect(await readFile(join(parent, 'home', 'config.json'), 'utf8')).toBe(before);
    });

    it.each([
      ['no terminal to answer in', { confirm: async () => null }],
      ['no way to ask', {}],
    ])('refuses and changes nothing with %s', async (_, extra) => {
      expect(await run(enrolArgs, enrolled).exit).toBe(EXIT_OK);
      const before = await readFile(join(parent, 'home', 'config.json'), 'utf8');
      expect(await run(['repository', 'accept', 'app', 'acme/app'], undefined, extra).exit).toBe(EXIT_FAILED);
      expect(err.join('\n')).toContain('run it in a terminal. Nothing was changed.');
      expect(await readFile(join(parent, 'home', 'config.json'), 'utf8')).toBe(before);
    });

    it('runs as _tcrunner when root calls it on a Mac', async () => {
      const calls: (readonly string[])[] = [];
      const setupHost = {
        runAsRunner: async (args: readonly string[]) => {
          calls.push(args);
          return 0;
        },
      } as unknown as SetupHost;
      const exit = await runCli(['repository', 'accept', 'app', 'acme/app'], {
        env: {},
        homeDir: parent,
        host: { os: 'darwin', arch: 'arm64', hostname: 'mac' },
        platform: 'darwin',
        uid: 0,
        setupHost,
        fetch: fakeConsole(() => json(500, {})).fetch,
        stdout: (line) => out.push(line),
        stderr: (line) => err.push(line),
      });
      expect(exit).toBe(EXIT_OK);
      expect(calls).toEqual([['repository', 'accept', 'app', 'acme/app']]);
    });

    it.each([
      [['accept', 'app']],
      [['forget', 'app', 'acme/app']],
      [['accept', '../app', 'acme/app']],
      [['accept', 'app', 'https://elsewhere.example/app']],
      [['accept', 'app', 'acme/app.git']],
    ])('refuses %j', async (args) => {
      expect(await run(['repository', ...args]).exit).toBe(EXIT_USAGE);
    });
  });

  describe('install', () => {
    const fakeInstallHost = (): InstallHost & { applied: unknown[]; queried: string[] } => {
      const applied: unknown[] = [];
      const queried: string[] = [];
      return {
        platform: 'linux',
        uid: 1000,
        homeDir: '/home/me',
        exec: async (command, args) => {
          queried.push([command, ...args].join(' '));
          return { code: 0, stdout: '' };
        },
        stat: async () => null,
        realpath: async (path) => (path === '/usr/bin/node' ? '/usr/lib/node-v22/bin/node' : path),
        read: async () => null,
        apply: async (step) => {
          applied.push(step);
        },
        applied,
        queried,
      };
    };
    const installRun = (argv: readonly string[], host: InstallHost, argv0 = '/usr/bin/node') =>
      runCli(argv, {
        env: {},
        homeDir: '/home/me',
        host: { os: 'linux', arch: 'x64', hostname: 'ci' },
        fetch: fakeConsole(() => json(500, {})).fetch,
        stdout: (line) => out.push(line),
        stderr: (line) => err.push(line),
        prefix: '/opt/tcr',
        installHost: host,
        argv0,
        execPath: '/usr/lib/node-v22/bin/node',
      });

    // #772: the service runs node by the path it was started with, never its realpath.
    it.each([
      [
        'an absolute argv0 as given',
        '/usr/bin/node',
        'ExecStart=/usr/bin/node /opt/tcr/team-console-runner.mjs',
      ],
      ['the resolved path for a bare node', 'node', 'ExecStart=/usr/lib/node-v22/bin/node /opt/tcr/'],
    ])('writes %s into the service file', async (_, argv0, execStart) => {
      const host = fakeInstallHost();
      expect(
        await installRun(['install', '--backend', 'container', '--yes', '--image', image], host, argv0),
      ).toBe(EXIT_OK);
      const unit = host.applied.find(
        (step): step is { kind: 'write'; content: string } =>
          typeof step === 'object' && step !== null && 'kind' in step && step.kind === 'write',
      );
      expect(unit?.content).toContain(execStart);
    });
    const image = `ghcr.io/geeera/team-console-runner:0.1.0@sha256:${'c'.repeat(64)}`;

    it.each([
      [['install'], /exactly one of --dry-run or --yes/],
      [['install', '--backend', 'user'], /exactly one of --dry-run or --yes/],
      [['install', '--backend', 'user', '--dry-run', '--yes'], /exactly one of --dry-run or --yes/],
      [['install', '--backend', 'none', '--dry-run'], /--backend user\|container/],
      [['install', '--backend', 'container', '--dry-run', '--runtime', 'lxc'], /--runtime must be/],
      [['install', '--sudo'], /Unknown option/],
    ])('exits 2 with usage for %j', async (argv, message) => {
      const host = fakeInstallHost();
      expect(await installRun(argv, host)).toBe(EXIT_USAGE);
      expect(err.join('\n')).toMatch(message);
      expect(host.queried).toEqual([]);
    });

    it('--dry-run lists the steps and applies none', async () => {
      const host = fakeInstallHost();
      expect(
        await installRun(['install', '--backend', 'container', '--dry-run', '--image', image], host),
      ).toBe(EXIT_OK);
      expect(host.applied).toEqual([]);
      expect(out[0]).toMatch(/^Dry run, nothing changed\. With --yes these 4 steps run as you:$/);
      expect(out[1]).toBe(`  1. docker pull ${image}`);
    });

    it('--yes applies them; a refusal exits 1 with its reason', async () => {
      const host = fakeInstallHost();
      expect(await installRun(['install', '--backend', 'container', '--yes', '--image', image], host)).toBe(
        EXIT_OK,
      );
      expect(host.applied).toHaveLength(4);
      expect(await installRun(['install', '--backend', 'user', '--yes'], fakeInstallHost())).toBe(
        EXIT_FAILED,
      );
      expect(err.join('\n')).toMatch(/^install failed: .*run it with sudo/);
    });
  });

  describe('update (C11 rows 1–2, RR13)', () => {
    const NEWER = '99.0.0';

    async function enrolled(update?: { policy: string }): Promise<void> {
      const { exit } = run(enrolArgs, () =>
        json(201, {
          runnerId: RUNNER_ID,
          accountId: ACCOUNT_ID,
          name: 'CI box',
          audience: 'team-console:local',
          projectScope: 'selected',
          allowedProjects: [],
          pollSeconds: 60,
        }),
      );
      expect(await exit).toBe(EXIT_OK);
      if (update !== undefined) {
        const path = join(parent, 'home', 'config.json');
        const config = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
        await writeFile(path, JSON.stringify({ ...config, update }));
      }
      out.length = 0;
      err.length = 0;
    }

    function updateRun(argv: readonly string[], release: unknown, exec?: Exec) {
      const fake = fakeConsole(() => json(200, release));
      const exit = runCli(argv, {
        env: { TC_RUNNER_HOME: join(parent, 'home'), PATH: '/usr/bin:/bin' },
        homeDir: parent,
        host: { os: 'linux', arch: 'x64', hostname: 'ci' },
        fetch: fake.fetch,
        stdout: (line) => out.push(line),
        stderr: (line) => err.push(line),
        platform: 'linux',
        arch: 'x64',
        prefix: join(parent, 'prefix'),
        ...(exec === undefined ? {} : { updateExec: exec }),
      });
      return { exit, requests: fake.requests };
    }

    it('says a newer release is available with --check, installing nothing', async () => {
      await enrolled();
      const exec = vi.fn<Exec>();
      const { exit, requests } = updateRun(
        ['update', '--check'],
        { version: NEWER, minimumVersion: null },
        exec,
      );
      expect(await exit).toBe(EXIT_OK);
      expect(out.join('\n')).toContain(`${NEWER} is available (installed ${RUNNER_VERSION})`);
      expect(requests.map((request) => `${request.method} ${new URL(request.url).pathname}`)).toEqual([
        'GET /api/v1/runner/release',
      ]);
      expect(exec).not.toHaveBeenCalled();
    });

    it('refuses with policy off, asking the console nothing', async () => {
      await enrolled({ policy: 'off' });
      const { exit, requests } = updateRun(['update'], { version: NEWER, minimumVersion: null });
      expect(await exit).toBe(EXIT_FAILED);
      expect(err.join('\n')).toMatch(/^update refused: updates are off/);
      expect(requests).toEqual([]);
    });

    it('refuses a lower version than the installed one', async () => {
      await enrolled();
      const { exit } = updateRun(['update'], { version: '0.0.1', minimumVersion: null });
      expect(await exit).toBe(EXIT_FAILED);
      expect(err.join('\n')).toMatch(/never downgraded/);
    });

    it('refuses when gh is missing', async () => {
      await enrolled({ policy: 'auto' });
      const exec: Exec = async () => {
        throw Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' });
      };
      const { exit } = updateRun(['update'], { version: NEWER, minimumVersion: null }, exec);
      expect(await exit).toBe(EXIT_FAILED);
      expect(err.join('\n')).toMatch(/^update refused: .*could not run `gh`/);
    });

    it('takes no option but --check', async () => {
      expect(await updateRun(['update', '--force'], {}).exit).toBe(EXIT_USAGE);
      expect(await updateRun(['update', '--check', '--check'], {}).exit).toBe(EXIT_USAGE);
    });
  });
});
