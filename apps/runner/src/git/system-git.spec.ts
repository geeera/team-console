import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Sandbox } from '../backends/backend';
import { makeRunnerHome } from '../testing/job-fixture';
import { parseGitConfigList, refusedGitConfig } from './git-config';
import { hostGitProblem } from './host-git-check';
import { cloneForJob, mirrorPathOf, syncMirror, vendorPlugin, type GitEnvs } from './workspace';

/**
 * #1613: macOS's own `/usr/bin/git` (Apple's, from Xcode or from the Command Line Tools) through the whole path a job
 * takes: the mirror is made and fetched, the job's clone made from it, the plugin vendored, and the runner check's git
 * part passes. Runs in CI's macOS job (`runner-darwin-sweep`); skipped elsewhere.
 */

const SYSTEM_GIT_PATH = '/usr/bin:/bin';
const COMMAND_LINE_TOOLS = '/Library/Developer/CommandLineTools';
const isDarwin = process.platform === 'darwin';

const developerDirs: readonly { readonly name: string; readonly env: Readonly<Record<string, string>> }[] = [
  { name: 'the selected developer directory (Xcode where installed)', env: {} },
  ...(isDarwin && existsSync(join(COMMAND_LINE_TOOLS, 'usr', 'bin', 'git'))
    ? [{ name: 'the Command Line Tools', env: { DEVELOPER_DIR: COMMAND_LINE_TOOLS } }]
    : []),
];

describe.each(developerDirs)('the system git with $name', { timeout: 60_000 }, ({ env }) => {
  let fixture: Awaited<ReturnType<typeof makeRunnerHome>>;
  let envs: GitEnvs;
  let jobHome: string;

  beforeEach(async () => {
    fixture = await makeRunnerHome();
    jobHome = join(fixture.root, 'job-home');
    await mkdir(jobHome);
    const base = { PATH: SYSTEM_GIT_PATH, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...env };
    envs = {
      runner: { ...base, HOME: join(fixture.root, 'runner-home') },
      job: { ...base, HOME: jobHome },
    };
  });

  afterEach(async () => {
    await fixture.done();
  });

  const systemGit = (args: readonly string[], extra: Readonly<Record<string, string>> = {}): string =>
    execFileSync('/usr/bin/git', [...args], { env: { ...envs.job, ...extra } }).toString();

  it.runIf(isDarwin)('is Apple’s git, and its own file is what the listing leaves out', () => {
    expect(systemGit(['--version'])).toMatch(/Apple Git/);
    const bare = join(fixture.root, 'probe.git');
    systemGit(['init', '--bare', '--quiet', '--template=', '--', bare]);
    const listing = ['--git-dir', bare, 'config', '--list', '--show-scope', '--show-origin', '--null'];
    const expected = { kind: 'mirror', originUrl: '', allowedHelper: null } as const;
    // Whatever the host's own file holds is refused when listed: the scope alone admits nothing.
    const withHostFile = parseGitConfigList(systemGit(listing));
    for (const entry of withHostFile.filter((listed) => listed.scope !== 'local')) {
      expect(refusedGitConfig([entry], expected)).toEqual([expect.stringContaining(`, ${entry.scope})`)]);
    }
    const withoutHostFile = parseGitConfigList(systemGit(listing, { GIT_CONFIG_NOSYSTEM: '1' }));
    expect(withoutHostFile.map((entry) => entry.scope)).toEqual(withoutHostFile.map(() => 'local'));
    expect(refusedGitConfig(withoutHostFile, expected)).toEqual([]);
  });

  it.runIf(isDarwin)(
    'makes and fetches the mirror, clones the job’s copy and vendors the plugin',
    async () => {
      await syncMirror(fixture.home, 'team-console', fixture.repo, envs);
      // The second sync takes the fetch path of an existing mirror.
      const mirror = await syncMirror(fixture.home, 'team-console', fixture.repo, envs);
      expect(mirror).toBe(mirrorPathOf(fixture.home, 'team-console'));
      const clone = join(fixture.root, 'clone');
      await cloneForJob(mirror, clone, fixture.repo, envs);
      expect(systemGit(['-C', clone, 'log', '-1', '--format=%s']).trim()).toBe('init');
      const diffClone = join(fixture.root, 'diff-clone');
      await cloneForJob(mirror, diffClone, fixture.repo, envs, 'diff');
      await expect(vendorPlugin(fixture.home, mirror, envs.job)).resolves.toContain(
        join(fixture.home, 'plugin'),
      );
    },
  );

  it.runIf(isDarwin)('passes the runner check’s git part', async () => {
    const root = join(fixture.root, 'check');
    const sandbox: Sandbox = {
      jobId: 'check',
      root,
      home: jobHome,
      tmp: join(root, 'tmp'),
      clone: join(root, 'clone'),
      socketDir: join(root, 'sock'),
    };
    await mkdir(root);
    const git = async (args: readonly string[], given: Readonly<Record<string, string>>): Promise<string> =>
      execFileSync('/usr/bin/git', [...args], { env: { ...given, ...env } }).toString();
    await expect(hostGitProblem(sandbox, { PATH: SYSTEM_GIT_PATH }, git)).resolves.toBeNull();
  });
});
