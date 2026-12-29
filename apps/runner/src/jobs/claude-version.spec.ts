import { PassThrough } from 'node:stream';
import {
  BackendError,
  CommandNotExecutableError,
  type CheckLaunchSpec,
  type ExitStatus,
  type IsolationBackend,
  type RunningProcess,
  type Sandbox,
} from '../backends/backend';
import { assertCliFloor } from './claude-version';
import { LaunchRefusal } from './refusal';

/**
 * The CLI floor's probe (#1567): `<claude> --version` through the backend's check launch, with the launch's command
 * and PATH in the job's sandbox. Every way the version cannot be shown to meet the floor is a refusal that names what
 * was found and what is needed. No spec here runs a real CLI.
 */

const SANDBOX: Sandbox = {
  jobId: '01HZY0000000000000000000AA',
  root: '/r/jobs/01HZY0000000000000000000AA',
  home: '/r/jobs/01HZY0000000000000000000AA/home',
  tmp: '/r/jobs/01HZY0000000000000000000AA/tmp',
  clone: '/r/jobs/01HZY0000000000000000000AA/clone',
  socketDir: '/r/jobs/01HZY0000000000000000000AA/sock',
};

interface Plan {
  readonly stdout?: string;
  readonly exit?: ExitStatus;
  readonly hang?: boolean;
  readonly launchError?: Error;
  readonly killError?: Error;
}

function probeBackend(plan: Plan): IsolationBackend & { specs: CheckLaunchSpec[]; kills: number } {
  const specs: CheckLaunchSpec[] = [];
  let exit: (status: ExitStatus) => void = () => undefined;
  const backend = {
    kind: 'user' as const,
    specs,
    kills: 0,
    preflight: async () => undefined,
    prepare: async () => SANDBOX,
    open: async () => undefined,
    launch: async () => {
      throw new Error('the probe never launches a job');
    },
    launchCheck: async (_sandbox: Sandbox, spec: CheckLaunchSpec): Promise<RunningProcess> => {
      specs.push(spec);
      if (plan.launchError !== undefined) {
        throw plan.launchError;
      }
      const stdout = new PassThrough();
      const exited = new Promise<ExitStatus>((resolve) => {
        exit = resolve;
      });
      if (plan.hang !== true) {
        setImmediate(() => {
          stdout.end(plan.stdout ?? '');
          exit(plan.exit ?? { exitCode: 0, signal: null });
        });
      }
      return { pid: 4242, stdout, exited };
    },
    kill: async () => {
      backend.kills += 1;
      if (plan.killError !== undefined) {
        throw plan.killError;
      }
      exit({ exitCode: null, signal: 'SIGKILL' });
    },
    cleanup: async () => undefined,
  };
  return backend;
}

async function refusalOf(promise: Promise<unknown>): Promise<LaunchRefusal> {
  try {
    await promise;
  } catch (error: unknown) {
    if (error instanceof LaunchRefusal) {
      return error;
    }
    throw error;
  }
  throw new Error('expected a refusal');
}

const probe = (backend: IsolationBackend, reported: unknown[] = []) => ({
  backend,
  sandbox: SANDBOX,
  command: '/opt/homebrew/bin/claude',
  path: '/opt/homebrew/bin:/usr/bin:/bin',
  reportError: (error: unknown) => reported.push(error),
});

describe('assertCliFloor', () => {
  it('runs --version as the launch finds the CLI and passes the floor or later', async () => {
    const backend = probeBackend({ stdout: '2.1.326 (Claude Code)\n' });
    await expect(assertCliFloor(probe(backend), '2.1.325')).resolves.toBe('2.1.326');
    expect(backend.specs).toEqual([
      {
        command: '/opt/homebrew/bin/claude',
        argv: ['--version'],
        env: {
          PATH: '/opt/homebrew/bin:/usr/bin:/bin',
          HOME: SANDBOX.home,
          TMPDIR: SANDBOX.tmp,
          DISABLE_AUTOUPDATER: '1',
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        },
        cwd: SANDBOX.home,
      },
    ]);
  });

  it('compares numerically: 2.1.99 is below 2.1.325, and the refusal names both', async () => {
    const refusal = await refusalOf(
      assertCliFloor(probe(probeBackend({ stdout: '2.1.99 (Claude Code)\n' })), '2.1.325'),
    );
    expect(refusal.reason).toBe('claude-version-refused');
    expect(refusal.message).toBe(
      'the Claude CLI is 2.1.99; this kind needs Claude CLI 2.1.325 or later, the version its command list was checked on',
    );
  });

  it.each<[string, Plan, string]>([
    ['prints no version', { stdout: 'Claude Code\n' }, 'claude --version printed no version'],
    [
      'exits non-zero',
      { stdout: '2.1.325\n', exit: { exitCode: 1, signal: null } },
      'claude --version exited 1',
    ],
    [
      'cannot be executed',
      { launchError: new CommandNotExecutableError('ENOENT') },
      'claude cannot be executed',
    ],
    [
      'cannot be started',
      { launchError: new BackendError('sudo failed') },
      'could not be started (sudo failed)',
    ],
  ])('refuses a CLI that %s', async (_label, plan, detail) => {
    const refusal = await refusalOf(assertCliFloor(probe(probeBackend(plan)), '2.1.325'));
    expect(refusal.reason).toBe('claude-version-refused');
    expect(refusal.message).toContain(detail);
    expect(refusal.message).toContain('needs Claude CLI 2.1.325 or later');
  });

  it('kills a probe that does not answer in time and refuses', async () => {
    const backend = probeBackend({ hang: true });
    const refusal = await refusalOf(
      assertCliFloor(
        { ...probe(backend), armTimeout: (fire) => (setImmediate(fire), () => undefined) },
        '2.1.325',
      ),
    );
    expect(backend.kills).toBe(1);
    expect(refusal.message).toContain('did not answer in time');
  });

  it('refuses, and reports the kill error, when a probe that does not answer cannot be stopped', async () => {
    const reported: unknown[] = [];
    const backend = probeBackend({ hang: true, killError: new BackendError('pkill failed') });
    const refusal = await refusalOf(
      assertCliFloor(
        { ...probe(backend, reported), armTimeout: (fire) => (setImmediate(fire), () => undefined) },
        '2.1.325',
      ),
    );
    expect(refusal.message).toContain('could not be stopped');
    expect(reported).toEqual([new BackendError('pkill failed')]);
  });

  it('refuses on a backend that cannot run the probe', async () => {
    const { kind, preflight, prepare, open, launch, kill, cleanup } = probeBackend({});
    const backend: IsolationBackend = { kind, preflight, prepare, open, launch, kill, cleanup };
    const refusal = await refusalOf(assertCliFloor(probe(backend), '2.1.325'));
    expect(refusal.message).toContain("the user backend cannot read the CLI's version");
  });
});
