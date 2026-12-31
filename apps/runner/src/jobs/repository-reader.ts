import type { ClaimRepositoryDto, JobReadTokenDto, SettleJobReadTokenInput } from '@shared/contracts';
import type { IsolationBackend } from '../backends/backend';
import type { GitHubRepositoryLookup } from '../client/github-repository';
import type { GitHubTokenApi, TokenRepository } from '../client/github-token-api';
import { RunnerApiError, type RunnerClient } from '../client/runner-client';
import { scratchGitEnv, tokenFetchEnv } from '../git/token-git-env';
import type { UpstreamAccess } from '../git/workspace';
import { OneUseToken } from './one-use-token';
import { LaunchRefusal } from './refusal';

/**
 * The runner reads a project's repository with a token of the console's (#1695; ADR 0008 "Amendment (#1695)"): one per
 * attempt of a job, for GitHub's word on the repository and for the fetch of the mirror, revoked before anything is
 * copied for the job. The job never gets it. Where the console gives none, the computer's own access is used as before;
 * once it gave one, that is the only way, and what it cannot read ends the job.
 */

export interface ReadingDeps {
  readonly console: Pick<RunnerClient, 'readToken' | 'settleReadToken'>;
  readonly github: GitHubTokenApi;
  /** Where git finds GitHub's repositories; another only in specs. */
  readonly gitOrigin?: string;
}

export interface RepositoryReaderDeps extends ReadingDeps {
  readonly jobId: string;
  /** Aborted when the job is stopped: git ends, and no token is asked for or used any more. */
  readonly stopped: AbortSignal;
  readonly sourceEnv: Readonly<Record<string, string | undefined>>;
  /** What the job's events say about the access that was used. */
  readonly notice: (payload: Record<string, unknown>) => void;
  /** A failure that changes nothing for the job: a revoke GitHub did not take, a report the console did not. */
  readonly onError: (error: unknown) => void;
}

interface Held {
  readonly grant: JobReadTokenDto;
  readonly repository: TokenRepository;
}

type ReadUse = Omit<SettleJobReadTokenInput, 'revoked'>;

const GITHUB_GIT_ORIGIN = 'https://github.com';

/** Only a job user that cannot see the runner's processes, and that no other slot shares, keeps the token out of reach. */
export const mayHoldReadToken = (backend: Pick<IsolationBackend, 'kind' | 'hasOwnJobUser'>): boolean =>
  backend.kind === 'user' && backend.hasOwnJobUser === true;

/** The console gives no read tokens at all: switched off, or older than them. Nothing to say in a job's events. */
const givesNone = (error: unknown): boolean =>
  error instanceof RunnerApiError && (error.problem === 'read-token-disabled' || error.status === 404);

export class RepositoryReader {
  private readonly token: OneUseToken<JobReadTokenDto, ReadUse>;
  private held: Promise<Held | null> | null = null;
  private wasGivenToGit = false;
  /** Why the console gave no token. */
  private withheld: string | null = null;

  constructor(private readonly deps: RepositoryReaderDeps) {
    const { console: api, github, jobId, stopped, onError } = deps;
    this.token = new OneUseToken<JobReadTokenDto, ReadUse>({
      name: 'read token',
      ask: () => api.readToken(jobId),
      settle: async (tokenId, input) => {
        await api.settleReadToken(jobId, tokenId, input);
      },
      revoke: (token) => github.revoke(token),
      lost: { outcome: 'unknown' },
      assertRunning: () => stopped.throwIfAborted(),
      onError,
    });
  }

  /** GitHub's word on a repository id: the token's own answer when there is one, else `fallback`'s. */
  lookupOr(fallback: GitHubRepositoryLookup): GitHubRepositoryLookup {
    return async (id) => (await this.holdFor(id))?.repository ?? (await fallback(id));
  }

