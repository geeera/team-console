import { env } from 'cloudflare:test';
import { createLogger } from '@worker/core';
import { OwnerConnectionsRepo, type OwnerConnectionRow } from '@worker/db';
import { GitHubOAuth } from '@worker/github';
import { OwnerConnection } from '../owner/owner-connection';
import { loadOwnerKeys } from '../owner/owner-keys';
import { FakeGitHubOAuth, type FakeGitHubOAuthOptions, type FakeUser } from '@worker/github/testing';

/** Test-only helpers around the owner connection (#59), on the pool's bindings and the fake GitHub. */

export const OWNER: FakeUser = { login: 'geeera', id: 1001 };
export const ENVIRONMENT = 'local';

export function fakeGitHub(options: Partial<FakeGitHubOAuthOptions> = {}): FakeGitHubOAuth {
  return new FakeGitHubOAuth({
    clientId: env.GITHUB_APP_CLIENT_ID,
    clientSecret: env.GITHUB_APP_CLIENT_SECRET ?? '',
    ...options,
  });
}

export async function resetOwnerConnections(): Promise<void> {
  await env.DB.prepare('DELETE FROM owner_connections').run();
}

export async function storedRow(): Promise<OwnerConnectionRow | null> {
  return new OwnerConnectionsRepo(env.DB).find(ENVIRONMENT);
}

export interface ConnectionOptions {
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly repo?: OwnerConnectionsRepo;
  readonly logs?: string[];
  readonly masterKey?: string;
  /** The row's environment; `local` unless a case runs with deployed bindings (dev, stage). */
  readonly environment?: string;
  /** Replaces the client over the fake, e.g. one from `oauthOver` with a method that throws. */
  readonly oauth?: GitHubOAuth;
}

/** The real OAuth client talking to the fake GitHub. */
export function oauthOver(fake: FakeGitHubOAuth, now: () => number = () => Date.now()): GitHubOAuth {
  return new GitHubOAuth(
    { clientId: env.GITHUB_APP_CLIENT_ID, clientSecret: env.GITHUB_APP_CLIENT_SECRET ?? '' },
    { fetch: fake.fetch, now },
  );
}

export async function ownerConnection(
  fake: FakeGitHubOAuth,
  options: ConnectionOptions = {},
): Promise<OwnerConnection> {
  const now = options.now ?? (() => Date.now());
  const environment = options.environment ?? ENVIRONMENT;
  return new OwnerConnection({
    environment,
    repo: options.repo ?? new OwnerConnectionsRepo(env.DB),
    keys: await loadOwnerKeys(options.masterKey ?? env.TOKEN_ENCRYPTION_KEY, environment),
    oauth: options.oauth ?? oauthOver(fake, now),
    logger: createLogger({ service: 'test' }, (line) => options.logs?.push(line)),
    now,
    ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
  });
}

/** Stores a connection whose access token has `accessSecondsLeft` to live at `nowMs`. */
export async function seedConnection(
  fake: FakeGitHubOAuth,
  options: {
    accessSecondsLeft?: number;
    refreshSecondsLeft?: number;
    nowMs?: number;
    user?: FakeUser;
    environment?: string;
  } = {},
): Promise<{ accessToken: string; refreshToken: string }> {
  const nowMs = options.nowMs ?? Date.now();
  const nowSeconds = Math.floor(nowMs / 1000);
  const user = options.user ?? OWNER;
  const pair = fake.issuePair(user);
  const connection = await ownerConnection(fake, {
    now: () => nowMs,
    ...(options.environment === undefined ? {} : { environment: options.environment }),
  });
  await connection.connect(user, {
    ...pair,
    accessExpiresAt: nowSeconds + (options.accessSecondsLeft ?? 8 * 60 * 60),
    refreshExpiresAt: nowSeconds + (options.refreshSecondsLeft ?? 180 * 24 * 60 * 60),
  });
  return pair;
}

/**
 * SQL for a sealed column that no longer opens: its first hex digit (part of the random IV) always changes.
 * Writing a fixed byte instead is a no-op 1 time in 256, when the IV already starts with it (#959).
 */
export function undecryptableSql(column: 'access_token_enc' | 'refresh_token_enc'): string {
  return `CASE substr(${column}, 1, 1) WHEN 'f' THEN '0' ELSE 'f' END || substr(${column}, 2)`;
}

export function parsedLogs(lines: readonly string[]): Record<string, unknown>[] {
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}
