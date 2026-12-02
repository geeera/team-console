import { env } from 'cloudflare:test';
import {
  OWNER_ACCOUNT_ID,
  ed25519JwkThumbprintOf,
  type RoleKeyDto,
  type RunnerSelfDto,
} from '@shared/contracts';
import { enrolRunner, revokeRunner, sendAsRunner } from '../testing/runner-kit';
import {
  seedMembership,
  seedSession,
  seedSessionUser,
  seedUser,
  sendAsSession,
} from '../testing/session-kit';
import { send, slugOf } from '../testing/tracker-kit';
import { generateRoleKey, registerRoleKey } from '../testing/verdict-kit';

// #1102 (2-C S1): `POST /api/v1/runner/keys` — a runner registers a role key's public half, idempotent on the RFC 7638
// thumbprint — `GET /runner/self`'s `roleKeys`, and the owner's `POST …/runners/:runner/keys/:key/revoke`.

const register = (runner: Awaited<ReturnType<typeof enrolRunner>>, body: unknown) =>
  sendAsRunner(runner, 'POST', '/api/v1/runner/keys', body);

async function keyRows(runnerId: string): Promise<{ id: number; role: string; revoked_at: string | null }[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, role, revoked_at FROM role_keys WHERE runner_id = ?1 ORDER BY id`,
  )
    .bind(runnerId)
    .all<{ id: number; role: string; revoked_at: string | null }>();
  return results;
}

async function auditsOf(runnerId: string): Promise<{ kind: string; actor_kind: string; details: string }[]> {
  const { results } = await env.DB.prepare(
    `SELECT kind, actor_kind, details FROM audit_events WHERE target = ?1 AND kind LIKE 'runner.role-key-%' ORDER BY id`,
  )
    .bind(runnerId)
    .all<{ kind: string; actor_kind: string; details: string }>();
  return results;
}

describe('POST /api/v1/runner/keys', () => {
  it('registers a new key (201), answers the same key again with its id (200), and audits ids and enums only', async () => {
    const runner = await enrolRunner(OWNER_ACCOUNT_ID);
    const key = await generateRoleKey();
    const created = await register(runner, { role: 'qa', publicKeyJwk: key.publicKeyJwk });
    expect(created.status).toBe(201);
    const dto = (await created.json()) as RoleKeyDto;
    expect(dto).toEqual({
      id: dto.id,
      role: 'qa',
      thumbprint: await ed25519JwkThumbprintOf(key.publicKeyJwk),
    });

    const again = await register(runner, { role: 'qa', publicKeyJwk: { ...key.publicKeyJwk, kid: 'label' } });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(dto);
    expect(await keyRows(runner.id)).toHaveLength(1);

    const audits = await auditsOf(runner.id);
    expect(audits.map((row) => [row.kind, row.actor_kind])).toEqual([
      ['runner.role-key-registered', 'runner'],
    ]);
    expect(audits[0]?.details).not.toContain(key.publicKeyJwk.x);
  });

  it('refuses a second live key of the role with 409 role-key-exists, and rotates in one batch with rotate: true', async () => {
    const runner = await enrolRunner(OWNER_ACCOUNT_ID);
    const first = await registerRoleKey(runner, 'security', await generateRoleKey());
    const second = await generateRoleKey();
    const refused = await register(runner, { role: 'security', publicKeyJwk: second.publicKeyJwk });
    expect(refused.status).toBe(409);
    expect(await slugOf(refused)).toBe('role-key-exists');
    expect(await keyRows(runner.id)).toHaveLength(1);

    const rotated = await register(runner, {
      role: 'security',
      publicKeyJwk: second.publicKeyJwk,
      rotate: true,
    });
    expect(rotated.status).toBe(201);
    const rows = await keyRows(runner.id);
    expect(rows.map((row) => [row.id, row.revoked_at === null])).toEqual([
      [first.id, false],
      [((await rotated.json()) as RoleKeyDto).id, true],
    ]);
    const audits = await auditsOf(runner.id);
    expect(audits.map((row) => row.kind)).toEqual(['runner.role-key-registered', 'runner.role-key-rotated']);
    expect(JSON.parse(audits[1]?.details ?? '{}')).toEqual({ role: 'security', replaced: first.id });
  });

  it('keeps one live key per role and never takes a revoked key back', async () => {
    const runner = await enrolRunner(OWNER_ACCOUNT_ID);
    const old = await generateRoleKey();
    await registerRoleKey(runner, 'reviewer', old);
    await registerRoleKey(runner, 'qa', await generateRoleKey());
    await registerRoleKey(runner, 'reviewer', await generateRoleKey(), true);
    const back = await register(runner, { role: 'reviewer', publicKeyJwk: old.publicKeyJwk, rotate: true });
    expect(back.status).toBe(409);
    expect(await slugOf(back)).toBe('role-key-revoked');
    // The same key for another role, or another runner, is never a second row either.
    const other = await enrolRunner(OWNER_ACCOUNT_ID);
    const elsewhere = await register(other, { role: 'reviewer', publicKeyJwk: old.publicKeyJwk });
    expect(elsewhere.status).toBe(409);
    expect(
      (await keyRows(runner.id))
        .filter((row) => row.revoked_at === null)
        .map((row) => row.role)
        .sort(),
    ).toEqual(['qa', 'reviewer']);
  });

  it.each<[string, (x: string) => unknown, string]>([
    [
      'a role that does not review',
      (x) => ({ role: 'dev', publicKeyJwk: { kty: 'OKP', crv: 'Ed25519', x } }),
      'role',
    ],
    [
      'a private JWK',
      (x) => ({ role: 'qa', publicKeyJwk: { kty: 'OKP', crv: 'Ed25519', x, d: x } }),
      'publicKeyJwk',
    ],
    [
      'another curve',
      (x) => ({ role: 'qa', publicKeyJwk: { kty: 'OKP', crv: 'X25519', x } }),
      'publicKeyJwk',
    ],
    [
      'an RSA key',
      () => ({ role: 'qa', publicKeyJwk: { kty: 'RSA', n: 'AQAB', e: 'AQAB' } }),
      'publicKeyJwk',
    ],
    [
      // The last character's two spare bits set: the same 32 bytes under a second spelling (and thumbprint).
      'a non-canonical encoding of the key',
      (x) => ({
        role: 'qa',
        publicKeyJwk: { kty: 'OKP', crv: 'Ed25519', x: x.slice(0, 42) + nonCanonicalTail(x.charAt(42)) },
      }),
      'publicKeyJwk',
    ],
  ])('refuses %s with 422 role-key-invalid, writing nothing', async (_label, bodyOf, field) => {
    const runner = await enrolRunner(OWNER_ACCOUNT_ID);
    const { publicKeyJwk } = await generateRoleKey();
    const response = await register(runner, bodyOf(publicKeyJwk.x));
    expect(response.status).toBe(422);
    expect(await slugOf(response)).toBe('role-key-invalid');
    expect(await response.json()).toMatchObject({ field });
    expect(await keyRows(runner.id)).toEqual([]);
  });

  it('refuses the runner’s own enrolment key as a role key', async () => {
    const runner = await enrolRunner(OWNER_ACCOUNT_ID);
    const response = await register(runner, { role: 'qa', publicKeyJwk: runner.publicKeyJwk });
    expect(response.status).toBe(422);
    expect(await slugOf(response)).toBe('role-key-invalid');
  });

  it('is the runner’s door alone: no runner JWT is a 401, and a revoked runner registers nothing', async () => {
    const { publicKeyJwk } = await generateRoleKey();
    const owner = await send('POST', '/api/v1/runner/keys', { role: 'qa', publicKeyJwk });
    expect(owner.status).toBe(401);
    const runner = await enrolRunner(OWNER_ACCOUNT_ID);
    await revokeRunner(runner.id)();
    const revoked = await register(runner, { role: 'qa', publicKeyJwk });
    expect(revoked.status).toBe(401);
    expect(await keyRows(runner.id)).toEqual([]);
  });

  it('lists the live keys on GET /runner/self, never their material', async () => {
    const runner = await enrolRunner(OWNER_ACCOUNT_ID);
    const before = (await (await sendAsRunner(runner, 'GET', '/api/v1/runner/self')).json()) as RunnerSelfDto;
    expect(before.roleKeys).toEqual([]);
    const key = await generateRoleKey();
    const qa = await registerRoleKey(runner, 'qa', key);
    const reviewer = await registerRoleKey(runner, 'reviewer', await generateRoleKey());
    const text = await (await sendAsRunner(runner, 'GET', '/api/v1/runner/self')).text();
    expect((JSON.parse(text) as RunnerSelfDto).roleKeys).toEqual([qa, reviewer]);
    expect(text).not.toContain(key.publicKeyJwk.x);
  });
});

/** A base64url character with the same top four bits as `last` and a spare bit set: the same key, spelt otherwise. */
function nonCanonicalTail(last: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  return alphabet.charAt(alphabet.indexOf(last) | 1);
}

describe('POST /api/v1/accounts/:id/runners/:runner/keys/:key/revoke', () => {
  it('lets an owner revoke a live key once, audited; a member is 403 and another account’s key 404', async () => {
    const owner = await seedSessionUser('owner');
    const runner = await enrolRunner(owner.account.id, { as: owner });
    const key = await registerRoleKey(runner, 'qa', await generateRoleKey());
    const path = `/api/v1/accounts/${owner.account.id}/runners/${runner.id}/keys/${String(key.id)}/revoke`;

    const memberId = await seedUser('member');
    await seedMembership(owner.account.id, memberId, 'member');
    const member = { cookie: await seedSession(memberId) };
    const asMember = await sendAsSession(member, 'POST', path, {});
    expect(asMember.status).toBe(403);
    expect(await slugOf(asMember)).toBe('account-owner-only');

    const stranger = await seedSessionUser('owner');
    const foreign = await sendAsSession(
      stranger,
      'POST',
      `/api/v1/accounts/${stranger.account.id}/runners/${runner.id}/keys/${String(key.id)}/revoke`,
      {},
    );
    expect(foreign.status).toBe(404);
    expect(await slugOf(foreign)).toBe('role-key-not-found');
    expect((await keyRows(runner.id))[0]?.revoked_at).toBeNull();

    const revoked = await sendAsSession(owner, 'POST', path, {});
    expect(revoked.status).toBe(200);
    expect(await revoked.json()).toEqual(key);
    expect((await keyRows(runner.id))[0]?.revoked_at).not.toBeNull();
    const again = await sendAsSession(owner, 'POST', path, {});
    expect(again.status).toBe(409);
    expect(await slugOf(again)).toBe('role-key-revoked');

    const audits = await auditsOf(runner.id);
    expect(audits.map((row) => [row.kind, row.actor_kind])).toEqual([
      ['runner.role-key-registered', 'runner'],
      ['runner.role-key-revoked', 'user'],
    ]);
    expect(JSON.parse(audits[1]?.details ?? '{}')).toEqual({ role: 'qa', roleKeyId: key.id });
  });

  it('answers 404 for a key id that is not a number or not this runner’s', async () => {
    const runner = await enrolRunner(OWNER_ACCOUNT_ID);
    const other = await enrolRunner(OWNER_ACCOUNT_ID);
    const key = await registerRoleKey(other, 'qa', await generateRoleKey());
    for (const id of ['x', '0', String(key.id)]) {
      const response = await send(
        'POST',
        `/api/v1/accounts/${OWNER_ACCOUNT_ID}/runners/${runner.id}/keys/${id}/revoke`,
        {},
      );
      expect(response.status, id).toBe(404);
    }
  });
});