  /**
   * How the mirror of a repository this computer accepted is fetched; `null` when the console gave no token.
   * `emptyHome` is the HOME of a git that carries it.
   */
  async accessTo(accepted: ClaimRepositoryDto, emptyHome: string): Promise<UpstreamAccess | null> {
    const held = await this.holdFor(accepted.id);
    if (held === null) {
      return null;
    }
    const { grant, repository } = held;
    if (repository.fullName.toLowerCase() !== accepted.fullName.toLowerCase()) {
      // With a token git follows no redirect, so the old address would only fail.
      throw new LaunchRefusal(
        'repository-changed',
        "GitHub knows the project's repository by another name than the console does, so it was renamed; jobs start again once the console has the new name",
      );
    }
    const { sourceEnv, stopped, gitOrigin = GITHUB_GIT_ORIGIN } = this.deps;
    // From here git may have used the token.
    this.wasGivenToGit = true;
    this.token.note({ outcome: 'failed' });
    return {
      env: tokenFetchEnv(
        scratchGitEnv(sourceEnv, emptyHome),
        { url: gitOrigin, token: grant.token },
        gitOrigin === GITHUB_GIT_ORIGIN ? [] : [[`url.${gitOrigin}/.insteadOf`, `${GITHUB_GIT_ORIGIN}/`]],
      ),
      signal: stopped,
      noAccess:
        "GitHub refused the project's repository to the console's read token; try the job again later",
    };
  }

  /** What `repository-no-access` says when the computer's own access was used and did not do. */
  get noAccess(): string | undefined {
    return this.withheld === 'read-token-installation-missing' ||
      this.withheld === 'read-token-permission-missing'
      ? "this computer may not read the project's repository, and the console's GitHub app has no access to it either: give the app access to the repository on GitHub"
      : undefined;
  }

  /** The mirror is up to date: the token is revoked and reported. A job stopped meanwhile gets nothing copied. */
  async fetched(): Promise<void> {
    if (this.wasGivenToGit) {
      this.token.note({ outcome: 'fetched' });
    }
    await this.token.release();
    this.deps.stopped.throwIfAborted();
  }

  /** A stop revokes at once, without waiting for git to end. */
  async revoke(): Promise<void> {
    await this.token.revokeLive();
  }

  /** The job's end, however it came. */
  async close(): Promise<void> {
    await this.token.release();
    await this.token.reportAgain();
  }

  /** One token per job: asked for at the first need, `null` when the console gave none. */
  private holdFor(id: number): Promise<Held | null> {
    this.held ??= this.hold(id);
    return this.held;
  }

  private async hold(id: number): Promise<Held | null> {
    const { github, stopped } = this.deps;
    const grant = await this.ask();
    if (grant === null) {
      return null;
    }
    await this.token.hold(grant, { outcome: 'unused' });
    if (grant.repository.id !== id) {
      throw new LaunchRefusal(
        'repository-changed',
        "the console's read token is for another repository than the job names; the project was linked to another one meanwhile",
      );
    }
    const repository = await github.repository(id, grant.token);
    stopped.throwIfAborted();
    if (repository === null) {
      throw new LaunchRefusal(
        'repository-no-access',
        "GitHub did not answer with the project's repository for the console's read token; try the job again later",
      );
    }
    this.deps.notice({ repositoryAccess: 'console' });
    return { grant, repository };
  }

  /** `null`, with the reason kept, when the console gave no token. */
  private async ask(): Promise<JobReadTokenDto | null> {
    const { stopped, notice, onError } = this.deps;
    try {
      const grant = await this.token.ask();
      if (grant !== null) {
        return grant;
      }
      this.withheld = 'read-token-live';
    } catch (error: unknown) {
      stopped.throwIfAborted();
      if (givesNone(error)) {
        return null;
      }
      onError(error);
      this.withheld = (error instanceof RunnerApiError ? error.problem : null) ?? 'console-unreachable';
    }
    notice({ repositoryAccess: 'computer', reason: this.withheld });
    return null;
  }
}
