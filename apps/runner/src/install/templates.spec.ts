import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import {
  DOCUMENTED_DEFAULTS,
  homebrewBinOf,
  launchDaemonPlist,
  servicePathOf,
  sudoersRule,
} from './templates';

/**
 * The committed service files are the installer's templates rendered with the documented defaults, so what a reviewer
 * reads in `apps/runner/launchd` and `apps/runner/sudoers` is what `install` writes. `bin/job-exec` is the wrapper the
 * sudoers rule names (threat model L3).
 */

const app = join(import.meta.dirname, '../..');
const read = (path: string): string => readFileSync(join(app, path), 'utf8');

describe('service files', () => {
  it('the LaunchDaemon runs the runner as _tcrunner with umask 027', () => {
    const plist = read('launchd/com.team-console.runner.plist');
    expect(plist).toBe(launchDaemonPlist(DOCUMENTED_DEFAULTS));
    expect(plist).toContain('<key>UserName</key><string>_tcrunner</string>');
    expect(plist).toContain('<key>Umask</key><integer>23</integer>');
  });

  it('sudoers holds one rule: _tcrunner may run job-exec as _tcjob, nothing else', () => {
    const sudoers = read('sudoers/team-console-runner');
    expect(sudoers).toBe(sudoersRule(DOCUMENTED_DEFAULTS.prefix));
    const lines = sudoers.split('\n').filter((line) => line.trim() !== '' && !line.startsWith('#'));
    expect(lines).toEqual([
      'Defaults:_tcrunner !use_pty, !lecture',
      '_tcrunner ALL=(_tcjob) NOPASSWD: /usr/local/lib/team-console-runner/bin/job-exec',
    ]);
  });

  it('job-exec offers run, reap, helper, scheduled, wipe and sweep only, and reaps by the real and the effective user id', () => {
    const script = read('bin/job-exec');
    expect(script.startsWith('#!/bin/sh\n')).toBe(true);
    expect([...script.matchAll(/^ {2}([a-z*]+)\)$/gm)].map((match) => match[1])).toEqual([
      'run',
      'reap',
      'helper',
      'scheduled',
      'wipe',
      'sweep',
      '*',
    ]);
    expect(script).toContain('exec "$prefix/node" "$prefix/team-console-runner.mjs" job-exec');
    expect(script.indexOf('exec "$prefix/node"')).toBeLessThan(
      script.indexOf('exec node "$prefix/team-console-runner.mjs"'),
    );
    expect(script).toContain('/usr/bin/pkill -9 -U "$uid" || real=$?');
    expect(script).toContain('/usr/bin/pkill -9 -u "$uid" || effective=$?');
    for (const dir of ['/tmp', '/private/var/tmp', '/Users/Shared']) {
      expect(script).toContain(` ${dir} `);
    }
  });
});

/**
 * #600: the sweep's directory list, run for real with `/usr/bin/find` swapped for a fake that prints its arguments and
 * without the unlocking, so nothing of the developer's is deleted. On macOS it covers this user's `/var/folders/<..>/T` and `C` too.
 */
describe('job-exec sweep', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'job-exec-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const sweptDirs = (...extra: string[]): string[] => {
    const fakeFind = join(dir, 'find');
    writeFileSync(
      fakeFind,
      '#!/bin/sh\ncase "$*" in *-prune* | *-flags\\ sunlnk) printf \'%s\\n\' "$1" ;; esac\n',
    );
    chmodSync(fakeFind, 0o755);
    const script = join(dir, 'job-exec');
    writeFileSync(
      script,
      read('bin/job-exec').replaceAll('/usr/bin/find', fakeFind).replaceAll('/usr/bin/perl', '/usr/bin/true'),
    );
    return execFileSync('/bin/sh', [script, 'sweep', ...extra], { encoding: 'utf8' })
      .split('\n')
      .filter((line) => line !== '');
  };
  const darwinDir = (name: string): string =>
    execFileSync('/usr/bin/getconf', [name], { encoding: 'utf8' }).trim().replace(/\/$/, '');

  it('sweeps the shared temp directories that exist on this host', () => {
    expect(sweptDirs()).toContain('/var/tmp');
  });

  it.runIf(process.platform === 'darwin')(
    'sweeps the folder that holds the per-user Darwin directories',
    () => {
      const swept = sweptDirs();
      for (const name of ['DARWIN_USER_DIR', 'DARWIN_USER_TEMP_DIR', 'DARWIN_USER_CACHE_DIR']) {
        const path = darwinDir(name);
        expect(path).toMatch(/^\/var\/folders\/[^/]+\/[^/]+\/[0TC]$/);
        expect(swept).toContain(dirname(path));
      }
    },
  );

  it.runIf(process.platform !== 'darwin')('adds nothing where getconf has no Darwin user dirs', () => {
    expect(sweptDirs().some((path) => path.startsWith('/var/folders'))).toBe(false);
  });

  it('never sweeps a path the caller passes', () => {
    const planted = join(dir, 'planted');
    mkdirSync(planted);
    expect(sweptDirs(planted)).not.toContain(planted);
  });
});

