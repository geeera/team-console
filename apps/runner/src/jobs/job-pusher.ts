import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  JOB_PUSH_BRANCH_PREFIXES,
  JOB_PUSH_TOKEN_PROBLEM_TYPES,
  jobPushBranchOf,
  pushBranchRefusalOf,
  type JobPushTokenDto,
  type JobPushTokenProblemType,
  type RunnerIsolation,
  type SettleJobPushTokenInput,
} from '@shared/contracts';
import type { GitHubPushApi } from '../client/github-push-api';
import { RunnerApiError, type RunnerClient } from '../client/runner-client';
import { ensurePrivateDir } from '../config/private-files';
import { GitError, runGit } from '../git/git';
import {
  HAND_OVER_LIMITS,
  HAND_OVER_REFUSALS,
  HandOverError,
  receiveBundle,
  repositoryOfPack,
  type BundleSource,
  type HandOverLimits,
} from '../git/job-pack';
import { isAncestor, pushArgsOf, pushGitEnv, remoteHeadOf, scratchGitEnv } from '../git/push-remote';

/**
 * The runner pushes a `task` job's branch for it (#1371; ADR 0008 "Amendment (#1371)"). The job asks and says nothing
 * else: the commit is what its clone has checked out, and the console decides repository, branch and expected head.
 * The commits are taken in and checked before a token exists; the token then lives in this process for one push and is
 * revoked whatever came of it.
 */

export const PUSH_REFUSALS = [
  'push-invalid',
  'push-kind',
  'push-isolation',
  'push-repository',
  'push-busy',
  'push-stopped',
  'push-branch',
  'push-not-fast-forward',
  'push-refused',
  'push-console',
  ...HAND_OVER_REFUSALS,
  ...JOB_PUSH_TOKEN_PROBLEM_TYPES,
] as const;
export type PushRefusal = (typeof PUSH_REFUSALS)[number];
export const isPushRefusal = (reason: string): reason is PushRefusal =>
  (PUSH_REFUSALS as readonly string[]).includes(reason);

export type PushOutcome =
  | { readonly ok: true; readonly branch: string; readonly sha: string }
  | {
      readonly ok: false;
      readonly status: 403 | 409 | 422 | 429 | 502 | 503;
      readonly reason: PushRefusal;
      readonly detail: string;
    };

class PushError extends Error {
  constructor(
    readonly status: 403 | 409 | 422 | 429 | 502 | 503,
    readonly reason: PushRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'PushError';
  }
}

export interface JobPusherDeps {
  readonly home: string;
  readonly job: { readonly id: string; readonly kind: string; readonly items: readonly number[] };
  readonly isolation: RunnerIsolation;
  /** The project's mirror: the object store of everything the job did not write. */
  readonly mirror: string;
  /** `owner/name` of the repository the mirror is of; `null` when it is not on GitHub. */
  readonly upstreamRepo: string | null;
  readonly console: Pick<RunnerClient, 'pushToken' | 'settlePushToken'>;
  readonly github: GitHubPushApi;
  /** Starts `git` with `bundleArgsOf` as the job's user. */
  readonly bundle: () => Promise<BundleSource>;
  readonly sourceEnv: Readonly<Record<string, string | undefined>>;
  /** A failure that changes nothing for the job: a revoke GitHub did not take, a report the console did not. */
  readonly onError: (error: unknown) => void;
  readonly limits?: HandOverLimits;
  /** GitHub's git origin; another only in specs. */
  readonly gitOrigin?: string;
}

/** One directory per push, removed when it ends: git objects only, never a token. */
const pushRootOf = (home: string): string => join(home, 'push');

/** What a runner that was killed in the middle of a push left behind; called before the first claim. */
export async function sweepPushLeftovers(home: string): Promise<void> {
  await rm(pushRootOf(home), { recursive: true, force: true });
}

const GITHUB_GIT_ORIGIN = 'https://github.com';
const PUSH_TIMEOUT_MS = 5 * 60_000;
const REMOTE_READ_TIMEOUT_MS = 30_000;
const REMOTE_READ_ATTEMPTS = 3;
const SETTLE_ATTEMPTS = 2;

interface LiveToken {
  readonly grant: JobPushTokenDto;
  revoked: Promise<boolean> | null;
}

interface Report {
  readonly tokenId: string;
  readonly input: SettleJobPushTokenInput;
}

const isTokenProblem = (slug: string | null): slug is JobPushTokenProblemType =>
  (JOB_PUSH_TOKEN_PROBLEM_TYPES as readonly (string | null)[]).includes(slug);

function pushErrorOf(error: unknown): PushError | null {
  if (error instanceof PushError) {
    return error;
  }
  if (error instanceof HandOverError) {
    return new PushError(422, error.reason, error.message);
  }
  if (error instanceof RunnerApiError) {
    const { status, problem } = error;
    if (!isTokenProblem(problem)) {
      return new PushError(502, 'push-console', 'the console gave no push token');
    }
    return new PushError(
      status === 403 || status === 409 || status === 422 || status === 429 || status === 503 ? status : 502,
      problem,
      'the console gives this job no push token',
    );
  }
  return null;
}

