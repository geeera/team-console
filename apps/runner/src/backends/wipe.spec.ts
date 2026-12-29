import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../git/workspace';

/**
 * Threat model C14, "a job makes its own files undeletable": `job-exec wipe` and `sweep` on real files, as this user.
 * Every path is under a temp directory of the test; the sweep's own list is replaced, so nothing of the developer's
 * is touched.
 */

const onMac = process.platform === 'darwin';
const source = readFileSync(join(import.meta.dirname, '../../bin/job-exec'), 'utf8');
const modeOf = (path: string): number => statSync(path).mode & 0o7777;

/** Refuses its owner everything the usual tools need, their own `stat` included. */
const DENY_ALL =
  'everyone deny readattr,readextattr,readsecurity,list,search,delete,delete_child,writeattr,writesecurity,chown';

describe('the end of a job’s files (#1554)', () => {
  let dir: string;
  let root: string;
  let script: string;
  const mounted: string[] = [];

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'wipe-')));
    root = join(dir, 'root');
    mkdirSync(root);
    script = join(dir, 'job-exec');
    writeFileSync(script, source);
  });

  afterEach(() => {
    for (const path of mounted.splice(0)) {
      spawnSync('/sbin/umount', ['-f', path]);
    }
    if (onMac) {
      spawnSync('/usr/bin/chflags', ['-R', 'nouchg,nouappnd', dir]);
      spawnSync('/bin/chmod', ['-RN', dir]);
    }
    spawnSync('/bin/chmod', ['-R', 'u+rwX', dir]);
    rmSync(dir, { recursive: true, force: true });
  });

  const run = (...args: string[]): { code: number | null; stdout: string; stderr: string } => {
    const { status, stdout, stderr } = spawnSync('/bin/sh', [script, ...args], { encoding: 'utf8' });
    return { code: status, stdout, stderr };
  };
  const tree = (at: string): void => {
    mkdirSync(join(at, 'home/a/b/c'), { recursive: true });
    writeFileSync(join(at, 'home/a/file'), 'x');
    writeFileSync(join(at, 'home/a/b/c/file'), 'x');
    writeFileSync(join(at, '.hidden'), 'x');
  };
  /** What a job can do without any right: mount a file system over a directory of its own. */
  const mount = (path: string): void => {
    mkdirSync(path, { recursive: true });
    execFileSync('/sbin/mount_devfs', ['devfs', path]);
    mounted.push(path);
  };
  const chflags = (flags: string, path: string): void => {
    execFileSync('/usr/bin/chflags', ['-h', flags, path]);
  };
  const deny = (entry: string, path: string): void => {
    execFileSync('/bin/chmod', ['-h', '+a', entry, path]);
  };

  describe('job-exec wipe', () => {
    it('empties the root and leaves the root itself to the runner', () => {
      tree(root);
      expect(run('wipe', root)).toEqual({ code: 0, stdout: '', stderr: '' });
      expect(readdirSync(root)).toEqual([]);
    });

    it('removes nested directories of mode 000', () => {
      tree(root);
      for (const path of ['home/a/b/c', 'home/a/b', 'home/a', 'home']) {
        chmodSync(join(root, path), 0o000);
      }
      expect(run('wipe', root).code).toBe(0);
      expect(readdirSync(root)).toEqual([]);
    });

    it('never follows a link and never changes the mode of a hard-linked file', () => {
      const config = join(dir, 'config.json');
      writeFileSync(config, '{}', { mode: 0o600 });
      const outside = join(dir, 'outside');
      mkdirSync(outside, { mode: 0o500 });
      tree(root);
      linkSync(config, join(root, 'home/a/config.json'));
      symlinkSync(outside, join(root, 'home/a/link'));
      chmodSync(join(root, 'home/a'), 0o000);
      expect(run('wipe', root).code).toBe(0);
      expect(readdirSync(root)).toEqual([]);
      expect(modeOf(config)).toBe(0o600);
      expect(readFileSync(config, 'utf8')).toBe('{}');
      expect(modeOf(outside)).toBe(0o500);
    });

    it('fails, naming what is left, when an entry cannot be removed', () => {
      tree(root);
      chmodSync(root, 0o500);
      const { code, stderr } = run('wipe', root);
      expect(code).toBe(1);
      expect(stderr).toContain(join(root, 'home'));
    });

    it('refuses a root that is missing, relative or a link', () => {
      const link = join(dir, 'link');
      symlinkSync(root, link);
      for (const args of [[], [join(dir, 'missing')], ['root'], [link]]) {
        expect(run('wipe', ...args).code).toBe(2);
      }
    });

    describe.runIf(onMac)('on macOS', () => {
      it('removes immutable and append-only files and directories', () => {
        tree(root);
        chflags('uchg', join(root, 'home/a/b/c/file'));
        chflags('uappnd', join(root, 'home/a/file'));
        chflags('uchg', join(root, 'home/a/b'));
        chflags('uchg', join(root, '.hidden'));
        expect(run('wipe', root).code).toBe(0);
        expect(readdirSync(root)).toEqual([]);
      });

      it('unmounts what the job mounted, a path with a space included', () => {
        tree(root);
        mount(join(root, 'home/a/mount'));
        mount(join(root, 'mount with space'));
        expect(run('wipe', root)).toEqual({ code: 0, stdout: '', stderr: '' });
        expect(readdirSync(root)).toEqual([]);
      });

      it('fails and deletes nothing when a mount stays', () => {
        tree(root);
        mount(join(root, 'mount'));
        // An unmount(2) that does nothing: getpid.
        writeFileSync(script, source.replace('(347, 159,', '(347, 20,'));
        const { code, stderr } = run('wipe', root);
        expect(code).toBe(1);
        expect(stderr).toContain(join(root, 'mount'));
        expect(readdirSync(root).sort()).toEqual(['.hidden', 'home', 'mount']);
      });

      it('fails when the mounts cannot be read', () => {
        writeFileSync(script, source.replaceAll('/usr/bin/perl', '/usr/bin/false'));
        expect(run('wipe', root).code).toBe(1);
      });

      it('removes what an ACL protects from deletion', () => {
        tree(root);
        deny('everyone deny delete', join(root, 'home/a/file'));
        deny('everyone deny delete,delete_child', join(root, 'home/a'));
        expect(run('wipe', root).code).toBe(0);
        expect(readdirSync(root)).toEqual([]);
      });

      it('removes entries that are immutable and refuse even a stat, at every depth and through links', () => {
        const target = join(dir, 'target');
        writeFileSync(target, 'x', { mode: 0o600 });
        execFileSync('/usr/bin/chflags', ['uchg', target]);
        tree(root);
        symlinkSync(target, join(root, 'home/a/link'));
        const locked = ['home/a/b/c/file', 'home/a/b/c', 'home/a/b', 'home/a/link', 'home/a', 'home'];
        for (const path of locked) {
          deny(DENY_ALL, join(root, path));
          // chflags(1) cannot stat it any more; the system call still sets the flag. It follows a link, so not there.
          if (!path.endsWith('link')) {
            const set = 'exit(syscall(34, $ARGV[0], 2) == 0 ? 0 : 1)';
            execFileSync('/usr/bin/perl', ['-e', set, join(root, path)]);
          }
        }
        expect(run('wipe', root)).toEqual({ code: 0, stdout: '', stderr: '' });
        expect(readdirSync(root)).toEqual([]);
        // The link's target is another file: its flag stays.
        expect(execFileSync('/usr/bin/stat', ['-f', '%Sf', target], { encoding: 'utf8' }).trim()).toBe(
          'uchg',
        );
      });
    });
  });

  describe('job-exec sweep', () => {
    const DIRS = '/tmp /private/tmp /private/var/tmp /var/tmp /Users/Shared /Library/Caches /dev/shm';
    let shared: string;

    let user: string;
    const useGetconf = (body: string): void => {
      const getconf = join(dir, 'getconf');
      writeFileSync(getconf, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      writeFileSync(
        script,
        source
          // First: on macOS the temp directory these paths are in is itself under /var/folders.
          .replaceAll('/var/folders/', join(dir, 'folders/'))
          .replace(DIRS, shared)
          .replaceAll('/usr/bin/getconf', getconf),
      );
    };

    beforeEach(() => {
      shared = join(dir, 'shared');
      mkdirSync(shared);
      user = join(dir, 'folders/ab/cdef');
      mkdirSync(user, { recursive: true });
      expect(source).toContain(DIRS);
      useGetconf(`echo ${user}/T/`);
    });

    it('prints each entry it removes, once, and nothing when there is none', () => {
      expect(run('sweep')).toEqual({ code: 0, stdout: '', stderr: '' });
      mkdirSync(join(shared, 'planted/deep'), { recursive: true });
      writeFileSync(join(shared, 'file'), 'x');
      const { code, stdout } = run('sweep');
      expect(code).toBe(0);
      expect(stdout.trim().split('\n').sort()).toEqual([join(shared, 'file'), join(shared, 'planted')]);
      expect(readdirSync(shared)).toEqual([]);
    });

    it('removes a directory of mode 000', () => {
      mkdirSync(join(shared, 'planted/deep'), { recursive: true });
      chmodSync(join(shared, 'planted'), 0o000);
      expect(run('sweep').code).toBe(0);
      expect(readdirSync(shared)).toEqual([]);
    });

    it('fails and names on stderr what it could not remove', () => {
      writeFileSync(join(shared, 'stuck'), 'x');
      chmodSync(shared, 0o500);
      const { code, stderr } = run('sweep');
      expect(code).toBe(1);
      expect(stderr).toContain(join(shared, 'stuck'));
    });

    it.runIf(onMac)('removes what a flag and an ACL protect', () => {
      mkdirSync(join(shared, 'planted'));
      writeFileSync(join(shared, 'planted/file'), 'x');
      deny('everyone deny delete', join(shared, 'planted/file'));
      chflags('uchg', join(shared, 'planted/file'));
      chflags('uchg', join(shared, 'planted'));
      expect(run('sweep').code).toBe(0);
      expect(readdirSync(shared)).toEqual([]);
    });

    it('empties the per-user folder and keeps the system’s own 0, C, T and X', () => {
      for (const name of ['0', 'C', 'T', 'X']) {
        mkdirSync(join(user, name, 'left'), { recursive: true });
      }
      mkdirSync(join(user, 'extra'));
      expect(run('sweep').code).toBe(0);
      expect(readdirSync(user).sort()).toEqual(['0', 'C', 'T', 'X']);
      for (const name of ['0', 'C', 'T', 'X']) {
        expect(readdirSync(join(user, name))).toEqual([]);
      }
    });

    it.runIf(onMac)('unmounts what the job mounted, over its own per-user folder too', () => {
      mount(join(shared, 'mount'));
      mount(user);
      expect(run('sweep').code).toBe(0);
      expect(readdirSync(shared)).toEqual([]);
      expect(readdirSync(user)).toEqual([]);
    });

    // A volume that ignores ownership shows every file as the reader's own, so `-user` alone would match it.
    it.runIf(onMac)('deletes nothing on a volume someone else mounted there', { timeout: 30_000 }, () => {
      const image = join(dir, 'image.dmg');
      const volume = join(shared, 'volume');
      mkdirSync(volume);
      execFileSync('/usr/bin/hdiutil', [
        'create',
        '-quiet',
        '-size',
        '2m',
        '-fs',
        'HFS+',
        '-volname',
        't',
        image,
      ]);
      const attached = ['attach', '-nobrowse', '-owners', 'off', '-mountpoint', volume, image];
      const device = /^\/dev\/disk\d+/.exec(
        execFileSync('/usr/bin/hdiutil', attached, { encoding: 'utf8' }),
      )?.[0];
      try {
        writeFileSync(join(volume, 'theirs'), 'x');
        // Every mount here is this user's; an owner nobody has makes it someone else's.
        writeFileSync(script, readFileSync(script, 'utf8').replace('$owner == $<', '$owner == 4294967294'));
        run('sweep');
        expect(readFileSync(join(volume, 'theirs'), 'utf8')).toBe('x');
      } finally {
        spawnSync('/usr/bin/hdiutil', ['detach', '-force', '-quiet', device ?? volume]);
      }
    });

    it('fails before removing anything when the temp directory is not where the system keeps it', () => {
      writeFileSync(join(shared, 'file'), 'x');
      useGetconf('echo /Users/someone/T/');
      expect(run('sweep').code).toBe(1);
      expect(readdirSync(shared)).toEqual(['file']);
    });

    it.runIf(onMac)('fails when macOS names no temp directory', () => {
      useGetconf('exit 1');
      expect(run('sweep').code).toBe(1);
    });
  });

  describe('removeTree', () => {
    it('opens closed directories and changes the mode of no file', async () => {
      const config = join(dir, 'config.json');
      writeFileSync(config, '{}', { mode: 0o600 });
      tree(root);
      linkSync(config, join(root, 'home/a/config.json'));
      chmodSync(join(root, 'home/a/b'), 0o000);
      chmodSync(join(root, 'home/a'), 0o555);
      await removeTree(root);
      expect(existsSync(root)).toBe(false);
      expect(modeOf(config)).toBe(0o600);
    });

    it.runIf(onMac)('refuses a mount below it and deletes nothing', async () => {
      tree(root);
      mount(join(root, 'mount'));
      await expect(removeTree(root)).rejects.toThrow(/mount is on another file system/);
      expect(readdirSync(root).sort()).toEqual(['.hidden', 'home', 'mount']);
    });
  });
});
