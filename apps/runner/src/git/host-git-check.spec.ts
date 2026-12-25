import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Sandbox } from '../backends/backend';
import { GitError, type GitRunner } from './git';
import { hostGitProblem, scratchRepositoryOf } from './host-git-check';

/** The git part of the runner check (#1613): the host's git is judged as a job's mirror would be. */

const BARE_LISTING = [
  'local\0file:config\0core.repositoryformatversion\n0\0',
  'local\0file:config\0core.filemode\ntrue\0',
  'local\0file:config\0core.bare\ntrue\0',
].join('');
const SHIPPED_FILE =
  'unknown\0file:/Library/Developer/CommandLineTools/usr/share/git-core/gitconfig\0credential.helper\nosxkeychain\0';

describe('hostGitProblem', () => {
  let dir: string;
  let sandbox: Sandbox;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'tcr-hostgit-'));
    const root = join(dir, 'jobs', 'check');
    sandbox = {
      jobId: 'check',
      root,
      home: join(root, 'home'),
      tmp: join(root, 'tmp'),
      clone: join(root, 'clone'),
      socketDir: join(root, 'sock'),
    };
    await mkdir(sandbox.home, { recursive: true });
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const recording = (
    listing: string,
  ): { git: GitRunner; calls: { args: string[]; env: Record<string, string> }[] } => {
    const calls: { args: string[]; env: Record<string, string> }[] = [];
    return {
      calls,
      git: async (args, env) => {
        calls.push({ args: [...args], env: { ...env } });
        return args.includes('--list') ? listing : '';
      },
    };
  };

  it('makes a bare repository without a template in the sandbox and lists it as a job would, without the host file', async () => {
    const { git, calls } = recording(BARE_LISTING);
    const source = {
      PATH: '/opt/git/bin:/usr/bin',
      HOME: '/Users/runner',
      ANTHROPIC_API_KEY: 'sk-ant-secret',
    };
    await expect(hostGitProblem(sandbox, source, git)).resolves.toBeNull();
    const repository = scratchRepositoryOf(sandbox);
    expect(repository.startsWith(`${sandbox.root}/`)).toBe(true);
    expect(calls).toEqual([
      {
        args: ['init', '--bare', '--quiet', '--template=', '--', repository],
        env: { PATH: '/opt/git/bin:/usr/bin', HOME: '/Users/runner', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      },
      {
        args: ['--git-dir', repository, 'config', '--list', '--show-scope', '--show-origin', '--null'],
        env: {
          PATH: '/opt/git/bin:/usr/bin',
          HOME: sandbox.home,
          GIT_TERMINAL_PROMPT: '0',
          LC_ALL: 'C',
          GIT_CONFIG_NOSYSTEM: '1',
        },
      },
    ]);
  });

  it('names the refused keys and scope, never a value, when the listing holds the shipped file', async () => {
    const { git } = recording(`${SHIPPED_FILE}${BARE_LISTING}`);
    const problem = await hostGitProblem(sandbox, { PATH: '/usr/bin' }, git);
    expect(problem).toContain('credential.helper (foreign credential helper, unknown)');
    expect(problem).not.toContain('osxkeychain');
  });

  it('reports a git that cannot be run', async () => {
    const git: GitRunner = async () => {
      throw new GitError('init', 127);
    };
    await expect(hostGitProblem(sandbox, { PATH: '/usr/bin' }, git)).resolves.toBe(
      "the host's git could not be run: git init failed (exit 127)",
    );
  });

  it('passes with the git on this host’s PATH', async () => {
    await expect(
      hostGitProblem(sandbox, { PATH: process.env['PATH'] ?? '/usr/bin:/bin' }),
    ).resolves.toBeNull();
  });
});