export class JobPusher {
  private readonly ended = new AbortController();
  private current: Promise<PushOutcome> | null = null;
  private live: LiveToken | null = null;
  private unreported: Report | null = null;
  private closing: Promise<void> | null = null;

  constructor(private readonly deps: JobPusherDeps) {}

  /** Pushes the commit the job's clone has checked out. One push at a time; never throws for a refusal. */
  async push(): Promise<PushOutcome> {
    if (this.current !== null) {
      return {
        ok: false,
        status: 409,
        reason: 'push-busy',
        detail: 'another push of this job is still running',
      };
    }
    this.current = this.run();
    try {
      return await this.current;
    } finally {
      this.current = null;
    }
  }

  /**
   * The job's end, however it came: no push starts any more, the running one is cut off, and its token is revoked
   * without waiting for git. Resolves once the token is dead, or GitHub refused the revoke, and the push has cleaned up.
   * Asked twice (at the stop and again at the end), it is the same close.
   */
  close(): Promise<void> {
    this.closing ??= this.end();
    return this.closing;
  }

  private async end(): Promise<void> {
    this.ended.abort();
    await this.revokeLive();
    try {
      await this.current;
    } catch (error: unknown) {
      // Its own caller has the error; here it must not keep the job from ending.
      this.deps.onError(error);
    }
    await this.reportAgain();
  }

  private async run(): Promise<PushOutcome> {
    const { home, job } = this.deps;
    let dir: string | null = null;
    try {
      this.assertAllowed();
      const root = pushRootOf(home);
      await ensurePrivateDir(root);
      dir = await mkdtemp(join(root, `${job.id}-`));
      const emptyHome = join(dir, 'home');
      await mkdir(emptyHome, { mode: 0o700 });
      const env = scratchGitEnv(this.deps.sourceEnv, emptyHome);
      const repository = join(dir, 'repo');
      const tip = await this.takeIn(dir, repository, env);
      const grant = await this.askForToken();
      await this.pushOnce(grant, repository, tip, env);
      return { ok: true, branch: grant.branch, sha: tip };
    } catch (error: unknown) {
      const refusal = pushErrorOf(error);
      if (refusal === null) {
        throw error;
      }
      return { ok: false, status: refusal.status, reason: refusal.reason, detail: refusal.message };
    } finally {
      if (dir !== null) {
        await rm(dir, { recursive: true, force: true }).catch(this.deps.onError);
      }
    }
  }

  private assertAllowed(): void {
    const { job, isolation, upstreamRepo } = this.deps;
    this.assertRunning();
    if (job.kind !== 'task') {
      throw new PushError(403, 'push-kind', 'only a task job has a branch to push');
    }
    if (isolation !== 'user') {
      throw new PushError(403, 'push-isolation', 'this runner does not run jobs as a separate system user');
    }
    if (upstreamRepo === null) {
      throw new PushError(409, 'push-repository', 'the project’s repository on this runner is not on GitHub');
    }
  }

  private assertRunning(): void {
    if (this.ended.signal.aborted) {
      throw new PushError(409, 'push-stopped', 'the job has ended or is being stopped');
    }
  }

  private async takeIn(
    dir: string,
    repository: string,
    env: Readonly<Record<string, string>>,
  ): Promise<string> {
    const { bundle, mirror, limits = HAND_OVER_LIMITS } = this.deps;
    const { signal } = this.ended;
    const packPath = join(dir, 'new.pack');
    try {
      const tip = await receiveBundle(await bundle(), packPath, limits, signal);
      await repositoryOfPack({ repository, packPath, mirror, tip }, env, limits, signal);
      return tip;
    } catch (error: unknown) {
      this.assertRunning();
      throw error;
    }
  }

  /** A token given to this runner that it does not hold was lost on the way: settled `unknown`, then asked for once more. */
  private async askForToken(): Promise<JobPushTokenDto> {
    const { console: api, job } = this.deps;
    await this.reportAgain();
    this.assertRunning();
    const first = await api.pushToken(job.id);
    if (first.kind === 'token') {
      return first.grant;
    }
    await this.report({ tokenId: first.tokenId, input: { outcome: 'unknown', sha: null, revoked: false } });
    this.assertRunning();
    const second = await api.pushToken(job.id);
    if (second.kind === 'token') {
      return second.grant;
    }
    throw new PushError(409, 'vcs-token-live', 'an earlier push token of this job is still live');
  }

