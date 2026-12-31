import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Folders macOS makes for a program that asks for a temp folder of its own (`_set_user_dir_suffix`, as `trustd` does)
 * carry a flag that forbids even their owner to delete them. `job-exec sweep` must live with them and still leave
 * nothing in them. Run whole and unchanged, as a user made for it, so on CI's throwaway Mac only
 * (`runner-darwin-sweep`): such a folder cannot be removed again.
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

    beforeEach(() => {
      const asked = asUser(ask, 'com.example.kept');
      expect(asked).toMatchObject({ code: 0, stderr: '' });
      kept = asked.stdout.trim().replace(/\/$/, '');
      expect(kept).toMatch(/^\/var\/folders\/[^/]+\/[^/]+\/T\/com\.example\.kept$/);
      perUser = kept.replace(/\/T\/[^/]+$/, '');
    });

    it('is a folder its owner cannot delete, whose flag its owner can neither set nor clear', () => {
      expect(flagsOf(kept) & SF_NOUNLINK).toBe(SF_NOUNLINK);
      expect(asUser('/bin/rm', '-rf', kept).code).not.toBe(0);
      expect(asUser('/bin/mv', kept, `${perUser}/T/moved`).code).not.toBe(0);
      expect(asUser('/usr/bin/chflags', 'nosunlnk', kept).code).not.toBe(0);
      shell('mkdir "$1"', `${perUser}/T/own`);
      expect(asUser('/usr/bin/chflags', 'sunlnk', `${perUser}/T/own`).code).not.toBe(0);
      shell('cp -Rp "$1" "$2"; ditto "$1" "$3"', kept, `${perUser}/T/copy`, `${perUser}/T/ditto`);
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
        'echo x > "$1/file"; chflags uchg "$1/file"; xattr -w note words "$1"; chmod +a "everyone deny list,search,delete_child,readattr" "$1"; chmod 000 "$1"',
        kept,
      );
      expect(sweep()).toMatchObject({ code: 0, stderr: '' });
      expect(inside(kept)).toBe('');
      expect(asUser('/usr/bin/xattr', kept).stdout).not.toContain('note');
      expect(asUser('/bin/ls', '-lde', kept).stdout).not.toContain('deny');
    });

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

    it('is made nowhere but in the per-user folder', () => {
      const escape = `../../../../../../private/tmp/kept-escape`;
      asUser(ask, escape);
      expect(spawnSync('/bin/ls', ['-d', '/private/tmp/kept-escape']).status).not.toBe(0);
    });
  },
);
