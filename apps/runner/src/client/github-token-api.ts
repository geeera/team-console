import { isRepoFullName } from '@shared/contracts';
import type { FetchLike } from './runner-client';

/**
 * The two GitHub calls the runner makes with a one-repository token besides git's own (#1371): where that repository
 * is now, and the token's revoke. Both carry the token, so neither follows a redirect and no error repeats anything of
 * a request or answer.
 */

export const GITHUB_API_ORIGIN = 'https://api.github.com';
const TIMEOUT_MS = 10_000;
const REVOKE_ATTEMPTS = 3;

export interface TokenRepository {
  readonly fullName: string;
  readonly defaultBranch: string;
  readonly ownerId: number;
}

export interface GitHubTokenApi {
  /** The repository with this id, or `null` when GitHub did not answer with it. */
  repository(id: number, token: string): Promise<TokenRepository | null>;
  /** Whether the token is dead: GitHub took the revoke, or no longer knows the token. */
  revoke(token: string): Promise<boolean>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function gitHubTokenApi(
  fetchImpl: FetchLike = (url, init) => fetch(url, init),
  origin: string = GITHUB_API_ORIGIN,
  retryDelayMs = 500,
): GitHubTokenApi {
  const call = (method: 'GET' | 'DELETE', path: string, token: string): Promise<Response> =>
    fetchImpl(`${origin}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'team-console-runner',
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  return {
    async repository(id, token) {
      let body: unknown;
      try {
        const response = await call('GET', `/repositories/${String(id)}`, token);
        if (response.status !== 200) {
          await response.body?.cancel();
          return null;
        }
        body = await response.json();
      } catch {
        // GitHub unreachable or its answer unreadable: the caller refuses to use the token, and the reason holds
        // nothing more.
        return null;
      }
      const owner = isRecord(body) ? body['owner'] : undefined;
      return isRecord(body) &&
        body['id'] === id &&
        isRepoFullName(body['full_name']) &&
        typeof body['default_branch'] === 'string' &&
        isRecord(owner) &&
        typeof owner['id'] === 'number' &&
        Number.isSafeInteger(owner['id'])
        ? { fullName: body['full_name'], defaultBranch: body['default_branch'], ownerId: owner['id'] }
        : null;
    },
    async revoke(token) {
      for (let attempt = 1; attempt <= REVOKE_ATTEMPTS; attempt += 1) {
        try {
          const response = await call('DELETE', '/installation/token', token);
          await response.body?.cancel();
          if (response.status === 204 || response.status === 401) {
            return true;
          }
        } catch {
          // Tried again below; what is left after the last attempt is the caller's to report.
        }
        if (attempt < REVOKE_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
        }
      }
      return false;
    },
  };
}
