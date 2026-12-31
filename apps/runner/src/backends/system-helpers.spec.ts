import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { hostExec } from '../host/exec';
import { judgeProcesses } from './system-helpers';

/** The kernel's own answers, on macOS (`runner-darwin-sweep`); the rules on them are in user.spec.ts. */
describe.runIf(process.platform === 'darwin')('which processes macOS itself runs', () => {
  const started: number[] = [];
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'helpers-'));
  });

  afterEach(() => {
    for (const pid of started.splice(0)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // It has ended by itself.
      }
    }
    rmSync(dir, { recursive: true, force: true });
  });

  /** Starts `program` as a job can: in a session of its own, its parent gone, so launchd is its parent. */
  const detached = (...program: string[]): number => {
    const file = join(dir, `pid-${String(started.length)}`);
    execFileSync('/usr/bin/perl', [
      '-MPOSIX',
      '-e',
      'my $f = shift; exit if fork; POSIX::setsid(); exit if fork; open F, ">", $f; print F $$; close F;' +
        ' open STDOUT, ">", "/dev/null"; open STDERR, ">", "/dev/null"; exec { $ARGV[0] } "distnoted", @ARGV[1..$#ARGV]',
      file,
      ...program,
    ]);
    const pid = Number(
      execFileSync('/bin/sh', ['-c', 'until [ -s "$1" ]; do sleep 0.05; done; cat "$1"', 'sh', file], {
        encoding: 'utf8',
      }),
    );
    started.push(pid);
    return pid;
  };
  /** What `job-exec helper` prints. */
  const printed = async (): Promise<string | null> => {
    const service = `user/${String(userInfo().uid)}/com.apple.distnoted.xpc.agent`;
    const { code, stdout } = await hostExec('/bin/launchctl', ['print', service]);
    return code === 0 ? stdout : null;
  };
  const system = (): number[] =>
    execFileSync('/usr/bin/pgrep', ['-u', userInfo().username, '-x', 'distnoted'], { encoding: 'utf8' })
      .trim()
      .split('\n')
      .map(Number);

  it('passes the distnoted that launchd runs for this user', async () => {
    const pids = system();
    expect(pids.length).toBeGreaterThan(0);
    expect(await judgeProcesses(hostExec, pids, process.pid, printed)).toEqual({ left: [], hasGone: false });
  });

  it('counts a detached process of a job that calls itself distnoted', async () => {
    const pid = detached('/usr/bin/tail', '-f', '/dev/null');
    expect(await judgeProcesses(hostExec, [pid], process.pid, printed)).toEqual({
      left: [pid],
      hasGone: false,
    });
  });

  // The real one ends by itself within moments when launchd did not start it, so it is stopped to be looked at.
  it('counts the real distnoted when a job started it', async () => {
    const file = join(dir, 'pid');
    writeFileSync(file, '');
    execFileSync('/bin/sh', [
      '-c',
      '/bin/sh -c \'kill -STOP $$; exec /usr/sbin/distnoted agent\' >/dev/null 2>&1 & echo $! > "$1"',
      'sh',
      file,
    ]);
    const pid = Number(readFileSync(file, 'utf8'));
    started.push(pid);
    process.kill(pid, 'SIGCONT');
    let command = '';
    for (let look = 0; look < 200 && !command.includes('/usr/sbin/distnoted'); look += 1) {
      const judged = await judgeProcesses(hostExec, [pid], process.pid, printed);
      expect(judged.left.includes(pid) || judged.hasGone).toBe(true);
      if (judged.hasGone) {
        break;
      }
      command = execFileSync('/bin/sh', ['-c', 'ps -o command= -p "$1" || :', 'sh', String(pid)], {
        encoding: 'utf8',
      });
    }
  });

  it('says that a process has gone, and counts what it may not judge', async () => {
    const pid = detached('/usr/bin/true');
    execFileSync('/bin/sh', ['-c', 'while kill -0 "$1" 2>/dev/null; do sleep 0.05; done', 'sh', String(pid)]);
    expect(await judgeProcesses(hostExec, [pid], process.pid, printed)).toEqual({ left: [], hasGone: true });
    expect((await judgeProcesses(hostExec, system(), pid, printed)).left).toEqual(system());
  });
});