  /** Everything the token is for. Whatever happens, it is revoked and its use reported before this returns. */
  private async pushOnce(
    grant: JobPushTokenDto,
    repository: string,
    tip: string,
    env: Readonly<Record<string, string>>,
  ): Promise<void> {
    this.live = { grant, revoked: null };
    let input: Pick<SettleJobPushTokenInput, 'outcome' | 'sha'> = { outcome: 'unused', sha: null };
    try {
      this.assertRunning();
      const url = await this.urlOf(grant);
      const pushEnv = pushGitEnv(env, { url, token: grant.token });
      if (grant.expectedHead !== 'absent') {
        if (grant.expectedHead === tip) {
          return;
        }
        if (!(await isAncestor(repository, grant.expectedHead, tip, env))) {
          throw new PushError(
            409,
            'push-not-fast-forward',
            'the checked-out commit does not contain the job’s last push; pushed commits are never rewritten',
          );
        }
      }
      this.assertRunning();
      // From here the token may have been used, so an error below is a refused push, not an unused token.
      input = { outcome: 'refused', sha: null };
      await this.send(repository, url, grant, tip, pushEnv);
      input = { outcome: 'pushed', sha: tip };
    } finally {
      const revoked = await this.revokeLive();
      this.live = null;
      await this.report({ tokenId: grant.tokenId, input: { ...input, revoked } });
    }
  }

  /** The repository is the token's own, by id; its name now must be the one the mirror is of. */
  private async urlOf(grant: JobPushTokenDto): Promise<string> {
    const { github, upstreamRepo, job, gitOrigin = GITHUB_GIT_ORIGIN } = this.deps;
    const repository = await github.repository(grant.repository.id, grant.token);
    if (repository === null) {
      throw new PushError(
        502,
        'push-repository',
        'GitHub did not answer with the repository of the push token',
      );
    }
    if (repository.fullName.toLowerCase() !== upstreamRepo?.toLowerCase()) {
      throw new PushError(
        409,
        'push-repository',
        'the console’s repository is not the one this runner has configured for the project',
      );
    }
    // The console decides the branch; the runner holds it to the same rules, and to this job's own name.
    const own = JOB_PUSH_BRANCH_PREFIXES.some((prefix) =>
      job.items.some((item) => jobPushBranchOf(prefix, item, job.id) === grant.branch),
    );
    if (!own || pushBranchRefusalOf(grant.branch, { defaultBranch: repository.defaultBranch }) !== null) {
      throw new PushError(409, 'push-branch', 'the console named a branch this job may not push');
    }
    return `${gitOrigin}/${repository.fullName}.git`;
  }

  private async send(
    repository: string,
    url: string,
    { branch, expectedHead }: JobPushTokenDto,
    tip: string,
    env: Readonly<Record<string, string>>,
  ): Promise<void> {
    const { signal } = this.ended;
    let accepted = true;
    try {
      await runGit(pushArgsOf(repository, url, { branch, tip, expected: expectedHead }), env, {
        signal,
        timeoutMs: PUSH_TIMEOUT_MS,
      });
    } catch (error: unknown) {
      if (!(error instanceof GitError)) {
        throw error;
      }
      accepted = false;
    }
    // The remote decides, not git's exit: a push can land and lose its answer, or be one this job already made.
    const head = await this.remoteHead(repository, url, branch, env);
    if (head === tip || (head === undefined && accepted)) {
      return;
    }
    this.assertRunning();
    throw new PushError(
      409,
      'push-refused',
      accepted
        ? 'the branch moved on right after the push'
        : 'GitHub refused the push: the branch is not where the console expects it, or a rule or a missing permission stops these commits',
    );
  }

  /** `undefined` when the remote could not be read. */
  private async remoteHead(
    repository: string,
    url: string,
    branch: string,
    env: Readonly<Record<string, string>>,
  ): Promise<string | null | undefined> {
    const { signal } = this.ended;
    for (let attempt = 1; attempt <= REMOTE_READ_ATTEMPTS; attempt += 1) {
      try {
        return await remoteHeadOf(repository, url, branch, env, {
          signal,
          timeoutMs: REMOTE_READ_TIMEOUT_MS,
        });
      } catch (error: unknown) {
        if (!(error instanceof GitError)) {
          throw error;
        }
      }
    }
    return undefined;
  }

  /** Once per token, however many ask: the job's end and the push's own end can meet here. */
  private async revokeLive(): Promise<boolean> {
    const { live } = this;
    if (live === null) {
      return false;
    }
    live.revoked ??= this.deps.github.revoke(live.grant.token).then((revoked) => {
      if (!revoked) {
        this.deps.onError(
          new Error(`push token ${live.grant.tokenId} was not revoked; it ends at its expiry`),
        );
      }
      return revoked;
    });
    return live.revoked;
  }

  /** A report the console did not take is kept and sent again before the next token, and at the job's end. */
  private async report(report: Report): Promise<void> {
    const { console: api, job, onError } = this.deps;
    this.unreported = report;
    for (let attempt = 1; attempt <= SETTLE_ATTEMPTS; attempt += 1) {
      try {
        await api.settlePushToken(job.id, report.tokenId, report.input);
        this.unreported = null;
        return;
      } catch (error: unknown) {
        onError(error);
        if (error instanceof RunnerApiError && error.status < 500 && error.status !== 429) {
          // Refused for good: another report stands, or its time is over.
          this.unreported = null;
          return;
        }
      }
    }
  }

  private async reportAgain(): Promise<void> {
    if (this.unreported !== null) {
      await this.report(this.unreported);
    }
  }
}
