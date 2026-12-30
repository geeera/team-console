import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { roleKeyPathOf, type ContainerSettings } from '../config/config';
import type { CredentialConfig } from '../env/credential';
import type { Exec, ExecResult, Spawn } from '../host/exec';
import { runCheck } from '../jobs/run-check';
import { CHECK_ID, JOB_ID } from '../testing/fake-console';
import { recordingConsole } from '../testing/job-fixture';
import type { LaunchSpec, Sandbox } from './backend';
import { CONTAINER_JOB_EXEC, ContainerBackend, JOB_LABEL, containerNameOf } from './container';

/**
 * ADR 0008 decision 12 and threat model C3/L4 for the `container` backend: the exact `docker run` arguments — a
 * read-only root, HOME/TMPDIR on tmpfs, the clone the only writable mount, nothing of `TC_RUNNER_HOME` but the
 * job's own paths, the env on stdin — and the refusals of preflight. Plant-then-verify against a real Docker daemon is
 * `container.integration.spec.ts` (CI).
 */

const IMAGE = `ghcr.io/geeera/team-console-runner:0.0.0@sha256:${'a'.repeat(64)}`;
const LIST_ALL = `docker ps -a --filter label=${JOB_LABEL} --format {{.ID}} {{.Names}}`;
const RUNTIME_ENV = { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/home/runner' };

describe('container backend', () => {
  let home: string;
  let calls: { line: string; stdin: string | undefined; env: unknown; stderr?: string | undefined }[];
  let answers: Map<string, ExecResult[]>;

  const exec: Exec = async (command, args, options) => {
    const line = [command, ...args].join(' ');
    calls.push({ line, stdin: options?.stdin, env: options?.env });
    const queued = answers.get(line);
    return (
      (queued !== undefined && queued.length > 1 ? queued.shift() : queued?.[0]) ?? { code: 0, stdout: '' }
    );
  };
  const spawn: Spawn = async (command, args, options) => {
    calls.push({
      line: [command, ...args].join(' '),
      stdin: options.stdin,
      env: options.env,
      stderr: options.stderr,
    });
    return {
      pid: 99,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      exited: Promise.resolve({ exitCode: 0, signal: null }),
    };
  };
  const backend = (
    overrides: { settings?: ContainerSettings | undefined; credential?: CredentialConfig; uid?: number } = {},
  ): ContainerBackend =>
    new ContainerBackend({
      home,
      settings: 'settings' in overrides ? overrides.settings : { image: IMAGE },
      credential: overrides.credential,
      runtimeEnv: RUNTIME_ENV,
      uid: overrides.uid ?? 1001,
      gid: 1001,
      exec,
      spawn,
    });
  const spec = (sandbox: Sandbox): LaunchSpec => ({
    command: 'claude',
    argv: ['-p', 'x'],
    env: { HOME: sandbox.home, TC_JOB_TOKEN: 'tcj_secret' },
    cwd: sandbox.clone,
    maxMinutes: 5,
    readOnly: { plugin: join(home, 'plugin', 'abc'), managedSettings: join(home, 'managed-settings.json') },
  });

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'r-'));
    calls = [];
    answers = new Map();
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('runs one locked-down container per job with exactly these arguments', async () => {
    const sandbox = await backend().prepare({ jobId: JOB_ID, projectSlug: 'team-console' });
    await backend().open(sandbox);
    const name = containerNameOf(JOB_ID);
    const tmpfs = 'rw,nosuid,nodev,mode=0700,uid=1001,gid=1001';
    expect(backend().runArgs(sandbox, spec(sandbox))).toEqual([
      'run',
      '--interactive',
      '--rm',
      '--name',
      name,
      '--label',
      `${JOB_LABEL}=${JOB_ID}`,
      '--user',
      '1001:1001',
      '--read-only',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--network',
      'bridge',
      '--pids-limit',
      '512',
      '--memory',
      '4096m',
      '--tmpfs',
      '/tmp:rw,nosuid,nodev,mode=1777',
      '--tmpfs',
      `${sandbox.home}:${tmpfs}`,
      '--tmpfs',
      `${sandbox.tmp}:${tmpfs}`,
      '--mount',
      `type=bind,src=${sandbox.clone},dst=${sandbox.clone}`,
      '--mount',
      `type=bind,src=${sandbox.socketDir},dst=${sandbox.socketDir},readonly`,
      '--mount',
      `type=bind,src=${home}/plugin/abc,dst=${home}/plugin/abc,readonly`,
      '--mount',
      `type=bind,src=${home}/managed-settings.json,dst=${home}/managed-settings.json,readonly`,
      '--workdir',
      sandbox.clone,
      '--entrypoint',
      CONTAINER_JOB_EXEC,
      IMAGE,
      'run',
    ]);
  });

  it('keeps the runner’s own uid inside a rootless podman job, and only there (#634 PR 7)', async () => {
    const podman = backend({ settings: { image: IMAGE, runtime: 'podman' } });
    const sandbox = await podman.prepare({ jobId: JOB_ID, projectSlug: 'team-console' });
    await podman.open(sandbox);
    const args = podman.runArgs(sandbox, spec(sandbox));
    expect(args.slice(args.indexOf('--user'), args.indexOf('--read-only'))).toEqual([
      '--user',
      '1001:1001',
      '--userns',
      'keep-id',
    ]);
    expect(backend().runArgs(sandbox, spec(sandbox))).not.toContain('--userns');
  });

  it('mounts the clone as the only writable volume and never TC_RUNNER_HOME, its secrets or role keys', async () => {
    const user = backend({ credential: { kind: 'claude-config-dir', path: '/Users/me/.claude' } });
    const sandbox = await user.prepare({ jobId: JOB_ID, projectSlug: 'team-console' });
    await user.open(sandbox);
    const args = user.runArgs(sandbox, spec(sandbox));
    const mounts = args.filter((_, at) => args[at - 1] === '--mount');
    expect(mounts.filter((mount) => !mount.endsWith(',readonly'))).toEqual([
      `type=bind,src=${sandbox.clone},dst=${sandbox.clone}`,
    ]);
    const sources = mounts.map((mount) => /src=([^,]+)/.exec(mount)?.[1] ?? '');
    for (const secret of [
      home,
      join(home, 'config.json'),
      join(home, 'keys'),
      // The role keys (#1104): never mounted, whatever the role.
      roleKeyPathOf(home, 'qa'),
      roleKeyPathOf(home, 'reviewer'),
      roleKeyPathOf(home, 'security'),
      join(home, 'credentials'),
      join(home, 'work'),
    ]) {
      expect(sources.some((source) => secret === source || secret.startsWith(`${source}/`))).toBe(false);
    }
    expect(args).toContain('--read-only');
    expect(args).not.toContain('--privileged');
    expect(mounts).toContain('type=bind,src=/Users/me/.claude,dst=/home/job/.claude,readonly');
    expect(args.filter((arg) => arg === '-e' || arg === '--env' || arg.startsWith('--env'))).toEqual([]);
  });

  it('sends the env on stdin, never in argv, and kills and removes the container', async () => {
    const user = backend();
    const sandbox = await user.prepare({ jobId: JOB_ID, projectSlug: 'team-console' });
    await user.open(sandbox);
    const running = await user.launch(sandbox, spec(sandbox));
    await user.kill(running);
    answers.set(`docker ps -aq --filter label=${JOB_LABEL}=${JOB_ID}`, [
      { code: 0, stdout: 'abcdef123456\n' },
      { code: 0, stdout: '' },
    ]);
    await user.cleanup(sandbox);
    const name = containerNameOf(JOB_ID);
    expect(calls.map((call) => call.line.split(' ').slice(0, 2).join(' '))).toEqual([
      'docker run',
      `docker kill`,
      'docker ps',
      'docker rm',
      'docker ps',
    ]);
    expect(calls[1]?.line).toBe(`docker kill ${name}`);
    expect(calls[3]?.line).toBe('docker rm -f abcdef123456');
    expect(calls[0]?.line).not.toContain('tcj_secret');
    expect(JSON.parse(calls[0]?.stdin ?? '').env).toEqual({ HOME: sandbox.home, TC_JOB_TOKEN: 'tcj_secret' });
    expect(calls.every((call) => call.env === RUNTIME_ENV)).toBe(true);
    await expect(stat(sandbox.root)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('leaves the container and folder of another slot’s job alone in preflight (#1554)', async () => {
    await mkdir(join(home, 'jobs', JOB_ID), { recursive: true });
    answers.set(LIST_ALL, [
      { code: 0, stdout: `abcdef123456 ${containerNameOf(JOB_ID)}\nfedcba654321 tc-job-gone\n` },
      { code: 0, stdout: `abcdef123456 ${containerNameOf(JOB_ID)}\n` },
    ]);
    await backend().preflight(new Set([JOB_ID]));
    expect(calls.map((call) => call.line)).toContain('docker rm -f fedcba654321');
    expect(calls.some((call) => call.line.includes('rm -f abcdef123456'))).toBe(false);
    expect((await stat(join(home, 'jobs', JOB_ID))).isDirectory()).toBe(true);
  });

  it('removes a crashed job’s leftover container and sandbox in preflight', async () => {
    await mkdir(join(home, 'jobs', JOB_ID), { recursive: true });
    answers.set(LIST_ALL, [
      { code: 0, stdout: 'abcdef123456\n' },
      { code: 0, stdout: '' },
    ]);
    await backend().preflight();
    expect(calls.map((call) => call.line)).toEqual([
      'docker version',
      LIST_ALL,
      'docker rm -f abcdef123456',
      LIST_ALL,
    ]);
    await expect(stat(join(home, 'jobs', JOB_ID))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  // #1059 S3 (security test 4): a check's container has every hardening flag of a job's, no network and no mount.
  it('runs a runner check with these arguments exactly: no mount, --network none', async () => {
    const configured = backend({
      settings: { image: IMAGE, network: 'bridge' },
      credential: { kind: 'claude-config-dir', path: '/Users/me/.claude' },
    });
    const sandbox = await configured.prepare({ jobId: CHECK_ID, projectSlug: null });
    await configured.open(sandbox);
    const tmpfs = 'rw,nosuid,nodev,mode=0700,uid=1001,gid=1001';
    const args = configured.checkRunArgs(sandbox, {
      command: '/usr/local/bin/claude',
      argv: ['--version'],
      env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: sandbox.home, TMPDIR: sandbox.tmp },
      cwd: sandbox.home,
    });
    expect(args).toEqual([
      'run',
      '--interactive',
      '--rm',
      '--name',
      containerNameOf(CHECK_ID),
      '--label',
      `${JOB_LABEL}=${CHECK_ID}`,
      '--user',
      '1001:1001',
      '--read-only',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--network',
      'none',
      '--pids-limit',
      '512',
      '--memory',
      '4096m',
      '--tmpfs',
      '/tmp:rw,nosuid,nodev,mode=1777',
      '--tmpfs',
      `${sandbox.home}:${tmpfs}`,
      '--tmpfs',
      `${sandbox.tmp}:${tmpfs}`,
      '--workdir',
      sandbox.home,
      '--entrypoint',
      CONTAINER_JOB_EXEC,
      IMAGE,
      'run',
    ]);
    for (const absent of [
      '--mount',
      '-v',
      '--volume',
      '/Users/me/.claude',
      sandbox.clone,
      sandbox.socketDir,
    ]) {
      expect(args).not.toContain(absent);
    }
    expect(args.join(' ')).not.toContain('/Users/me/.claude');
  });

  it('launches a check with its spec on stdin and stderr discarded at spawn; the config dir is never mounted', async () => {
    const configDir = join(home, `claude-${'Q'.repeat(24)}`);
    await mkdir(configDir, { mode: 0o700 });
    const check = backend({ credential: { kind: 'claude-config-dir', path: configDir } });
    const client = recordingConsole();
    const logs: string[] = [];
    const report = await runCheck(
      { id: CHECK_ID, kind: 'smoke', deadlineSeconds: 30 },
      {
        home,
        config: {
          backend: 'container',
          credential: { kind: 'claude-config-dir', path: configDir },
          toolchain: { path: '/usr/local/bin:/usr/bin:/bin', claude: '/usr/local/bin/claude' },
        },
        client,
        backend: check,
        log: (line) => logs.push(line),
        shutdown: new AbortController().signal,
      },
    );
    const run = calls.find((call) => call.line.startsWith('docker run'));
    expect(run?.stderr).toBe('ignore');
    const sandboxHome = join(home, 'jobs', CHECK_ID, 'home');
    expect(JSON.parse(run?.stdin ?? '')).toEqual({
      command: '/usr/local/bin/claude',
      argv: ['--version'],
      env: {
        PATH: '/usr/local/bin:/usr/bin:/bin',
        HOME: sandboxHome,
        TMPDIR: join(home, 'jobs', CHECK_ID, 'tmp'),
        DISABLE_AUTOUPDATER: '1',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      },
      cwd: sandboxHome,
    });
    expect(run?.line).toContain('--network none');
    const everything = JSON.stringify({ calls, logs, finished: client.checksFinished });
    expect(everything).not.toContain(configDir);
    // The fake spawn's stdout ends without a version.
    expect(report?.reason).toBe('claude-output-unrecognised');
    expect(calls.some((call) => call.line.startsWith('docker ps -aq --filter label='))).toBe(true);
    await expect(stat(join(home, 'jobs', CHECK_ID))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  describe('refuses', () => {
    it('without an image pinned by digest', async () => {
      await expect(backend({ settings: undefined }).preflight()).rejects.toThrow(/container.image/);
    });

    it('to run a job as root', async () => {
      await expect(backend({ uid: 0 }).preflight()).rejects.toThrow(/never runs a job as root/);
    });

    it('when the runtime is not running', async () => {
      answers.set('docker version', [{ code: 1, stdout: '' }]);
      await expect(backend().preflight()).rejects.toThrow(/daemon is not running/);
    });

    it('while a previous job’s container cannot be removed', async () => {
      answers.set(LIST_ALL, [{ code: 0, stdout: 'abcdef123456\n' }]);
      answers.set('docker rm -f abcdef123456', [{ code: 1, stdout: '' }]);
      await expect(backend().preflight()).rejects.toThrow(/could not be removed/);
    });

    it('a mount path with a comma', async () => {
      const sandbox = await backend().prepare({ jobId: JOB_ID, projectSlug: 'team-console' });
      await backend().open(sandbox);
      const bad = { ...spec(sandbox), readOnly: { plugin: '/a,dst=/etc', managedSettings: '/s' } };
      expect(() => backend().runArgs(sandbox, bad)).toThrow(/no comma/);
    });

    it('cleanup when the container survives rm', async () => {
      const sandbox = await backend().prepare({ jobId: JOB_ID, projectSlug: 'team-console' });
      await backend().open(sandbox);
      answers.set(`docker ps -aq --filter label=${JOB_LABEL}=${JOB_ID}`, [
        { code: 0, stdout: 'abcdef123456\n' },
      ]);
      await expect(backend().cleanup(sandbox)).rejects.toThrow(/could not be removed/);
    });
  });
});
