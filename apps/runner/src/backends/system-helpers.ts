import type { Exec } from '../host/exec';

/**
 * Which processes of the job user macOS itself runs. launchd keeps `distnoted` alive for every user that has ever run
 * something, and starts it again as soon as a reap has killed it, so "no process is left" never holds for long.
 *
 * Told apart by what the kernel says, never by a name or an argument, which a process chooses:
 * - its coalition is not the runner's. A process gets its coalition from the one that started it and only the system
 *   can give it another, so whatever a job started is in the runner's, detached or not; launchd gives each service its
 *   own. The parent proves nothing: that of a detached process is launchd too;
 * - its program is the file on the sealed system volume, signed by Apple, unchanged and not being debugged;
 * - it is the process launchd names for the service of Apple's own plist, with exactly that plist's arguments.
 */
const HELPER = '/usr/sbin/distnoted';
const PERL = '/usr/bin/perl';
const LAUNCHD = '1';

const CS_VALID = 0x1;
const CS_PLATFORM_BINARY = 0x4000000;
const CS_DEBUGGED = 0x10000000;

/**
 * One line per pid: `<pid> gone`, or `<pid> <parent> <coalition> <signing flags> <1 when the program is the helper>`.
 * A pid that cannot be read whole gets no line, and so counts as a job's.
 */
const FACTS = `
use strict;
my ($proc_info, $csops, $esrch) = (336, 169, 3);
my $helper = shift @ARGV;
sub info {
  my ($pid, $flavor, $size) = @_;
  my $buffer = "\\0" x $size;
  $! = 0;
  # PROC_INFO_CALL_PIDINFO
  return syscall($proc_info, 2, $pid, $flavor, 0, $buffer, $size) < 0 ? undef : $buffer;
}
for my $pid (map { $_ + 0 } @ARGV) {
  # PROC_PIDUNIQIDENTIFIERINFO: uuid, the process's own id, which is never used again, and its parent's
  my $unique = info($pid, 17, 56);
  if (!defined $unique) {
    print "$pid gone\\n" if $! == $esrch;
    next;
  }
  my ($id, $parent) = unpack 'x16 Q Q', $unique;
  my $coalitions = info($pid, 20, 40);
  my $path = info($pid, 11, 4096);
  my $flags = "\\0" x 4;
  my $signed = syscall($csops, $pid, 0, $flags, 4) == 0;
  my $again = info($pid, 17, 56);
  next unless defined $coalitions && defined $path && $signed && defined $again;
  next unless $id == unpack 'x16 Q', $again;
  my $is_helper = unpack('Z*', $path) eq $helper ? 1 : 0;
  print join(' ', $pid, $parent, unpack('Q', $coalitions), unpack('L', $flags), $is_helper), "\\n";
}
`;

export interface Judged {
  /** Not macOS's own: what a job left, or what could not be judged. */
  readonly left: readonly number[];
  /** Ended before it could be judged: what it may have started is not in the list. */
  readonly hasGone: boolean;
}

const SERVICE_PLIST = '/System/Library/LaunchAgents/com.apple.distnoted.xpc.agent.plist';

/**
 * The pid in `launchctl print` of the service, or null unless it is Apple's own and runs. A value in there may hold
 * line breaks, so each line that is read must be there exactly once.
 */
function servicePidOf(printed: string): number | null {
  const lines = printed.split('\n');
  const valueOf = (key: string): string | null => {
    const found = lines.filter((line) => line.startsWith(`\t${key} = `));
    return found.length === 1 ? (found[0]?.slice(key.length + 4) ?? null) : null;
  };
  const at = lines.indexOf('\targuments = {');
  const pid = valueOf('pid');
  const isApples =
    valueOf('path') === SERVICE_PLIST &&
    valueOf('program') === HELPER &&
    valueOf('state') === 'running' &&
    valueOf('arguments') === '{' &&
    lines.slice(at + 1, at + 4).join('\n') === `\t\t${HELPER}\n\t\tagent\n\t}`;
  return isApples && pid !== null && /^[1-9]\d*$/.test(pid) ? Number(pid) : null;
}

/** `printService` answers `job-exec helper`, which the job user itself must ask; null when it was refused. */
export async function judgeProcesses(
  exec: Exec,
  pids: readonly number[],
  runnerPid: number,
  printService: () => Promise<string | null>,
): Promise<Judged> {
  const servicePid = servicePidOf((await printService()) ?? '');
  const { code, stdout } = await exec(PERL, ['-e', FACTS, HELPER, ...[runnerPid, ...pids].map(String)], {
    timeoutMs: 10_000,
  });
  if (code !== 0) {
    return { left: pids, hasGone: false };
  }
  const facts = new Map(
    stdout.split('\n').map((line) => {
      const [pid, ...rest] = line.split(' ');
      return [Number(pid), rest] as const;
    }),
  );
  const own = facts.get(runnerPid)?.[1];
  const isGone = (pid: number): boolean => facts.get(pid)?.[0] === 'gone';
  const isHelper = (pid: number): boolean => {
    const [parent, coalition, signing, isProgram] = facts.get(pid) ?? [];
    const flags = Number(signing);
    return (
      pid === servicePid &&
      own !== undefined &&
      /^[1-9]\d*$/.test(own) &&
      coalition !== undefined &&
      /^[1-9]\d*$/.test(coalition) &&
      coalition !== own &&
      parent === LAUNCHD &&
      isProgram === '1' &&
      (flags & CS_VALID) !== 0 &&
      (flags & CS_PLATFORM_BINARY) !== 0 &&
      (flags & CS_DEBUGGED) === 0
    );
  };
  return {
    left: pids.filter((pid) => !isGone(pid) && !isHelper(pid)),
    hasGone: pids.some(isGone),
  };
}
