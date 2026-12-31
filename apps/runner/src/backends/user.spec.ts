import { chmod, mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { GitError } from '../git/git';
import { assertCleanGitConfig } from '../git/git-config';
import {
  ExecTimeoutError,
  SYSTEM_PATH,
  type Exec,
  type ExecOptions,
  type ExecResult,
  type Spawn,
} from '../host/exec';
import { JobRegistry } from '../proxy/job-registry';
import { startJobSocket } from '../proxy/socket-server';
import { mayHoldReadToken } from '../jobs/repository-reader';
import { runCheck } from '../jobs/run-check';
import { CHECK_ID, JOB_ID, sentinels } from '../testing/fake-console';
import { recordingConsole } from '../testing/job-fixture';
import { BackendError, type LaunchSpec, type RunningJob } from './backend';
import { UserBackend, managedSettingsText } from './user';

/**
 * Threat model C3 cross-job rows (c), (d), (e) and L3 through a fake exec (never the real sudo on a developer
 * machine): the exact `sudo -u _tcjob job-exec` / `pgrep` sequence of a job, the refusal while a `_tcjob` process
 * remains, the sweep notice, the root-owned managed settings, and the socket reachable by the job group only (#584).
 */

const JOB_EXEC = '/usr/local/lib/team-console-runner/bin/job-exec';
const NODE_DIR = '/opt/homebrew/bin';
const SUDO = (mode: string): string => `/usr/bin/sudo -n -u _tcjob -- ${JOB_EXEC} ${mode}`;
const LEFT = (root: string): string => `/usr/bin/find ${root} -user _tcjob`;

interface Call {
  readonly line: string;
  readonly stdin: string | undefined;
  readonly env: ExecOptions['env'];
}

describe('user backend', () => {
  let home: string;
  let settings: string;
  let calls: Call[];
  let answers: Map<string, ExecResult[]>;
  let onCall: (line: string) => Promise<void>;
  const gid = process.getgid?.() ?? 0;
  const uid = process.getuid?.() ?? 0;

  const answer = (line: string, ...results: ExecResult[]): void => {
    answers.set(line, results);
  };
  const exec: Exec = async (command, args, options) => {
    const line = [command, ...args].join(' ');
    calls.push({ line, stdin: options?.stdin, env: options?.env });
    await onCall(line);
    const queued = answers.get(line);
    const next = queued !== undefined && queued.length > 1 ? queued.shift() : queued?.[0];
    return next ?? { code: 0, stdout: '' };
  };
  let exitJob: (status: { exitCode: number | null; signal: NodeJS.Signals | null }) => void;
  const spawn: Spawn = async (command, args, options) => {
    calls.push({ line: [command, ...args].join(' '), stdin: options.stdin, env: options.env });
    return {
      pid: 4242,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      exited: new Promise((resolve) => {
        exitJob = resolve;
      }),
    };
  };
  const backend = (
    overrides: { rootUid?: number; exec?: Exec; platform?: NodeJS.Platform } = {},
  ): UserBackend =>
    new UserBackend({
      home,
      jobExec: JOB_EXEC,
      nodeDir: NODE_DIR,
      managedSettingsPath: settings,
      exec: overrides.exec ?? exec,
      spawn,
      rootUid: overrides.rootUid ?? uid,
      platform: overrides.platform ?? 'linux',
      reapPauseMs: 0,
    });
  const spec = (sandbox: { home: string; tmp: string; clone: string }): LaunchSpec => ({
    command: 'claude',
    argv: ['-p', 'prompt'],
    env: { HOME: sandbox.home, TMPDIR: sandbox.tmp, TC_JOB_TOKEN: 'tcj_secret' },
    cwd: sandbox.clone,
    maxMinutes: 1,
    readOnly: { plugin: '/p', managedSettings: '/s' },
  });

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'r-'));
    await chmod(home, 0o710);
    settings = join(home, 'managed-settings.system.json');
    await writeFile(settings, managedSettingsText(), { mode: 0o644 });
    calls = [];
    answers = new Map();
    onCall = async () => undefined;
    answer('/usr/bin/id -g _tcjob', { code: 0, stdout: `${String(gid)}\n` });
    answer('/usr/bin/pgrep -u _tcjob', { code: 1, stdout: '' });
    answer('/usr/bin/pgrep -U _tcjob', { code: 1, stdout: '' });
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('has a job user of its own, so the runner’s git may hold a read token (#1695)', () => {
    expect(mayHoldReadToken(backend())).toBe(true);
  });

  it('runs the exact sudo/pkill/pgrep/sweep sequence around a job', async () => {
    answer(
      SUDO('sweep'),
      { code: 0, stdout: '' },
      { code: 0, stdout: '/private/tmp/planted\n/Users/Shared/x\n' },
      {
        code: 0,
        stdout: '',
      },
    );
    const user = backend();
    await user.preflight();
    const sandbox = await user.prepare({ jobId: JOB_ID, projectSlug: 'team-console' });
    await user.open(sandbox);
    const running = await user.launch(sandbox, spec(sandbox));
    exitJob({ exitCode: 0, signal: null });
    await running.exited;
    const notices = await user.settle();
    await user.cleanup(sandbox);

    expect(calls.map((call) => call.line)).toEqual([
      '/usr/bin/id -g _tcjob',
      SUDO('reap'),
      '/usr/bin/pgrep -u _tcjob',
      '/usr/bin/pgrep -U _tcjob',
      SUDO('scheduled'),
      SUDO('sweep'),
      '/usr/bin/pgrep -u _tcjob',
      '/usr/bin/pgrep -U _tcjob',
      SUDO('run'), // mkdir HOME and TMPDIR as _tcjob
      SUDO('run'), // the CLI
      SUDO('reap'),
      SUDO('sweep'),
      SUDO('reap'),
      SUDO(`wipe ${sandbox.root}`),
      LEFT(sandbox.root),
      SUDO('sweep'),
      '/usr/bin/pgrep -u _tcjob',
      '/usr/bin/pgrep -U _tcjob',
    ]);
    // sudo finds node for job-exec on this PATH; nothing of the runner's env goes along.
    expect(calls.filter((call) => call.line.startsWith('/usr/bin/sudo')).map((call) => call.env)).toEqual(
      Array.from({ length: 10 }, () => ({ PATH: `${NODE_DIR}:${SYSTEM_PATH}` })),
    );
    expect(JSON.parse(calls[8]?.stdin ?? '')).toEqual({
      command: '/bin/mkdir',
      argv: ['-m', '700', sandbox.home, sandbox.tmp],
      env: { PATH: SYSTEM_PATH },
      cwd: sandbox.root,
    });
    // The job's env and token travel on stdin only, never in argv.
    expect(JSON.parse(calls[9]?.stdin ?? '')).toEqual({
      command: 'claude',
      argv: ['-p', 'prompt'],
      env: { HOME: sandbox.home, TMPDIR: sandbox.tmp, TC_JOB_TOKEN: 'tcj_secret' },
      cwd: sandbox.clone,
    });
    expect(calls.map((call) => call.line).join('\n')).not.toContain('tcj_secret');
    expect(notices).toEqual([
      { sweep: 'removed', count: 2, paths: ['/private/tmp/planted', '/Users/Shared/x'] },
    ]);
    await expect(stat(sandbox.root)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('closes what earlier releases left open to the job user in the home (#1554)', async () => {
    await mkdir(join(home, 'work', 'demo'), { recursive: true });
    await chmod(join(home, 'work'), 0o750);
    const tree = join(home, 'plugin', 'abc');
    await mkdir(tree, { recursive: true });
    await writeFile(join(tree, 'README.md'), 'x', { mode: 0o444 });
    await chmod(tree, 0o555);
    await writeFile(join(home, 'managed-settings.json'), '{}', { mode: 0o444 });
    await backend().preflight();
    expect((await stat(join(home, 'work'))).mode & 0o777).toBe(0o700);
    expect((await stat(join(home, 'work', 'demo'))).isDirectory()).toBe(true);
    await expect(stat(join(home, 'plugin'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(join(home, 'managed-settings.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses to start a job while a _tcjob process remains after the pkill', async () => {
    answer('/usr/bin/pgrep -u _tcjob', { code: 0, stdout: '501\n502\n' });
    await expect(backend().preflight()).rejects.toThrow(/_tcjob process is still running \(pid 501, 502\)/);
    expect(calls.map((call) => call.line)).toEqual([
      '/usr/bin/id -g _tcjob',
      ...Array.from({ length: 3 }, () => [
        SUDO('reap'),
        '/usr/bin/pgrep -u _tcjob',
        '/usr/bin/pgrep -U _tcjob',
      ]).flat(),
    ]);
  });

  it('starts once a second reap has ended what the first one missed', async () => {
    answer('/usr/bin/pgrep -u _tcjob', { code: 0, stdout: '501\n' }, { code: 1, stdout: '' });
    await backend().preflight();
    expect(calls.filter((call) => call.line === SUDO('reap'))).toHaveLength(2);
  });

  it('sweeps again after ending what still ran after a job', async () => {
    const user = backend();
    const sandbox = await user.prepare({ jobId: JOB_ID, projectSlug: 'team-console' });
    await user.open(sandbox);
    answer('/usr/bin/pgrep -u _tcjob', { code: 0, stdout: '501\n' }, { code: 1, stdout: '' });
    calls.length = 0;
    await user.cleanup(sandbox);
    const steps = calls.map((call) => call.line).filter((line) => /(reap|sweep)$/.test(line));
    expect(steps).toEqual([SUDO('reap'), SUDO('sweep'), SUDO('reap'), SUDO('sweep')]);
  });

  describe('macOS’s own distnoted (#1554)', () => {
    const SIGNED = 0x26015b11;
    const PLIST = '/System/Library/LaunchAgents/com.apple.distnoted.xpc.agent.plist';
    const serviceOf = (changes: Record<string, string> = {}, more = ''): string => {
      const said = { path: PLIST, state: 'running', program: '/usr/sbin/distnoted', pid: '501', ...changes };
      const lines = Object.entries(said).map(([key, value]) => `\t${key} = ${value}\n`);
      const argument = changes['argument'] ?? 'agent';
      return `user/300/com.apple.distnoted.xpc.agent = {\n${lines.join('')}\targuments = {\n\t\t/usr/sbin/distnoted\n\t\t${argument}\n\t}\n${more}}\n`;
    };
    const HELPER_FACT = `501 1 901 ${String(SIGNED)} 1`;
    const judged = (facts: string[], code = 0): Exec => {
      let look = 0;
      return async (command, args, options) => {
        if (command !== '/usr/bin/perl') {
          return await exec(command, args, options);
        }
        expect(args.slice(2)).toEqual(['/usr/sbin/distnoted', String(process.pid), '501']);
        const fact = facts[Math.min(look, facts.length - 1)] ?? '';
        look += 1;
        return { code, stdout: `${String(process.pid)} 77 900 ${String(SIGNED)} 0\n${fact}\n` };
      };
    };
    const preflight = async (facts: string[], code?: number): Promise<void> => {
      answer('/usr/bin/pgrep -u _tcjob', { code: 0, stdout: '501\n' });
      if (!answers.has(SUDO('helper'))) {
        answer(SUDO('helper'), { code: 0, stdout: serviceOf() });
      }
      await backend({ exec: judged(facts, code), platform: 'darwin' }).preflight();
    };

    it('does not stop a job from starting, before it or after one', async () => {
      await preflight([`501 1 901 ${String(SIGNED)} 1`]);
      expect(calls.filter((call) => call.line === SUDO('reap'))).toHaveLength(1);
    });

    it.each([
      ['the runner’s coalition: a job started it', `501 1 900 ${String(SIGNED)} 1`],
      ['another program', `501 1 901 ${String(SIGNED)} 0`],
      ['another parent', `501 77 901 ${String(SIGNED)} 1`],
      ['no signature of the system', `501 1 901 ${String(0x22015b11)} 1`],
      ['a signature that no longer holds', `501 1 901 ${String(0x26015b10)} 1`],
      ['a debugger', `501 1 901 ${String(0x36015b11)} 1`],
      ['no coalition', `501 1 0 ${String(SIGNED)} 1`],
      ['nothing the kernel would say', ''],
    ])('counts one with %s', async (_, fact) => {
      await expect(preflight([fact])).rejects.toThrow(/still running \(pid 501\)/);
    });

    it.each([
      ['another plist', serviceOf({ path: '/private/tmp/own.plist' })],
      ['another program', serviceOf({ program: '/bin/sh' })],
      ['another argument', serviceOf({ argument: 'daemon' })],
      ['one argument more', serviceOf({ argument: 'agent\n\t\t-x' })],
      ['another process', serviceOf({ pid: '502' })],
      ['a service that does not run', serviceOf({ state: 'not running' })],
      ['a second pid in a value', serviceOf({}, '\tpid = 501\n')],
      ['no answer', ''],
    ])('counts one when launchd names %s', async (_, printed) => {
      answer(SUDO('helper'), { code: 0, stdout: printed });
      await expect(preflight([HELPER_FACT])).rejects.toThrow(/pid 501/);
    });

    it('counts one when launchd refuses to answer', async () => {
      answer(SUDO('helper'), { code: 1, stdout: serviceOf() });
      await expect(preflight([HELPER_FACT])).rejects.toThrow(/pid 501/);
    });

    it('counts every process when the kernel cannot be asked', async () => {
      await expect(preflight([`501 1 901 ${String(SIGNED)} 1`], 1)).rejects.toThrow(/pid 501/);
    });

    it('looks again when one ended meanwhile, and counts it when that never stops', async () => {
      await preflight(['501 gone', `501 1 901 ${String(SIGNED)} 1`]);
      await expect(preflight(['501 gone'])).rejects.toThrow(/pid 501/);
    });
  });

  it('refuses while a set-user-id program the job started still runs, which only its real user id shows', async () => {
    answer('/usr/bin/pgrep -U _tcjob', { code: 0, stdout: '888\n' });
    await expect(backend().preflight()).rejects.toThrow(/still running \(pid 888\)/);
  });

  it('leaves another slot’s folder alone (#1554)', async () => {
    const other = join(home, 'jobs', JOB_ID);
    await mkdir(other, { recursive: true, mode: 0o700 });
    await chmod(join(home, 'jobs'), 0o750);
    await backend().preflight(new Set([JOB_ID]));
    expect(calls.some((call) => call.line.includes('wipe'))).toBe(false);
    expect((await stat(other)).isDirectory()).toBe(true);
  });

  it.each(['sweep', 'wipe'] as const)(
    'ends a %s that hangs by killing the job user’s processes',
    async (mode) => {
      const limits: [string, number | undefined][] = [];
      const hanging: Exec = async (command, args, options) => {
        const line = [command, ...args].join(' ');
        limits.push([line, options?.timeoutMs]);
        if (line.startsWith(SUDO(mode))) {
          throw new ExecTimeoutError(command);
        }
        return await exec(command, args, options);
      };
      const user = backend({ exec: hanging });
      const sandbox = await user.prepare({ jobId: JOB_ID, projectSlug: 'team-console' });
      await user.open(sandbox);
      limits.length = 0;
      await expect(user.cleanup(sandbox)).rejects.toThrow(`job-exec ${mode} did not end in 10 minutes`);
      const at = limits.findIndex(([line]) => line.startsWith(SUDO(mode)));
      expect(limits[at]?.[1]).toBe(600_000);
      expect(limits[at + 1]?.[0]).toBe(SUDO('reap'));
    },
  );

  it('fails cleanup when a _tcjob process survives it, so the next preflight refuses', async () => {
    const user = backend();
    const sandbox = await user.prepare({ jobId: JOB_ID, projectSlug: 'team-console' });
    await user.open(sandbox);
    answer('/usr/bin/pgrep -u _tcjob', { code: 0, stdout: '777\n' });
    await expect(user.cleanup(sandbox)).rejects.toThrow(/survived the job \(pid 777\)/);
  });

  it('refuses when sudo cannot run job-exec (no sudoers rule) or pgrep fails', async () => {
    answer(SUDO('reap'), { code: 2, stdout: '' });
    await expect(backend().preflight()).rejects.toThrow(/check the sudoers rule/);
    answer(SUDO('reap'), { code: 0, stdout: '' });
    answer('/usr/bin/pgrep -u _tcjob', { code: 3, stdout: '' });
    await expect(backend().preflight()).rejects.toThrow(/pgrep exited 3/);
  });

  // #1567: a kill does not reach work that cron or at starts later.
  it.each([
    ['crontab\n', /may schedule work or left some \(crontab\); no job starts/],
    ['at-jobs\n', /\(at-jobs\); no job starts/],
    ['crontab\nat\n', /may schedule work or left some \(crontab, at\); no job starts/],
  ])('refuses to start a job while _tcjob may schedule work (%j)', async (stdout, message) => {
    answer(SUDO('scheduled'), { code: 0, stdout });
    await expect(backend().preflight()).rejects.toThrow(message);
    expect(calls.map((call) => call.line)).not.toContain(SUDO('sweep'));
  });

  it('refuses when job-exec cannot say whether _tcjob may schedule work (an older job-exec)', async () => {
    answer(SUDO('scheduled'), { code: 2, stdout: '' });
    await expect(backend().preflight()).rejects.toThrow(/job-exec scheduled exited 2/);
  });

  it('refuses without a _tcjob user', async () => {
    answer('/usr/bin/id -g _tcjob', { code: 1, stdout: '' });
    await expect(backend().preflight()).rejects.toThrow(/no _tcjob user/);
  });

  describe('managed settings at the CLI managed path (decision 8, SECURITY on #589)', () => {
    it('refuses them missing', async () => {
      await rm(settings);
      await expect(backend().preflight()).rejects.toThrow(/is missing/);
    });

    it('refuses them when not root-owned', async () => {
      await expect(backend({ rootUid: uid + 1 }).preflight()).rejects.toThrow(/must be root-owned/);
    });

    it('refuses them writable by group or others', async () => {
      await chmod(settings, 0o664);
      await expect(backend().preflight()).rejects.toThrow(/must be root-owned and writable by root only/);
    });

    it('refuses other content (hooks re-enabled)', async () => {
      await writeFile(settings, '{"disableAllHooks": false}\n');
      await expect(backend().preflight()).rejects.toThrow(/not the runner’s managed settings/);
    });
  });

  // #599: the job group traverses the home and nothing more; a listable one exposes every default-mode file in it.
  it.each(['700', '750', '711', '701', '2710'])(
    'refuses a home of mode 0%s (only 0710 is accepted)',
    async (octal) => {
      const mode = Number.parseInt(octal, 8);
      await chmod(home, mode);
      await expect(backend().preflight()).rejects.toThrow(/_tcrunner:_tcjob 0710/);
    },
  );

  it('accepts a home of exactly 0710', async () => {
    await expect(backend().preflight()).resolves.toBeUndefined();
  });

  // This spec never runs as two real OS users (the whole file fakes `sudo`/`_tcjob` through `exec`, never the
  // real sudo on a developer machine, per the file header) — `gid`/`uid` above are this process's own. So the
  // assertion below is a proxy for "another local user cannot connect": it checks that no mode bit on the
  // path (root, socket directory, socket) grants the other-world class any access, which is what actually
  // keeps a different uid out on both Linux and macOS. A real cross-uid connect attempt would need a second
  // system account and is left to the manual L3 checklist (docs/runbooks/runner.md); it is not trivially
  // reachable from a unit spec (#659 / #584 item 2).
  it('gives the job a sticky root and a socket only its group reaches (#584)', async () => {
    const sandbox = await backend().prepare({ jobId: JOB_ID, projectSlug: 'team-console' });
    await backend().open(sandbox);
    const root = await stat(sandbox.root);
    expect(root.mode & 0o7777).toBe(0o1770);
    expect(root.gid).toBe(gid);
    const dir = await stat(sandbox.socketDir);
    expect(dir.mode & 0o777).toBe(0o750);
    expect(dir.gid).toBe(gid);
    expect(sandbox.socketMode).toBe(0o660);

    const socket = await startJobSocket({
      socketPath: join(sandbox.socketDir, 'tc.sock'),
      job: { id: JOB_ID, projectSlug: 'team-console' },
      registry: new JobRegistry(),
      forwarder: {
        forwardForProject: async () => ({ status: 200, headers: {}, body: Buffer.from('{}') }),
        forwardFile: async () => {
          throw new Error('no file is read here');
        },
        forwardForRunnerJob: async () => ({ status: 200, headers: {}, body: Buffer.from('{}') }),
      },
      notice: async () => undefined,
      onError: () => undefined,
      socketMode: sandbox.socketMode,
    });
    try {
      const file = await stat(socket.path);
      expect(file.mode & 0o777).toBe(0o660);
      // Opening the socket keeps the directory as the backend made it: no narrowing to 0700, no widening.
      const dirAfter = await stat(sandbox.socketDir);
      expect(dirAfter.mode & 0o7777).toBe(0o750);
      expect(dirAfter.gid).toBe(gid);
      // The socket takes the directory's group (BSD semantics on macOS), so the job group is what may connect.
      expect(file.gid).toBe(dirAfter.gid);
      // Another local user is neither the owner nor in the job group: no bit of the path lets it through.
      for (const mode of [root.mode, dirAfter.mode, file.mode]) {
        expect(mode & 0o007).toBe(0);
      }
    } finally {
      await socket.close();
    }
  });

  // #1059 S6/T7 (security tests 2 and 3): the check goes through the same one sudoers rule, with nothing but its spec.
  it('runs a runner check as _tcjob: reap and sweep around it, its spec alone on stdin, stderr discarded', async () => {
    await mkdir(join(home, 'credentials'), { mode: 0o700 });
    await writeFile(join(home, 'credentials', 'claude-setup-token'), `${sentinels.subscriptionToken}\n`, {
      mode: 0o600,
    });
    let stderrOption: string | undefined;
    const checkSpawn: Spawn = async (command, args, options) => {
      calls.push({ line: [command, ...args].join(' '), stdin: options.stdin, env: options.env });
      stderrOption = options.stderr;
      const stdout = new PassThrough();
      stdout.end('2.1.3 (Claude Code)\n');
      return { pid: 4243, stdout, stderr: null, exited: Promise.resolve({ exitCode: 0, signal: null }) };
    };
    const user = new UserBackend({
      home,
      jobExec: JOB_EXEC,
      nodeDir: NODE_DIR,
      managedSettingsPath: settings,
      exec,
      spawn: checkSpawn,
      rootUid: uid,
    });
    const client = recordingConsole();
    const logs: string[] = [];
    const report = await runCheck(
      { id: CHECK_ID, kind: 'smoke', deadlineSeconds: 30 },
      {
        home,
        config: {
          backend: 'user',
          credential: { kind: 'setup-token', file: 'credentials/claude-setup-token' },
          toolchain: { path: '/opt/homebrew/bin:/usr/bin:/bin', claude: '/opt/homebrew/bin/claude' },
        },
        client,
        backend: user,
        log: (line) => logs.push(line),
        shutdown: new AbortController().signal,
      },
    );

    expect(report).toMatchObject({ result: 'passed', claudeVersion: '2.1.3' });
    expect(calls.map((call) => call.line)).toEqual([
      '/usr/bin/id -g _tcjob',
      SUDO('reap'),
      '/usr/bin/pgrep -u _tcjob',
      '/usr/bin/pgrep -U _tcjob',
      SUDO('scheduled'),
      SUDO('sweep'),
      '/usr/bin/pgrep -u _tcjob',
      '/usr/bin/pgrep -U _tcjob',
      SUDO('run'), // mkdir HOME and TMPDIR as _tcjob
      SUDO('run'), // claude --version
      SUDO('reap'),
      SUDO(`wipe ${join(home, 'jobs', CHECK_ID)}`),
      LEFT(join(home, 'jobs', CHECK_ID)),
      SUDO('sweep'),
      '/usr/bin/pgrep -u _tcjob',
      '/usr/bin/pgrep -U _tcjob',
    ]);
    expect(stderrOption).toBe('ignore');
    const sandbox = join(home, 'jobs', CHECK_ID);
    expect(JSON.parse(calls[9]?.stdin ?? '')).toEqual({
      command: '/opt/homebrew/bin/claude',
      argv: ['--version'],
      env: {
        PATH: '/opt/homebrew/bin:/usr/bin:/bin',
        HOME: join(sandbox, 'home'),
        TMPDIR: join(sandbox, 'tmp'),
        DISABLE_AUTOUPDATER: '1',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      },
      cwd: join(sandbox, 'home'),
    });
    const everything = JSON.stringify({ calls, logs, finished: client.checksFinished });
    expect(everything).not.toContain(sentinels.subscriptionToken);
    expect(client.checksFinished).toEqual([
      {
        checkId: CHECK_ID,
        input: { result: 'passed', claudeVersion: '2.1.3', durationMs: expect.any(Number) },
      },
    ]);
  });

  it('a runner check keeps the managed-settings refusal: host-not-ready, nothing launched', async () => {
    await rm(settings);
    await mkdir(join(home, 'credentials'), { mode: 0o700 });
    await writeFile(join(home, 'credentials', 'claude-setup-token'), `${sentinels.subscriptionToken}\n`, {
      mode: 0o600,
    });
    const report = await runCheck(
      { id: CHECK_ID, kind: 'smoke', deadlineSeconds: 30 },
      {
        home,
        config: {
          backend: 'user',
          credential: { kind: 'setup-token', file: 'credentials/claude-setup-token' },
          toolchain: { path: '/usr/bin:/bin', claude: '/usr/local/bin/claude' },
        },
        client: recordingConsole(),
        backend: backend(),
        log: () => undefined,
        shutdown: new AbortController().signal,
      },
    );
    expect(report?.reason).toBe('host-not-ready');
    expect(calls).toEqual([]);
  });

  it('kills by pkill -9 -u _tcjob and waits for the job to end', async () => {
    const user = backend();
    const sandbox = await user.prepare({ jobId: JOB_ID, projectSlug: 'team-console' });
    await user.open(sandbox);
    const running: RunningJob = await user.launch(sandbox, spec(sandbox));
    const killed = user.kill(running);
    exitJob({ exitCode: null, signal: 'SIGKILL' });
    await killed;
    expect(calls.at(-1)?.line).toBe(SUDO('reap'));
  });

  it('runs the clone’s git as _tcjob with the spec on stdin, and fails on its exit code', async () => {
    const user = backend();
    answer(SUDO('run'), { code: 0, stdout: 'out' }, { code: 128, stdout: '' });
    await expect(user.jobGit(['clone', '--quiet', '/m', '/c'], { PATH: '/usr/bin' })).resolves.toBe('out');
    expect(JSON.parse(calls.at(-1)?.stdin ?? '')).toEqual({
      command: 'git',
      argv: ['clone', '--quiet', '/m', '/c'],
      env: { PATH: '/usr/bin' },
      cwd: '/',
    });
    await expect(user.jobGit(['clone', '/m', '/c'], { PATH: '/usr/bin' })).rejects.toBeInstanceOf(GitError);
  });

  it('ends the job user’s git when it does not finish in time, and fails as git does', async () => {
    const limits: [string, number | undefined][] = [];
    const hanging: Exec = async (command, args, options) => {
      const line = [command, ...args].join(' ');
      limits.push([line, options?.timeoutMs]);
      if (line === SUDO('run')) {
        throw new ExecTimeoutError(command);
      }
      return await exec(command, args, options);
    };
    const user = backend({ exec: hanging });
    await expect(user.jobGit(['clone', '/m', '/c'], { PATH: '/usr/bin' })).rejects.toMatchObject({
      name: 'GitError',
      subcommand: 'clone',
      exitCode: null,
    });
    // The runner may not signal sudo, which runs as root; killing the job user's git ends it.
    expect(limits).toEqual([
      [SUDO('run'), 600_000],
      [SUDO('reap'), undefined],
    ]);
  });

  it('hands the clone’s config listing to _tcjob’s git without the host’s own file (#1613)', async () => {
    const user = backend();
    answer(SUDO('run'), { code: 0, stdout: 'local\0file:config\0core.bare\nfalse\0' });
    const env = { PATH: '/usr/bin:/bin', HOME: '/jobs/x/home', LC_ALL: 'C' };
    await assertCleanGitConfig(
      join(home, 'absent', '.git'),
      env,
      { kind: 'clone', originUrl: 'https://example.invalid/r.git', allowedHelper: null },
      user.jobGit,
    );
    const spec = JSON.parse(calls.at(-1)?.stdin ?? '') as { command: string; env: Record<string, string> };
    expect(spec.command).toBe('git');
    expect(spec.env).toEqual({ ...env, GIT_CONFIG_NOSYSTEM: '1' });
  });

  describe('wiping a sandbox (ADR 0014 section 1)', () => {
    const root = (): string => join(home, 'jobs', JOB_ID);

    beforeEach(async () => {
      await mkdir(root(), { recursive: true });
      await chmod(root(), 0o1770);
    });

    it('wipes what a crash left behind: the job user first, then the root closed and checked', async () => {
      const modes: [string, number][] = [];
      onCall = async (line) => {
        if (line.includes(root())) {
          modes.push([line, (await stat(root())).mode & 0o7777]);
        }
      };
      await backend().preflight();
      expect(modes).toEqual([
        [SUDO(`wipe ${root()}`), 0o1770],
        [LEFT(root()), 0o700],
      ]);
      await expect(stat(root())).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('fails, and keeps the root as it is, when the job user could not remove its entries', async () => {
      answer(SUDO(`wipe ${root()}`), { code: 1, stdout: '' });
      await expect(backend().preflight()).rejects.toThrow(/could not remove the job's files .* \(exit 1\)/);
      expect((await stat(root())).mode & 0o7777).toBe(0o1770);
    });

    it.each([
      ['an entry of the job user is left', { code: 0, stdout: '/jobs/x/home\n' }],
      ['the check itself fails', { code: 1, stdout: '' }],
    ])('fails and deletes nothing when %s', async (_name, result) => {
      answer(LEFT(root()), result);
      await expect(backend().preflight()).rejects.toBeInstanceOf(BackendError);
      await expect(stat(root())).resolves.toBeDefined();
    });

    // The real `job-exec wipe` runs as another user, which only the group bits of the root let in.
    const jobUserRemoves = (leftover: string): void => {
      answer(LEFT(root()), { code: 0, stdout: `${leftover}\n` });
      onCall = async (line) => {
        if (line === SUDO(`wipe ${root()}`) && ((await stat(root())).mode & 0o070) === 0o070) {
          await rm(leftover);
          answer(LEFT(root()), { code: 0, stdout: '' });
        }
      };
    };

    it('recovers a root that a failed check left closed with a file of the job user in it (#1694)', async () => {
      const leftover = join(root(), 'left');
      await writeFile(leftover, '');
      answer(LEFT(root()), { code: 0, stdout: `${leftover}\n` });
      await expect(backend().preflight()).rejects.toThrow(/files of _tcjob are left/);
      expect((await stat(root())).mode & 0o7777).toBe(0o700);

      jobUserRemoves(leftover);
      await backend().preflight();
      await expect(stat(root())).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('recovers a root that a crash left closed before it was deleted (#1694)', async () => {
      const leftover = join(root(), 'left');
      await writeFile(leftover, '');
      await chmod(root(), 0o700);
      jobUserRemoves(leftover);
      await backend().preflight();
      await expect(stat(root())).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('opens nothing through a link in place of a root', async () => {
      const target = join(home, 'target');
      await mkdir(target);
      await chmod(target, 0o700);
      await rm(root(), { recursive: true });
      await symlink(target, root());
      await expect(backend().preflight()).rejects.toThrow(/is not a directory/);
      expect((await stat(target)).mode & 0o7777).toBe(0o700);
    });
  });

  it('keeps the folder closed to the job until it is opened (#1554)', async () => {
    const user = backend();
    const sandbox = await user.prepare({ jobId: JOB_ID, projectSlug: 'team-console' });
    expect((await stat(sandbox.root)).mode & 0o7777).toBe(0o700);
    expect(calls.map((call) => call.line)).toEqual(['/usr/bin/id -g _tcjob']);
    await user.open(sandbox);
    expect((await stat(sandbox.root)).mode & 0o7777).toBe(0o1770);
    expect(calls.map((call) => call.line).slice(1)).toEqual([SUDO('run')]);
  });

  it('names what could not be removed, bounded and escaped (#1694)', async () => {
    const user = backend();
    const sandbox = await user.prepare({ jobId: JOB_ID, projectSlug: 'team-console' });
    await user.open(sandbox);
    const planted = [
      '/x/\u001b[31mred',
      '/x/\u202egnp',
      '/x/a\\u000a | b',
      ...Array.from({ length: 10 }, (_, at) => `/x/${String(at)}`),
    ];
    answer(SUDO(`wipe ${sandbox.root}`), {
      code: 1,
      stdout: '',
      stderr: `job-exec: could not remove:\n${planted.join('\n')}\n/x/${'l'.repeat(500)}\n`,
    });
    const message = await user.cleanup(sandbox).then(
      () => '',
      (error: unknown) => (error instanceof BackendError ? error.message : 'another error'),
    );
    expect(message).toContain(
      'job-exec: could not remove: | /x/\\u001b[31mred | /x/\\u202egnp | /x/a\\u005cu000a \\u007c b |',
    );
    expect(message).toMatch(/ \| and 5 more$/);
    expect(message).toMatch(/^[\x20-\x7e]+$/);

    answer(SUDO('sweep'), { code: 1, stdout: '', stderr: `/tmp/${'l'.repeat(500)}\n` });
    await expect(user.settle()).rejects.toThrow(new RegExp(`sweep exited 1: /tmp/l{195}$`));
  });

  it('fails when the sweep leaves anything, before and after a job', async () => {
    const user = backend();
    const sandbox = await user.prepare({ jobId: JOB_ID, projectSlug: 'team-console' });
    await user.open(sandbox);
    answer(SUDO('sweep'), { code: 1, stdout: '' });
    await expect(user.settle()).rejects.toThrow(/sweep exited 1/);
    await expect(user.cleanup(sandbox)).rejects.toThrow(/sweep exited 1/);
    await expect(backend().preflight()).rejects.toThrow(/sweep exited 1/);
  });

  it('is a BackendError for the job loop to report', async () => {
    answer('/usr/bin/pgrep -u _tcjob', { code: 0, stdout: '1\n' });
    await expect(backend().preflight()).rejects.toBeInstanceOf(BackendError);
  });
});