/** The runner reads the exit code as pkill's own: 0 killed some, 1 found none, anything else is a failure. */
describe('job-exec reap', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'job-exec-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    [0, 0, 0],
    [0, 1, 0],
    [1, 0, 0],
    [1, 1, 1],
    [2, 0, 2],
    [1, 3, 3],
  ])('real user id %i, effective user id %i: exits %i', (real, effective, expected) => {
    const fakePkill = join(dir, 'pkill');
    writeFileSync(
      fakePkill,
      `#!/bin/sh\ncase "$2" in -U) exit ${String(real)} ;; -u) exit ${String(effective)} ;; esac\nexit 9\n`,
    );
    chmodSync(fakePkill, 0o755);
    const source = read('bin/job-exec');
    const script = join(dir, 'job-exec');
    writeFileSync(script, source.replaceAll('/usr/bin/pkill', fakePkill));
    // Never the real one here: it would end every process of whoever runs the specs.
    expect(readFileSync(script, 'utf8')).not.toContain('/usr/bin/pkill');
    expect(spawnSync('/bin/sh', [script, 'reap']).status).toBe(expected);
  });
});

/** #1567: which of the two tools the job user may still use, by each tool's own answer. */
describe('job-exec scheduled', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'job-exec-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const tool = (name: string, says: string, code: number): void => {
    writeFileSync(join(dir, name), `#!/bin/sh\nprintf '%s\\n' "${says}" >&2\nexit ${String(code)}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  const scheduled = (): string => {
    const script = join(dir, 'job-exec');
    writeFileSync(
      script,
      read('bin/job-exec')
        .replaceAll('/usr/bin/$tool', `${dir}/$tool`)
        .replaceAll('/usr/lib/cron/jobs', `${dir}/jobs`),
    );
    return execFileSync('/bin/sh', [script, 'scheduled'], { encoding: 'utf8' });
  };

  it.each([
    [
      'both refuse (macOS)',
      ['crontab: you (_tcjob) are not allowed to use this program', 1],
      ['at: you do not have permission to use this program', 1],
      '',
    ],
    [
      'both refuse (Linux)',
      ['You (_tcjob) are not allowed to use this program (crontab)', 1],
      ['You do not have permission to use at.', 1],
      '',
    ],
    ['no crontab yet, but allowed', ['no crontab for _tcjob', 1], ['', 0], 'crontab\nat\n'],
    ['a crontab that holds the refusal', ['# not allowed to use this program', 0], ['', 0], 'crontab\nat\n'],
    ['an answer it does not know', ['something else', 1], ['something else', 1], 'crontab\nat\n'],
  ] as const)('%s', (_name, [crontabSays, crontabCode], [atSays, atCode], expected) => {
    tool('crontab', crontabSays, crontabCode);
    tool('at', atSays, atCode);
    expect(scheduled()).toBe(expected);
  });

  it('names at jobs of this user that were there before the bar', () => {
    mkdirSync(join(dir, 'jobs'));
    expect(scheduled()).toBe('');
    writeFileSync(join(dir, 'jobs', 'a0001'), '');
    expect(scheduled()).toBe('at-jobs\n');
  });

  it('asks nothing of a tool the host does not have', () => {
    expect(scheduled()).toBe('');
  });

  // The real tools and lists, on CI's throwaway Mac only: it writes to /usr/lib/cron as root.
  it.runIf(process.platform === 'darwin' && process.env['RUNNER_ENVIRONMENT'] === 'github-hosted')(
    'reads the refusal of the real crontab and at once the user is in the deny lists',
    () => {
      const ask = (): string =>
        execFileSync('/bin/sh', [join(app, 'bin/job-exec'), 'scheduled'], { encoding: 'utf8' });
      const asRoot = (script: string): string =>
        execFileSync('/usr/bin/sudo', ['-n', '/bin/sh', '-c', script], { encoding: 'utf8' });
      expect(ask()).toBe('crontab\nat\n');
      asRoot(
        `for f in cron at; do cp -p /usr/lib/cron/$f.deny "${dir}/$f.deny"; echo "${userInfo().username}" >> /usr/lib/cron/$f.deny; done`,
      );
      try {
        expect(ask()).toBe('');
      } finally {
        asRoot(
          `for f in cron at; do cat "${dir}/$f.deny" > /usr/lib/cron/$f.deny; rm -f "${dir}/$f.deny"; done`,
        );
      }
    },
  );
});

/** #772: the runner process's PATH keeps the node's own directory first and adds Homebrew's bin for its tools. */
describe('servicePathOf', () => {
  it.each([
    [
      '/opt/homebrew/opt/node/bin/node',
      '/opt/homebrew/opt/node/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    ],
    ['/opt/homebrew/bin/node', '/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin'],
    [
      '/usr/local/opt/node@22/bin/node',
      '/usr/local/opt/node@22/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    ],
    ['/usr/local/bin/node', '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'],
  ])('%s → %s', (node, path) => {
    expect(servicePathOf(node)).toBe(path);
  });

  it("adds no directory for a node outside Homebrew's prefixes, even one shaped like a keg", () => {
    expect(homebrewBinOf('/home/me/opt/node/bin/node')).toBeNull();
    expect(homebrewBinOf('/opt/node/bin/node')).toBeNull();
    expect(homebrewBinOf('/usr/bin/node')).toBeNull();
    expect(homebrewBinOf('/opt/homebrew/opt/node/bin/node')).toBe('/opt/homebrew/bin');
    expect(homebrewBinOf('/home/linuxbrew/.linuxbrew/Cellar/node/26.0.0/bin/node')).toBe(
      '/home/linuxbrew/.linuxbrew/bin',
    );
  });
});
