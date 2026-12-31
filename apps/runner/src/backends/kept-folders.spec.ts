import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Folders macOS makes for a program that asks for a temp folder of its own (`_set_user_dir_suffix`, as `trustd` does)
 * carry a flag that forbids even their owner to delete them. `job-exec sweep` must live with the one named in it and
 * leave nothing in it. Run whole and unchanged, as a user made for it, so on CI's throwaway Mac only
 * (`runner-darwin-sweep`): only root can remove such a folder again.
 */
const USER = '_tcsweeptest';
const UID = '470';
const SF_NOUNLINK = 0x00100000;

const ASK = `
#include <limits.h>
#include <stdbool.h>
#include <stdio.h>
#include <unistd.h>
bool _set_user_dir_suffix(const char *suffix);
int main(int argc, char **argv) {
  char path[PATH_MAX];
  if (argc != 2 || !_set_user_dir_suffix(argv[1])) return 2;
  if (confstr(_CS_DARWIN_USER_TEMP_DIR, path, sizeof path) == 0) return 3;
  puts(path);
  return 0;
}
`;

describe.runIf(process.platform === 'darwin' && process.env['RUNNER_ENVIRONMENT'] === 'github-hosted')(
  'job-exec sweep and the folders macOS keeps',
  { timeout: 60_000 },
  () => {
    let dir: string;
    let ask: string;
    let kept: string;
    let perUser: string;

    const asRoot = (...command: string[]): string =>
      execFileSync('/usr/bin/sudo', ['-n', ...command], { encoding: 'utf8' });
    const asUser = (...command: string[]): { code: number | null; stdout: string; stderr: string } => {
      const { status, stdout, stderr } = spawnSync('/usr/bin/sudo', ['-n', '-u', USER, ...command], {
        encoding: 'utf8',
        cwd: '/',
      });
      return { code: status, stdout, stderr };
    };
    const shell = (script: string, ...args: string[]): void => {
      expect(asUser('/bin/sh', '-ec', script, 'sh', ...args)).toEqual({ code: 0, stdout: '', stderr: '' });
    };
    const sweep = (): ReturnType<typeof asUser> => asUser('/bin/sh', join(dir, 'job-exec'), 'sweep');
    const flagsOf = (path: string): number =>
      Number.parseInt(asRoot('/usr/bin/stat', '-f', '%Xf', path).trim(), 16);
    const inside = (path: string): string => asRoot('/usr/bin/find', path, '-mindepth', '1');

    beforeAll(() => {
      dir = mkdtempSync('/private/tmp/kept-');
      chmodSync(dir, 0o755);
      copyFileSync(join(import.meta.dirname, '../../bin/job-exec'), join(dir, 'job-exec'));
      chmodSync(join(dir, 'job-exec'), 0o755);
      ask = join(dir, 'ask');
      writeFileSync(`${ask}.c`, ASK);
      execFileSync('/usr/bin/cc', ['-o', ask, `${ask}.c`]);
      for (const attribute of [
        [],
        ['UniqueID', UID],
        ['PrimaryGroupID', '20'],
        ['UserShell', '/usr/bin/false'],
        ['NFSHomeDirectory', '/var/empty'],
      ]) {
        asRoot('/usr/bin/dscl', '.', '-create', `/Users/${USER}`, ...attribute);
      }
    });

    afterAll(() => {
      asRoot('/usr/bin/dscl', '.', '-delete', `/Users/${USER}`);
      rmSync(dir, { recursive: true, force: true });
    });

    // GitHub's Macs run without System Integrity Protection: macOS still sets the flag there, but enforces neither it
    // nor its own attributes.
    const isProtected = /status: enabled/.test(
      execFileSync('/usr/bin/csrutil', ['status'], { encoding: 'utf8' }),
    );
    /** Undeletable for its owner on every Mac. */
    const holdAsRoot = (path: string): string => asRoot('/usr/bin/chflags', 'sunlnk,schg', path);

    const askFor = (name: string): string => {
      const { code, stdout, stderr } = asUser(ask, name);
      expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
      return stdout.trim().replace(/\/$/, '');
    };
    /** What the runbook tells the owner to do with a folder that fails the sweep. */
    const removeAsRoot = (path: string): void => {
      asRoot('/usr/bin/chflags', 'nosunlnk,noschg', path);
      asRoot('/bin/rm', '-rf', path);
    };

    beforeEach(() => {
      kept = askFor('com.apple.trustd');
      expect(kept).toMatch(/^\/var\/folders\/[^/]+\/[^/]+\/T\/com\.apple\.trustd$/);
      perUser = kept.replace(/\/T\/[^/]+$/, '');
    });

    afterEach(() => {
      removeAsRoot(kept);
    });

    it('is a folder its owner cannot delete, whose flag its owner can neither set nor clear', () => {
      expect(flagsOf(kept) & SF_NOUNLINK).toBe(SF_NOUNLINK);
      if (isProtected) {
        expect(asUser('/bin/rm', '-rf', kept).code).not.toBe(0);
        expect(asUser('/bin/mv', kept, `${perUser}/T/moved`).code).not.toBe(0);
      }
      expect(asUser('/usr/bin/chflags', 'nosunlnk', kept).code).not.toBe(0);
      shell('mkdir "$1"', `${perUser}/T/own`);
      expect(asUser('/usr/bin/chflags', 'sunlnk', `${perUser}/T/own`).code).not.toBe(0);
      // Both make the copy; that the flag is refused is no failure of ditto's.
      expect(asUser('/bin/cp', '-Rp', kept, `${perUser}/T/copy`).stderr).toContain('Operation not permitted');
      asUser('/usr/bin/ditto', kept, `${perUser}/T/ditto`);
      for (const name of ['own', 'copy', 'ditto']) {
        expect(flagsOf(`${perUser}/T/${name}`) & SF_NOUNLINK).toBe(0);
      }
    });

    it('stays, is emptied, and does not fail the sweep, however often it runs', () => {
      shell('mkdir -p "$1/a/b"; echo x > "$1/a/b/file"; echo x > "$1/.hidden"', kept);
      expect(sweep()).toMatchObject({ code: 0, stderr: '' });
      expect(inside(kept)).toBe('');
      expect(sweep()).toEqual({ code: 0, stdout: '', stderr: '' });
      expect(flagsOf(kept) & SF_NOUNLINK).toBe(SF_NOUNLINK);
    });

    it('is emptied when the job closed and locked it, and what is in it', () => {
      shell(
        'echo x > "$1/file"; chflags uchg "$1/file"; xattr -w note words "$1"; chmod 000 "$1"; chmod +a "everyone deny list,search,delete_child,readattr" "$1"',
        kept,
      );
      expect(sweep()).toMatchObject({ code: 0, stderr: '' });
      expect(inside(kept)).toBe('');
      expect(asUser('/usr/bin/xattr', kept).stdout).not.toContain('note');
      expect(asUser('/bin/ls', '-lde', kept).stdout).not.toContain('deny');
    });

    it.each(['T/com.apple.trustd', 'T', 'C', '.'])(
      'leaves no ACL and no attribute of a job’s on %s',
      (name) => {
        const folder = `${perUser}/${name}`;
        shell(
          `i=0; while [ $i -lt 700 ]; do xattr -w "note-$i-$(printf %0100d 0)" x "$1"; i=$((i+1)); done
         xattr -w big "$(printf %0200000d 0)" "$1"
         chmod +a "everyone allow add_file,add_subdirectory" "$1"; chflags uchg "$1"`,
          folder,
        );
        expect(sweep()).toMatchObject({ code: 0, stderr: '' });
        expect(asUser('/usr/bin/xattr', folder).stdout).not.toMatch(/note|big/);
        expect(asUser('/bin/ls', '-lde', folder).stdout).not.toContain('allow');
      },
    );

    it('is emptied when the job made it immutable, or closed the folder that holds it', () => {
      shell('echo x > "$1/file"; chflags uchg "$1"; chmod 000 "$2/T"; chmod 000 "$2"', kept, perUser);
      expect(sweep()).toMatchObject({ code: 0, stderr: '' });
      expect(inside(kept)).toBe('');
      expect(flagsOf(kept)).toBe(SF_NOUNLINK);
    });

    it('does not hide a leftover: what cannot be removed from it still fails the sweep', () => {
      const file = `${kept}/stuck`;
      shell('echo x > "$1"', file);
      asRoot('/usr/bin/chflags', 'schg', file);
      try {
        const { code, stderr } = sweep();
        expect(code).toBe(1);
        expect(stderr).toContain(file);
      } finally {
        asRoot('/usr/bin/chflags', 'noschg', file);
      }
    });

    it('leaves the folder exactly as macOS made it', () => {
      const look = (): string => asRoot('/usr/bin/stat', '-f', '%Su %g %Lp %Xf', kept).trim();
      const made = look();
      expect(made).toMatch(new RegExp(`^${USER} \\d+ 700 100000$`));
      shell('chmod 1777 "$1"', kept);
      expect(sweep().code).toBe(0);
      expect(look()).toBe(made);
      const names = asUser('/usr/bin/xattr', kept).stdout.split('\n');
      expect(names.filter((name) => !/^(com\.apple\.(rootless|provenance))?$/.test(name))).toEqual([]);
    });

    const valueOf = (name: string): string => asUser('/usr/bin/xattr', '-px', name, kept).stdout;

    it('lets no job write the attribute com.apple.rootless', () => {
      const before = valueOf('com.apple.rootless');
      asUser('/usr/bin/xattr', '-w', 'com.apple.rootless', 'words', kept);
      expect(valueOf('com.apple.rootless')).toBe(before);
    });

    it('keeps no value of a job’s in the attribute com.apple.provenance that is longer than macOS’s', () => {
      const before = valueOf('com.apple.provenance');
      asUser('/usr/bin/xattr', '-w', 'com.apple.provenance', 'twelve bytes', kept);
      expect(valueOf('com.apple.provenance') === before).toBe(isProtected);
      expect(sweep()).toMatchObject({ code: 0, stderr: '' });
      expect(valueOf('com.apple.provenance')).toBe(before);
    });

    it('fails, naming it, when the folder has another flag of root’s', () => {
      asRoot('/usr/bin/chflags', 'sunlnk,sappnd', kept);
      try {
        expect(sweep()).toMatchObject({ code: 1, stderr: expect.stringContaining(kept) });
      } finally {
        asRoot('/usr/bin/chflags', 'nosappnd', kept);
      }
    });

    it.each(['com.apple.trustd2', 'com.example.kept'])(
      'fails, naming it, for the undeletable folder %s, until root removes it',
      (name) => {
        const other = askFor(name);
        expect(flagsOf(other) & SF_NOUNLINK).toBe(SF_NOUNLINK);
        holdAsRoot(other);
        try {
          expect(sweep()).toMatchObject({ code: 1, stderr: expect.stringContaining(other) });
        } finally {
          removeAsRoot(other);
        }
        expect(sweep()).toMatchObject({ code: 0, stderr: '' });
      },
    );

    it('fails for one below a folder of the job’s own', () => {
      const other = `${perUser}/T/a/com.apple.trustd`;
      shell('mkdir -p "$1"', other);
      holdAsRoot(other);
      try {
        expect(sweep()).toMatchObject({ code: 1, stderr: expect.stringContaining(other) });
      } finally {
        removeAsRoot(other);
        asRoot('/bin/rm', '-rf', `${perUser}/T/a`);
      }
    });

    it('lets launchd name the distnoted it runs for the user', () => {
      const { code, stdout } = asUser('/bin/sh', join(dir, 'job-exec'), 'helper');
      expect(code).toBe(0);
      expect(stdout).toContain('path = /System/Library/LaunchAgents/com.apple.distnoted.xpc.agent.plist');
    });

    it('is made nowhere but in the per-user folder', () => {
      expect(asUser(ask, '../../../../../../private/tmp/kept-escape').code).toBe(2);
      expect(asUser(ask, 'com.apple.trustd/nested').code).toBe(2);
      expect(existsSync('/private/tmp/kept-escape')).toBe(false);
      const target = `${perUser}/T/target`;
      shell('mkdir "$1"; echo x > "$1/file"; ln -s "$1" "$2"', target, `${perUser}/T/com.example.link`);
      const asked = asUser(ask, 'com.example.link');
      expect(flagsOf(target) & SF_NOUNLINK).toBe(0);
      expect(inside(target)).toContain('file');
      if (asked.code === 0 && flagsOf(`${perUser}/T/com.example.link`) === SF_NOUNLINK) {
        removeAsRoot(`${perUser}/T/com.example.link`);
      }
    });
  },
);
