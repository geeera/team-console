import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID } from '@shared/contracts';

/** Test-only rows around `verdicts`, written directly: what the repositories read, not how a review records them. */

export const VERDICT_ROW_HEAD = 'a'.repeat(40);
const KEYED_AT = '2026-12-01T00:00:00.000Z';

let counter = 0;
export const ulid = (): string => {
  counter += 1;
  return `01M6YSNJ0000000000VR${String(counter).padStart(6, '0')}`;
};
const hex = (length: number): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(length)), (byte) => (byte % 16).toString(16)).join('');

export interface Signer {
  readonly runnerId: string;
  readonly keyId: number;
}

export async function signer(isolation = 'user'): Promise<Signer> {
  const runnerId = ulid();
  const jwk = JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'x'.repeat(43) });
  await env.DB.prepare(
    `INSERT INTO runners (id, account_id, name, public_key_jwk, isolation, version, enrolled_at)
     VALUES (?1, ?2, 'r', ?3, ?4, '0.1.0', ?5)`,
  )
    .bind(runnerId, OWNER_ACCOUNT_ID, jwk, isolation, KEYED_AT)
    .run();
  const key = await env.DB.prepare(
    `INSERT INTO role_keys (runner_id, role, public_key_jwk, thumbprint, created_at)
     VALUES (?1, 'reviewer', ?2, ?3, ?4) RETURNING id`,
  )
    .bind(runnerId, jwk, hex(43), KEYED_AT)
    .first<{ id: number }>();
  return { runnerId, keyId: key?.id ?? 0 };
}

export async function pullRequest(
  slug: string,
  number: number,
  options: { readonly headRef?: string; readonly state?: 'open' | 'closed' | 'merged' } = {},
): Promise<number> {
  const row = await env.DB.prepare(
    `INSERT INTO pull_requests (project_slug, external_id, number, title, head_ref, head_sha, base_ref, state, url,
       updated_at, synced_at)
     VALUES (?1, ?2, ?3, 't', ?6, ?4, 'dev', ?7, 'https://github.com/o/r/pull/5', ?5, ?5) RETURNING id`,
  )
    .bind(
      slug,
      String(number),
      number,
      VERDICT_ROW_HEAD,
      KEYED_AT,
      options.headRef ?? 'feature/x',
      options.state ?? 'open',
    )
    .first<{ id: number }>();
  return row?.id ?? 0;
}

export async function verdict(
  slug: string,
  pullRequestId: number,
  by: Signer,
  createdAt: string,
  given: 'approved' | 'changes-requested' = 'approved',
  options: {
    readonly headSha?: string;
    /** When the review was asked for; with its verdict unless told. */
    readonly askedAt?: string;
    /** The run's step, or the owner by hand (the default). */
    readonly askedBy?: 'owner' | 'run';
  } = {},
): Promise<string> {
  const id = ulid();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, created_at, finished_at)
       VALUES (?1, ?2, ?3, 'review', 'reviewer', ?5, 'finished', ?4, ?6)`,
    ).bind(
      id,
      OWNER_ACCOUNT_ID,
      slug,
      options.askedAt ?? createdAt,
      options.askedBy === 'run' ? 'job:step' : 'owner',
      createdAt,
    ),
    env.DB.prepare(
      `INSERT INTO verdicts (id, account_id, project_slug, pull_request_id, pr_number, head_sha, role, verdict, body,
         body_sha256, job_id, runner_id, role_key_id, payload, signature, nonce, env, issued_at, created_at, base_ref)
       SELECT ?1, ?2, ?3, p.id, p.number, coalesce(?12, p.head_sha), 'reviewer', ?5, 'x', ?6, ?1, ?7, ?8, '{}', ?9, ?10, 'x',
         ?11, ?11, p.base_ref FROM pull_requests p WHERE p.id = ?4`,
    ).bind(
      id,
      OWNER_ACCOUNT_ID,
      slug,
      pullRequestId,
      given,
      'c'.repeat(64),
      by.runnerId,
      by.keyId,
      's'.repeat(86),
      hex(22),
      createdAt,
      options.headSha ?? null,
    ),
  ]);
  return id;
}
