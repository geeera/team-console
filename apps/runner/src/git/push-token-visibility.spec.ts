import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { sentinels } from '../testing/fake-console';
import { scratchGitEnv, tokenFetchEnv, tokenGitEnv } from './token-git-env';

/**
 * Another system user of the host cannot see a job's token (#1371, #1695): a `git` started with the env a push or a fetch gets, looked
 * at through `ps`, `/proc` and macOS's KERN_PROCARGS2 by its own user, who must see it (or the test proves nothing),
 * and by `nobody`, who must not. Needs `sudo` without a password, so it runs on CI's Linux and macOS machines
 * (`lint-test-build`, `runner-darwin-sweep`), where it may not be skipped, and is skipped on a developer's machine.
 */

const canActAsAnother = spawnSync('sudo', ['-n', '-u', 'nobody', 'true'], { stdio: 'ignore' }).status === 0;
const BASIC = Buffer.from(`x-access-token:${sentinels.githubToken}`).toString('base64');

const LOOK = `
import ctypes, subprocess, sys
pid, secret = int(sys.argv[1]), sys.stdin.read().encode()
seen, looked = [], 0
def note(name, data):
    global looked
    looked += 1
    if secret in data:
        seen.append(name)
for flags in (["eww"], ["-Eww"], ["auxeww"]):
    note("ps", subprocess.run(["ps", *flags, "-p", str(pid)] if flags != ["auxeww"] else ["ps", *flags], capture_output=True).stdout)
if sys.platform == "darwin":
    libc = ctypes.CDLL(None, use_errno=True)
    mib = (ctypes.c_int * 3)(1, 49, pid)
    size = ctypes.c_size_t(1 << 20)
    buf = ctypes.create_string_buffer(size.value)
    note("kernel", buf.raw[:size.value] if libc.sysctl(mib, 3, buf, ctypes.byref(size), None, 0) == 0 else b"")
else:
    for name in ("environ", "cmdline"):
        try:
            with open(f"/proc/{pid}/{name}", "rb") as f:
                note("proc", f.read())
        except PermissionError:
            looked += 1
print(looked, ",".join(sorted(set(seen))) or "nothing")
`;

describe.each([
  ['push', tokenGitEnv],
  ['read', tokenFetchEnv],
])('the %s token in a git process of the runner (#1371, #1695)', (_label, envWithToken) => {
  let git: ChildProcess;

  beforeAll(async () => {
    const env = envWithToken(scratchGitEnv({ PATH: process.env['PATH'] }, '/nonexistent'), {
      url: 'https://github.com/acme/product.git',
      token: sentinels.githubToken,
    });
    // Waits for its stdin, as a push waits for the network.
    git = spawn('git', ['hash-object', '--stdin'], { env, stdio: ['pipe', 'ignore', 'ignore'] });
    await new Promise((resolve, reject) => {
      git.once('spawn', resolve);
      git.once('error', reject);
    });
  });

  afterAll(() => {
    git.kill();
  });

  /** How many places were looked at, and which of them showed the token. The token goes in on stdin, never in argv. */
  const look = (as: readonly string[]): string => {
    const [command = '', ...args] = [...as, 'python3', '-c', LOOK, String(git.pid)];
    return execFileSync(command, args, { input: BASIC, cwd: '/' }).toString().trim();
  };

  it('can be checked on CI', () => {
    expect(canActAsAnother || process.env['CI'] === undefined).toBe(true);
  });

  it.runIf(canActAsAnother)('is seen by the runner’s own user and by no other', () => {
    expect(look([])).toMatch(/^(4 .*kernel|5 .*proc)/);
    expect(look(['sudo', '-n', '-u', 'nobody'])).toMatch(/^[45] nothing$/);
  });
});
