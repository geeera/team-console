import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { until } from '../testing/fake-clock';
import { RUNNER_GIT_ENV_ALLOWED, runGit, runnerGitEnv, withReadToken } from './git';

/** #591: the mirror fetch sees an allow-list of the runner's env, never the rest of it. */

describe('runnerGitEnv', () => {
  it('passes HOME, PATH, the ssh agent and the proxy/TLS variables', () => {
    const source = Object.fromEntries(RUNNER_GIT_ENV_ALLOWED.map((name) => [name, `v-${name}`]));
    expect(runnerGitEnv(source)).toEqual({ ...source, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' });
  });

  it.each(['XDG_CONFIG_HOME', 'KRB5CCNAME', 'GNUPGHOME'])('passes %s to the mirror fetch (#648)', (name) => {
    expect(runnerGitEnv({ [name]: '/operator/path' })).toEqual({
      [name]: '/operator/path',
      GIT_TERMINAL_PROMPT: '0',
      LC_ALL: 'C',
    });
  });

  it.each([
    'SSH_ASKPASS',
    'SSH_ASKPASS_REQUIRE',
    'GIT_ASKPASS',
    'GIT_SSL_NO_VERIFY',
    'GIT_SSH_COMMAND',
    'LD_PRELOAD',
  ])('still refuses %s: it names a program or weakens TLS', (name) => {
    expect(runnerGitEnv({ [name]: 'x' })).toEqual({ GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' });
  });

  it('drops every other variable of the runner, secrets included', () => {
    expect(
      runnerGitEnv({
        HOME: '/runner',
        PATH: '/usr/bin',
        ANTHROPIC_API_KEY: 'sk-ant-x',
        TC_RUNNER_TOKEN: 't',
        LD_PRELOAD: '/tmp/x.so',
        DYLD_INSERT_LIBRARIES: '/tmp/x.dylib',
        XDG_DATA_HOME: '/tmp/xdg',
      }),
    ).toEqual({ HOME: '/runner', PATH: '/usr/bin', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' });
  });

  it('drops every GIT_* of the runner, setting its own prompt and locale', () => {
    expect(
      runnerGitEnv({
        PATH: '/usr/bin',
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'core.fsmonitor',
        GIT_SSH_COMMAND: 'evil',
        GIT_TERMINAL_PROMPT: '1',
        LC_ALL: 'de_DE.UTF-8',
      }),
    ).toEqual({ PATH: '/usr/bin', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' });
  });

  it('skips allowed variables that are unset', () => {
    expect(runnerGitEnv({ HOME: undefined })).toEqual({ GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' });
  });
});

/** #669: the read token of an Actions run reaches git as env config for the upstream's origin, never argv or a file. */
describe('withReadToken', () => {
  const token = `ghs_${'G'.repeat(36)}`;
  const base = { PATH: '/usr/bin', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };

  it('adds an Authorization extraheader scoped to the upstream origin', () => {
    const env = withReadToken(base, 'https://github.com/acme-org/acme-app.git', token);
    expect(env).toEqual({
      ...base,
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
    });
    expect(JSON.stringify(env)).not.toContain(token);
  });

  it('leaves a path upstream as it was', () => {
    expect(withReadToken(base, '/srv/repos/acme.git', token)).toEqual(base);
  });

  it('never changes the env it was given', () => {
    const given = { ...base };
    withReadToken(given, 'https://github.com/acme-org/acme-app.git', token);
    expect(given).toEqual(base);
  });
});

/** A `git` whose helper holds its output open, as `git-remote-https` does while a server does not answer (#1695). */
describe('runGit with a signal', () => {
  let folder: string;

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'g-'));
    await writeFile(join(folder, 'git'), '#!/bin/sh\nsleep 60 &\necho $! > "$PID_FILE"\nwait\n');
    await chmod(join(folder, 'git'), 0o755);
  });
  afterEach(() => rm(folder, { recursive: true, force: true }));

  const env = () => ({ PATH: `${folder}:/usr/bin:/bin`, PID_FILE: join(folder, 'pid') });
  /** The helper's pid, once the script has written it. */
  const helper = (): number => {
    const path = join(folder, 'pid');
    return existsSync(path) ? Number.parseInt(readFileSync(path, 'utf8'), 10) : Number.NaN;
  };
  const isGone = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  };

  it('ends a helper that ignores the first signal and holds none of git’s output', async () => {
    await writeFile(
      join(folder, 'git'),
      `#!/bin/sh
(trap '' TERM; echo ready > "$PID_FILE.ready"; while :; do sleep 1; done) > /dev/null 2>&1 &
echo $! > "$PID_FILE"
wait
`,
    );
    const stop = new AbortController();
    const failed = expect(runGit(['fetch'], env(), { signal: stop.signal })).rejects.toMatchObject({
      name: 'GitError',
    });
    await until(() => existsSync(join(folder, 'pid.ready')) && !Number.isNaN(helper()), 5_000, 'the helper');
    const pid = helper();
    stop.abort();
    await failed;
    // At once, not after the grace period.
    await until(() => isGone(pid), 2_000, 'the helper’s end');
  });

  it.each(['a stop', 'the time limit'])('ends the helper too at %s', async (cause) => {
    const stop = new AbortController();
    // A limit long enough for the script to start its helper on a busy machine.
    const run = runGit(['fetch'], env(), {
      signal: stop.signal,
      judgesAccess: true,
      ...(cause === 'a stop' ? {} : { timeoutMs: 4_000 }),
    });
    const failed = expect(run).rejects.toMatchObject({ name: 'GitError', isAccessRefused: false });
    let pid = Number.NaN;
    await until(() => !Number.isNaN((pid = helper())), 5_000, 'the helper');
    if (cause === 'a stop') {
      stop.abort();
    }
    await failed;
    await until(() => isGone(pid), 5_000, 'the helper’s end');
  });
});
