import { Hono } from 'hono';
import {
  checkRegisterRoleKeyInput,
  ed25519JwkThumbprintOf,
  isRoleKeyId,
  isRunnerId,
  type Ed25519PublicJwk,
  type RoleKeyDto,
} from '@shared/contracts';
import { problem, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import { RoleKeysRepo, RunnersRepo, type NewAuditEvent, type RoleKeyRecord } from '@worker/db';
import type { ApiEnv } from '../env';
import { jsonBody } from '../json-body';
import { SMALL_WRITE_MAX_BYTES, writeLimit } from '../tracker/http';
import { auditOf } from './account-runners';
import { ownedAccountOf } from './accounts';
import { runnerOf } from './runner-jobs';

type Context = WorkerContext<ApiEnv>;

/** A role key as the runner reads it: never key material, only what names the key. */
export function roleKeyDtoOf(key: RoleKeyRecord): RoleKeyDto | null {
  if (key.thumbprint === null || (key.role !== 'qa' && key.role !== 'reviewer' && key.role !== 'security')) {
    return null;
  }
  return { id: key.id, role: key.role, thumbprint: key.thumbprint };
}

function invalidKey(c: Context, field: string, detail: string): Response {
  c.get('logger').warn('role key refused', { type: 'role-key-invalid', field });
  return problem(c, {
    type: 'role-key-invalid',
    title: 'Invalid request',
    status: 422,
    detail,
    extensions: { field },
  });
}

function base64urlBytes(text: string): Uint8Array | null {
  try {
    const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch (error: unknown) {
    if (error instanceof DOMException) {
      return null;
    }
    throw error;
  }
}

function base64urlOf(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Whether `x` is the one encoding of a 32-byte Ed25519 point that the platform accepts as a verifying key. The 43rd
 * base64url character carries two spare bits; a key sent with them set would decode to the same point under a second
 * thumbprint, so only the encoding that re-encodes to itself is taken.
 */
async function isUsableEd25519Key(key: Ed25519PublicJwk): Promise<boolean> {
  const bytes = base64urlBytes(key.x);
  if (bytes === null || bytes.byteLength !== 32 || base64urlOf(bytes) !== key.x) {
    return false;
  }
  try {
    await crypto.subtle.importKey(
      'jwk',
      { kty: key.kty, crv: key.crv, x: key.x },
      { name: 'Ed25519' },
      false,
      ['verify'],
    );
    return true;
  } catch (error: unknown) {
    if (error instanceof Error) {
      return false;
    }
    throw error;
  }
}

/** The runner's own audit row: actor and target the runner, details ids and enums only. */
function runnerAuditOf(
  c: Context,
  accountId: string,
  runnerId: string,
  at: string,
  kind: NewAuditEvent['kind'],
  details: Readonly<Record<string, unknown>>,
): NewAuditEvent {
  return {
    accountId,
    at,
    actorKind: 'runner',
    actor: runnerId,
    kind,
    target: runnerId,
    details,
    ipCountry: c.req.header('CF-IPCountry') ?? null,
  };
}

/**
 * `POST /api/v1/runner/keys` (#1102, Phase 2-C S1; ADR 0006 "Role keys and the gate"): a runner registers the public
 * half of a role key, lazily at the first `review` job of that role it claims (owner decision D2). The runner JWT is
 * the only credential; runner and account come from it, never from the body. Idempotent on the key's RFC 7638
 * thumbprint: the same live key again is 200 with its id. Another live key of the role is 409 `role-key-exists`
 * unless `rotate: true`, which revokes it and inserts the new one in one batch. A key that was revoked, or that is
 * another runner's or role's, is never taken again.
 */
export function createRunnerKeyRoutes(): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>().post('/keys', writeLimit(SMALL_WRITE_MAX_BYTES), async (c) => {
    const identity = runnerOf(c);
    const input = checkRegisterRoleKeyInput(await jsonBody(c));
    if (!input.ok) {
      return invalidKey(c, input.field, input.detail);
    }
    const { role, publicKeyJwk, rotate } = input.value;
    if (!(await isUsableEd25519Key(publicKeyJwk))) {
      return invalidKey(c, 'publicKeyJwk', 'publicKeyJwk must hold a canonical 32-byte Ed25519 public key');
    }
    const runners = new RunnersRepo(c.env.DB);
    const runner = await runners.findInAccount(identity.accountId, identity.runnerId);
    if (runner === null || runner.revokedAt !== null) {
      c.get('logger').warn('runner rejected', { reason: 'runner-revoked' });
      return problem(c, { type: 'runner-revoked', title: 'Unauthorized', status: 401 });
    }
    // A role key is a key of its own: the runner's enrolment key signs the runner's calls, never a verdict.
    if (runner.publicKeyJwk.x === publicKeyJwk.x) {
      return invalidKey(c, 'publicKeyJwk', 'A role key must differ from the runner’s own key');
    }
    const thumbprint = await ed25519JwkThumbprintOf(publicKeyJwk);
    const keys = new RoleKeysRepo(c.env.DB);
    const known = await keys.findByThumbprint(thumbprint);
    if (known !== null) {
      if (known.runnerId === runner.id && known.role === role && known.revokedAt === null) {
        return c.json(roleKeyDtoOf(known), 200);
      }
      return problem(c, {
        type: 'role-key-revoked',
        title: 'Conflict',
        status: 409,
        detail: 'This key was registered before and is not this role’s live key; generate a new one',
      });
    }
    const live = (await keys.liveOf(runner.id)).find((key) => key.role === role) ?? null;
    if (live !== null && !rotate) {
      return problem(c, {
        type: 'role-key-exists',
        title: 'Conflict',
        status: 409,
        detail: 'The runner has a live key for this role; send rotate: true to replace it',
        extensions: { roleKeyId: live.id },
      });
    }
    const at = new Date().toISOString();
    const outcome = await keys.register(
      { runnerId: runner.id, role, publicKeyJwk, thumbprint, at },
      runnerAuditOf(
        c,
        runner.accountId,
        runner.id,
        at,
        live === null ? 'runner.role-key-registered' : 'runner.role-key-rotated',
        live === null ? { role } : { role, replaced: live.id },
      ),
      live?.id ?? null,
    );
    switch (outcome.kind) {
      case 'created': {
        c.get('logger').info('role key registered', { role, rotated: live !== null });
        const body: RoleKeyDto = { id: outcome.id, role, thumbprint };
        return c.json(body, 201);
      }
      case 'runner-revoked':
        c.get('logger').warn('runner rejected', { reason: 'runner-revoked' });
        return problem(c, { type: 'runner-revoked', title: 'Unauthorized', status: 401 });
      case 'live-key':
      case 'thumbprint-taken':
        // A concurrent registration or rotation won between the reads and the batch; nothing was written.
        return problem(c, {
          type: 'role-key-exists',
          title: 'Conflict',
          status: 409,
          detail: 'Another key of this role was registered at the same time; read GET /runner/self and retry',
        });
    }
  });
}

/**
 * `POST /api/v1/accounts/:id/runners/:runner/keys/:key/revoke` (#1102): an owner of the account revokes one role key
 * of one of its runners — a verdict signed with it is refused from then on (403 `verdict-key`). A member is 403
 * `account-owner-only`; another account's runner or key, or none, is 404 `role-key-not-found`; a revoked key 409.
 */
export function createAccountRoleKeyRoutes(): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>().post('/:id/runners/:runner/keys/:key/revoke', async (c) => {
    const account = await ownedAccountOf(c);
    if (account instanceof Response) {
      return account;
    }
    const runnerId = c.req.param('runner');
    const raw = c.req.param('key');
    const id = /^[1-9][0-9]{0,15}$/.test(raw) ? Number(raw) : null;
    const keys = new RoleKeysRepo(c.env.DB);
    const key =
      isRunnerId(runnerId) && isRoleKeyId(id) ? await keys.findInAccount(account.id, runnerId, id) : null;
    if (key === null) {
      return problem(c, { type: 'role-key-not-found', title: 'Not found', status: 404 });
    }
    const revokedConflict = (): Response =>
      problem(c, {
        type: 'role-key-revoked',
        title: 'Conflict',
        status: 409,
        detail: 'The key is already revoked',
      });
    if (key.revokedAt !== null) {
      return revokedConflict();
    }
    const at = new Date().toISOString();
    const revoked = await keys.revokeInAccount(
      account.id,
      key.runnerId,
      key.id,
      at,
      auditOf(c, account, at, 'runner.role-key-revoked', key.runnerId, { role: key.role, roleKeyId: key.id }),
    );
    if (!revoked) {
      return revokedConflict();
    }
    c.get('logger').info('role key revoked', { roleKeyId: key.id });
    return c.json(roleKeyDtoOf({ ...key, revokedAt: at }));
  });
}
