import { isRepoFullName } from '@shared/contracts';
import { GITHUB_API_ORIGIN } from './github-token-api';
import type { FetchLike } from './runner-client';

const TIMEOUT_MS = 10_000;

/** A public repository as GitHub itself names it now. */
export interface GitHubRepository {
  readonly fullName: string;
  readonly ownerId: number;
}

/**
 * The repository with this id, asked from the runner with no credential, or `null` when GitHub did not answer with it:
 * a private repository, one that is gone, a rate limit or no network all read the same.
 */
export type GitHubRepositoryLookup = (id: number) => Promise<GitHubRepository | null>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function gitHubRepositoryLookup(
  fetchImpl: FetchLike = (url, init) => fetch(url, init),
  origin: string = GITHUB_API_ORIGIN,
): GitHubRepositoryLookup {
  return async (id) => {
    let body: unknown;
    try {
      const response = await fetchImpl(`${origin}/repositories/${String(id)}`, {
        method: 'GET',
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'team-console-runner',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        return null;
      }
      body = await response.json();
    } catch {
      // Unreachable or unreadable is "not confirmed", which the caller already judges.
      return null;
    }
    const owner = isRecord(body) ? body['owner'] : undefined;
    return isRecord(body) &&
      body['id'] === id &&
      isRepoFullName(body['full_name']) &&
      isRecord(owner) &&
      Number.isSafeInteger(owner['id'])
      ? { fullName: body['full_name'], ownerId: owner['id'] as number }
      : null;
  };
}
