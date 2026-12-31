import { spawn } from 'node:child_process';
import { access, chmod, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JobPushTokenDto, SettleJobPushTokenInput } from '@shared/contracts';
import type { GitHubTokenApi, TokenRepository } from '../client/github-token-api';
import { RunnerApiError, type PushTokenAnswer } from '../client/runner-client';
import { bundleArgsOf, type BundleSource } from '../git/job-pack';
import { JOB_ID, sentinels } from '../testing/fake-console';
import { basicAuthorizationOf, startGitHttpServer, type GitHttpServer } from '../testing/git-http-server';
import { fixtureGit, makeFixtureRepo } from '../testing/job-fixture';
import { JobPusher, sweepPushLeftovers, type JobPusherDeps } from './job-pusher';

/** Real git on both ends: the clone's bundle, the runner's repository and a push over HTTP to a bare one. */

const TOKEN = sentinels.githubToken;
const BRANCH = `feature/568-job-${JOB_ID.toLowerCase()}`;
const tokenIdOf = (n: number): string => `01JC0000000000000000000${String(n).padStart(3, '0')}`;

describe('the runner pushes a job’s branch (#1371)', { timeout: 60_000 }, () => {
  let template: string;
  let dir: string;
  let clone: string;
  let remote: string;
  let server: GitHttpServer;
  let answers: (() => Promise<PushTokenAnswer>)[];
  let asked: number;
  let settled: { tokenId: string; input: SettleJobPushTokenInput }[];
  let settleFails: number;
  let revoked: string[];
  let repository: TokenRepository | null;
  let errors: unknown[];

  // Made once and copied: the repositories are the slow part of every test.
  beforeAll(async () => {
    template = await mkdtemp(join(tmpdir(), 'push-'));
    const upstream = makeFixtureRepo(join(template, 'upstream'));
    const bare = join(template, 'srv', 'acme', 'product.git');
    fixtureGit(['clone', '-q', '--bare', upstream, bare]);
    fixtureGit(['--git-dir', bare, 'config', 'http.receivepack', 'true']);
    fixtureGit(['clone', '-q', '--mirror', bare, join(template, 'mirror')]);
    fixtureGit(['clone', '-q', bare, join(template, 'clone')]);
    await mkdir(join(template, 'home'), { mode: 0o700 });
  });

  afterAll(async () => {
    await rm(template, { recursive: true, force: true });
  });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'push-'));
    await cp(template, dir, { recursive: true });
    remote = join(dir, 'srv', 'acme', 'product.git');
    clone = join(dir, 'clone');
    server = await startGitHttpServer(join(dir, 'srv'), basicAuthorizationOf(TOKEN));
    answers = [];
    asked = 0;
    settled = [];
    settleFails = 0;
    revoked = [];
    repository = { fullName: 'acme/product', defaultBranch: 'main', ownerId: 70 };
    errors = [];
  });

  afterEach(async () => {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  });

  async function commit(name: string): Promise<string> {
    await writeFile(join(clone, name), `${name}\n`);
    fixtureGit(['add', '.'], clone);
    fixtureGit(['commit', '-q', '-m', name], clone);
    return fixtureGit(['rev-parse', 'HEAD'], clone).trim();
  }

  function bundleOfClone(): Promise<BundleSource> {
    const child = spawn('git', bundleArgsOf(clone), {
      env: { PATH: process.env['PATH'], HOME: '/nonexistent' },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return Promise.resolve({
      stdout: child.stdout,
      exited: new Promise((resolve) => {
        child.once('exit', (exitCode, signal) => resolve({ exitCode, signal }));
      }),
    });
  }

  const grantOf = (overrides: Partial<JobPushTokenDto> = {}): PushTokenAnswer => ({
    kind: 'token',
    grant: {
      tokenId: tokenIdOf(asked),
      token: TOKEN,
      expiresAt: '2026-12-26T13:00:00.000Z',
      repository: { id: 7, fullName: 'acme/product' },
      branch: BRANCH,
      expectedHead: 'absent',
      ...overrides,
    },
  });

  const github: GitHubTokenApi = {
    repository: async () => repository,
    revoke: async (token) => {
      revoked.push(token);
      return true;
    },
  };

  const pusher = (overrides: Partial<JobPusherDeps> = {}): JobPusher =>
    new JobPusher({
      home: join(dir, 'home'),
      job: { id: JOB_ID, kind: 'task', items: [568] },
      isolation: 'user',
      mirror: join(dir, 'mirror'),
      upstreamRepo: 'Acme/Product',
      console: {
        pushToken: async () => {
          asked += 1;
          const answer = answers.shift();
          return answer === undefined ? grantOf() : answer();
        },
        settlePushToken: async (_jobId, tokenId, input) => {
          if (settleFails > 0) {
            settleFails -= 1;
            throw new RunnerApiError(503, null, 'down');
          }
          settled.push({ tokenId, input });
        },
      },
      github,
      bundle: bundleOfClone,
      sourceEnv: { PATH: process.env['PATH'] },
      onError: (error) => errors.push(error),
      gitOrigin: server.origin,
      ...overrides,
    });

  /** A `git` first on the PATH that runs `script` for `push` and the real git for everything else. */
  async function gitWhosePush(script: string): Promise<JobPusherDeps['sourceEnv']> {
    const bin = join(dir, 'bin');
    await mkdir(bin);
    const real = join(fixtureGit(['--exec-path']).trim(), 'git');
    await writeFile(
      join(bin, 'git'),
      `#!/bin/sh\ncase " $* " in *' push '*) ${script.replaceAll('GIT', `'${real}'`)};; esac\nexec '${real}' "$@"\n`,
    );
    await chmod(join(bin, 'git'), 0o755);
    return { PATH: `${bin}:${process.env['PATH'] ?? ''}` };
  }

  const refs = (): string[] =>
    fixtureGit(['--git-dir', remote, 'for-each-ref', '--format=%(refname) %(objectname)']).trim().split('\n');

  it('pushes the checked-out commit to the one branch, revokes the token and reports it', async () => {
    const before = refs();
    const sha = await commit('one.txt');
    fixtureGit(['tag', '-a', 'v1', '-m', 'v1'], clone);

    await expect(pusher().push()).resolves.toEqual({ ok: true, branch: BRANCH, sha });

    expect(refs()).toEqual([`refs/heads/${BRANCH} ${sha}`, ...before].sort());
    expect(revoked).toEqual([TOKEN]);
    expect(settled).toEqual([{ tokenId: tokenIdOf(1), input: { outcome: 'pushed', sha, revoked: true } }]);
    expect(await readdir(join(dir, 'home', 'push'))).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('gives the token to git in no argument and no file', async () => {
    await commit('one.txt');
    const bin = join(dir, 'bin');
    await mkdir(bin);
    const log = join(dir, 'argv.log');
    const real = fixtureGit(['--exec-path']).trim();
    await writeFile(
      join(bin, 'git'),
      `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\ngrep -rl '${TOKEN}' '${join(dir, 'home')}' >> '${log}'\nexec '${real}/git' "$@"\n`,
    );
    await chmod(join(bin, 'git'), 0o755);

    const outcome = await pusher({
      sourceEnv: { PATH: `${bin}:${process.env['PATH'] ?? ''}`, SECRET: 'not for git' },
    }).push();

    expect(outcome.ok).toBe(true);
    const seen = await readFile(log, 'utf8');
    expect(seen).toContain('--force-with-lease=');
    expect(seen).not.toContain(TOKEN);
    expect(seen).not.toContain(Buffer.from(`x-access-token:${TOKEN}`).toString('base64'));
    expect(seen).not.toMatch(/^\/.*home/m);
  });

  it('moves the branch on from the last push', async () => {
    const first = await commit('one.txt');
    const jobPusher = pusher();
    await jobPusher.push();
    const second = await commit('two.txt');
    answers.push(async () => grantOf({ expectedHead: first }));

    await expect(jobPusher.push()).resolves.toMatchObject({ ok: true, sha: second });
    expect(refs()).toContain(`refs/heads/${BRANCH} ${second}`);
  });

  it('has nothing to push when the last push is what is checked out', async () => {
    const sha = await commit('one.txt');
    answers.push(async () => grantOf({ expectedHead: sha }));
    await expect(pusher().push()).resolves.toMatchObject({ ok: true, sha });
    expect(settled[0]?.input).toEqual({ outcome: 'unused', sha: null, revoked: true });
    expect(server.authorizations).toEqual([]);
  });

  it('never rewrites a pushed commit', async () => {
    const first = await commit('one.txt');
    const jobPusher = pusher();
    await jobPusher.push();
    fixtureGit(['commit', '-q', '--amend', '-m', 'rewritten'], clone);
    answers.push(async () => grantOf({ expectedHead: first }));

    await expect(jobPusher.push()).resolves.toMatchObject({ ok: false, reason: 'push-not-fast-forward' });
    expect(refs()).toContain(`refs/heads/${BRANCH} ${first}`);
    expect(settled[1]?.input).toEqual({ outcome: 'unused', sha: null, revoked: true });
  });

  it('does not touch a branch that is there when it should be new', async () => {
    const main = fixtureGit(['--git-dir', remote, 'rev-parse', 'main']).trim();
    fixtureGit(['--git-dir', remote, 'update-ref', `refs/heads/${BRANCH}`, main]);
    await commit('one.txt');

    await expect(pusher().push()).resolves.toMatchObject({ ok: false, status: 409, reason: 'push-refused' });
    expect(refs()).toContain(`refs/heads/${BRANCH} ${main}`);
    expect(revoked).toEqual([TOKEN]);
    expect(settled[0]?.input).toEqual({ outcome: 'refused', sha: null, revoked: true });
  });

  it('finds an earlier push whose report was lost', async () => {
    const sha = await commit('one.txt');
    await pusher().push();
    // The console never heard of it, so it still expects no branch.
    await expect(pusher().push()).resolves.toMatchObject({ ok: true, sha });
    expect(settled[1]?.input).toEqual({ outcome: 'pushed', sha, revoked: true });
  });

  it('counts a push that landed although git failed', async () => {
    const sha = await commit('one.txt');
    const sourceEnv = await gitWhosePush('GIT "$@"; exit 1');
    await expect(pusher({ sourceEnv }).push()).resolves.toEqual({ ok: true, branch: BRANCH, sha });
    expect(settled[0]?.input).toEqual({ outcome: 'pushed', sha, revoked: true });
  });

  it('reports commits the remote takes from nobody with this permission as refused', async () => {
    // GitHub refuses a workflow file to a token without the Workflows permission; the hook stands in for it.
    await writeFile(
      join(remote, 'hooks', 'update'),
      '#!/bin/sh\ngit diff-tree -r --name-only "$3" | grep -q "^.github/workflows/" && exit 1\nexit 0\n',
    );
    await chmod(join(remote, 'hooks', 'update'), 0o755);
    await mkdir(join(clone, '.github', 'workflows'), { recursive: true });
    await commit(join('.github', 'workflows', 'ci.yml'));

    await expect(pusher().push()).resolves.toMatchObject({ ok: false, status: 409, reason: 'push-refused' });
    expect(refs().join('\n')).not.toContain(BRANCH);
    expect(settled[0]?.input).toEqual({ outcome: 'refused', sha: null, revoked: true });
  });

  it('refuses the job’s own branch when it is the repository’s default', async () => {
    await commit('one.txt');
    repository = { fullName: 'acme/product', defaultBranch: BRANCH, ownerId: 70 };
    await expect(pusher().push()).resolves.toMatchObject({ ok: false, reason: 'push-branch' });
    expect(server.authorizations).toEqual([]);
  });

  it.each([
    ['another job kind', { job: { id: JOB_ID, kind: 'review', items: [568] } }, 403, 'push-kind'],
    ['a runner without a separate user', { isolation: 'none' as const }, 403, 'push-isolation'],
    ['a repository that is not on GitHub', { upstreamRepo: null }, 409, 'push-repository'],
  ])('asks for no token for %s', async (_label, overrides, status, reason) => {
    await commit('one.txt');
    await expect(pusher(overrides).push()).resolves.toMatchObject({ ok: false, status, reason });
    expect(asked).toBe(0);
  });

  it('asks for no token when the clone has nothing new', async () => {
    await expect(pusher().push()).resolves.toMatchObject({
      ok: false,
      status: 422,
      reason: 'push-nothing-new',
    });
    expect(asked).toBe(0);
  });

  it.each([
    ['the default branch', { branch: 'main' }, 'push-branch'],
    ['another job’s branch', { branch: 'feature/568-job-01jc00000000000000000000j2' }, 'push-branch'],
    ['another item’s branch', { branch: BRANCH.replace('568', '569') }, 'push-branch'],
  ])('holds the console to the job’s own branch: %s', async (_label, overrides, reason) => {
    await commit('one.txt');
    answers.push(async () => grantOf(overrides));
    await expect(pusher().push()).resolves.toMatchObject({ ok: false, reason });
    expect(server.authorizations).toEqual([]);
    expect(revoked).toEqual([TOKEN]);
    expect(settled[0]?.input).toEqual({ outcome: 'unused', sha: null, revoked: true });
  });

  it.each([
    ['GitHub does not say where it is', null, 502],
    ['it is not the one the runner has', { fullName: 'acme/other', defaultBranch: 'main', ownerId: 70 }, 409],
  ])('sends nothing to a repository when %s', async (_label, found, status) => {
    await commit('one.txt');
    repository = found;
    await expect(pusher().push()).resolves.toMatchObject({ ok: false, status, reason: 'push-repository' });
    expect(server.authorizations).toEqual([]);
    expect(revoked).toEqual([TOKEN]);
  });

  it('passes the console’s own refusal on', async () => {
    await commit('one.txt');
    answers.push(async () => {
      throw new RunnerApiError(503, 'vcs-token-disabled', 'x');
    });
    await expect(pusher().push()).resolves.toMatchObject({
      ok: false,
      status: 503,
      reason: 'vcs-token-disabled',
    });
    answers.push(async () => {
      throw new RunnerApiError(409, 'job-lease-expired', 'x');
    });
    await expect(pusher().push()).resolves.toMatchObject({ ok: false, status: 502, reason: 'push-console' });
  });

  it('settles a token that never reached it, then asks again', async () => {
    const sha = await commit('one.txt');
    answers.push(async () => ({ kind: 'live', tokenId: tokenIdOf(9) }));
    await expect(pusher().push()).resolves.toMatchObject({ ok: true, sha });
    expect(settled.map(({ tokenId, input }) => [tokenId, input.outcome, input.revoked])).toEqual([
      [tokenIdOf(9), 'unknown', false],
      [tokenIdOf(2), 'pushed', true],
    ]);
  });

  it('keeps a report the console did not take, and sends it at the job’s end', async () => {
    const sha = await commit('one.txt');
    settleFails = 2;
    const jobPusher = pusher();
    await expect(jobPusher.push()).resolves.toMatchObject({ ok: true, sha });
    expect(settled).toEqual([]);
    expect(errors).toHaveLength(2);
    await jobPusher.close();
    expect(settled).toEqual([{ tokenId: tokenIdOf(1), input: { outcome: 'pushed', sha, revoked: true } }]);
  });

  it('runs one push at a time', async () => {
    await commit('one.txt');
    const jobPusher = pusher();
    const [first, second] = await Promise.all([jobPusher.push(), jobPusher.push()]);
    expect(first.ok).toBe(true);
    expect(second).toMatchObject({ ok: false, status: 409, reason: 'push-busy' });
    expect(asked).toBe(1);
  });

  describe('the job ends', () => {
    it('before a push: none starts any more', async () => {
      await commit('one.txt');
      const jobPusher = pusher();
      await jobPusher.close();
      await expect(jobPusher.push()).resolves.toMatchObject({ ok: false, reason: 'push-stopped' });
      expect(asked).toBe(0);
    });

    it('while the token is on its way: it is revoked unused', async () => {
      await commit('one.txt');
      const jobPusher = pusher();
      let closing: Promise<void> | null = null;
      answers.push(async () => {
        closing = jobPusher.close();
        return grantOf();
      });
      await expect(jobPusher.push()).resolves.toMatchObject({ ok: false, reason: 'push-stopped' });
      await closing;
      expect(server.authorizations).toEqual([]);
      expect(revoked).toEqual([TOKEN]);
      expect(settled[0]?.input).toEqual({ outcome: 'unused', sha: null, revoked: true });
    });

    it('while the token is in use: it is revoked once, without waiting for the push', async () => {
      await commit('one.txt');
      const order: string[] = [];
      let release = (): void => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let reached = (): void => undefined;
      const inUse = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const jobPusher = pusher({
        github: {
          repository: async () => {
            reached();
            await held;
            order.push('push went on');
            return repository;
          },
          revoke: async (token) => {
            order.push('revoked');
            return github.revoke(token);
          },
        },
      });
      const pushing = jobPusher.push();
      await inUse;
      const closing = jobPusher.close();
      await vi.waitFor(() => expect(order).toEqual(['revoked']));
      release();
      await expect(pushing).resolves.toMatchObject({ ok: false, reason: 'push-stopped' });
      await closing;
      expect(revoked).toEqual([TOKEN]);
      expect(server.authorizations).toEqual([]);
    });
  });

  it('ends git and the token when the job ends during the push itself', async () => {
    await commit('one.txt');
    const started = join(dir, 'started');
    const jobPusher = pusher({ sourceEnv: await gitWhosePush(`: > '${started}'; exec sleep 60`) });
    const pushing = jobPusher.push();
    await vi.waitFor(() => access(started), { timeout: 30_000 });
    await jobPusher.close();
    await expect(pushing).resolves.toMatchObject({ ok: false, reason: 'push-stopped' });
    expect(revoked).toEqual([TOKEN]);
    // Git had the token, so it may have used it.
    expect(settled).toEqual([
      { tokenId: tokenIdOf(1), input: { outcome: 'refused', sha: null, revoked: true } },
    ]);
  });

  it('closes once, however often it is asked', async () => {
    await commit('one.txt');
    settleFails = 2;
    const jobPusher = pusher();
    await jobPusher.push();
    await Promise.all([jobPusher.close(), jobPusher.close()]);
    expect(settled).toHaveLength(1);
  });

  it('removes what a killed runner left of a push', async () => {
    await mkdir(join(dir, 'home', 'push', 'left', 'repo'), { recursive: true });
    await sweepPushLeftovers(join(dir, 'home'));
    expect(await readdir(join(dir, 'home'))).toEqual([]);
    await expect(sweepPushLeftovers(join(dir, 'home'))).resolves.toBeUndefined();
  });

  it('says when GitHub did not take the revoke', async () => {
    const sha = await commit('one.txt');
    await pusher({ github: { ...github, revoke: async () => false } }).push();
    expect(settled[0]?.input).toEqual({ outcome: 'pushed', sha, revoked: false });
    expect(String(errors[0])).toContain('was not revoked');
    expect(String(errors[0])).not.toContain(TOKEN);
  });
});
