import { createHash, randomBytes } from 'node:crypto';
import type { APIRequestContext, BrowserContext } from '@playwright/test';
import { OWNER_ACCOUNT_ID } from '@shared/contracts';
import { apiClient, connectOwner, type Stack } from './stack';
import { localD1 } from './tracker-seed';

/**
 * Owners of the owner account who sign in with the console's own session (#793 slice 6): the local stack's bypass
 * owner has no user row, so it has no inbox, no read state and no devices of its own. No route creates users or
 * sessions yet (T-3), so their rows are written on the fresh database before the api starts; the cookie is then
 * judged by the api exactly as on a deployment, and a request without it is still the bypass owner.
 */
export interface SessionOwner {
  readonly login: string;
  readonly userId: string;
  /** The `__Host-tc_session` value; D1 holds only its SHA-256. */
  readonly session: string;
}

const SESSION_COOKIE = '__Host-tc_session';

/** A ULID-shaped id (26 Crockford base32 characters), as the `users` CHECK wants; `n` keeps them apart. */
function userIdOf(n: number): string {
  return `01E2E${String(n).padStart(21, '0')}`;
}

function quoted(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function ownerRowsOf(owner: SessionOwner, n: number, now: Date, role: 'owner' | 'member' = 'owner'): string {
  // Joined a minute ago: a notice is shown to the owners who had joined when it was written.
  const joined = new Date(now.getTime() - 60_000).toISOString();
  const at = now.toISOString();
  const expires = new Date(now.getTime() + 24 * 3_600_000).toISOString();
  const idHash = createHash('sha256').update(owner.session).digest('hex');
  return [
    `INSERT INTO users (id, provider, provider_user_id, login, created_at, last_seen_at) VALUES (${[
      owner.userId,
      'github',
      String(200_000 + n),
      owner.login,
      at,
      at,
    ]
      .map(quoted)
      .join(', ')});`,
    `INSERT INTO account_members (account_id, user_id, role, joined_at) VALUES (${[
      OWNER_ACCOUNT_ID,
      owner.userId,
      role,
      joined,
    ]
      .map(quoted)
      .join(', ')});`,
    `INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at, expires_at) VALUES (${[
      idHash,
      owner.userId,
      at,
      at,
      expires,
    ]
      .map(quoted)
      .join(', ')});`,
  ].join('\n');
}

/**
 * A fresh database whose owner account has an owner with a live session per login, and the bypass owner's GitHub
 * connection (`seed` without projects), so a spec can add projects and runners as the bypass owner afterwards.
 */
export async function seedSessionOwners(stack: Stack, logins: readonly string[]): Promise<SessionOwner[]> {
  const owners = logins.map((login, n) => ({
    login,
    userId: userIdOf(n + 1),
    session: randomBytes(32).toString('base64url'),
  }));
  const now = new Date();
  await stack.reset({ sql: owners.map((owner, n) => ownerRowsOf(owner, n + 1, now)).join('\n') });
  const api = await apiClient(stack);
  try {
    await connectOwner(api, stack);
  } finally {
    await api.dispose();
  }
  return owners;
}

/** An API client that is `owner` (its session cookie on every request). */
export function ownerApiClient(stack: Stack, owner: SessionOwner): Promise<APIRequestContext> {
  return apiClient(stack, { Cookie: `${SESSION_COOKIE}=${owner.session}` });
}

/**
 * Signs `context` in as `owner`: its requests carry the session cookie, as after a sign-in. A header rather than a
 * stored cookie, since a browser keeps no `__Host-`/`Secure` cookie for the stack's plain-http origin; the
 * `outsideRequests` fixture keeps every request on the app's origin, so the header goes nowhere else.
 */
export async function signIn(context: BrowserContext, owner: SessionOwner): Promise<void> {
  await context.setExtraHTTPHeaders({ Cookie: `${SESSION_COOKIE}=${owner.session}` });
}

/**
 * A member (not an owner) of the owner account with a live session, written into the running stack's D1 (#1106): the
 * account's people read what a member may, and a member's requests are judged by the api as on a deployment.
 */
export async function seedSessionMember(workerIndex: number, login: string): Promise<SessionOwner> {
  if (!/^[a-z0-9-]{1,39}$/.test(login)) {
    throw new Error('login is not a fixed fixture value');
  }
  const member = { login, userId: userIdOf(90), session: randomBytes(32).toString('base64url') };
  await localD1(workerIndex, ownerRowsOf(member, 90, new Date(), 'member'));
  return member;
}
