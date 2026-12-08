import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID, type DesignOp, type DesignRevisionComment } from '@shared/contracts';
import { DesignRevisionsRepo } from '@worker/db';

/**
 * Design revisions (#1171) and the `ui-designer` job that answers them (#1172), seeded straight into D1 for the specs
 * that start after the owner saved one: the revision routes' own cases and the contract fixtures the plugin replays.
 */

const SEEDED_AT = '2026-12-07T08:00:00.000Z';

/**
 * A running `ui-designer` job of the project, as a runner holds it; the local stand-in token names its id. The
 * runner row and the token hash are derived from the id, so each job is its own.
 */
export async function seedRunningDesignerJob(
  slug: string,
  jobId: string,
  kind: 'task' | 'design-revision' = 'design-revision',
): Promise<void> {
  const runnerId = `01M6YSNJ0000000000RN${jobId.slice(-6)}`;
  await env.DB.prepare(
    `INSERT INTO runners (id, account_id, name, public_key_jwk, isolation, version, enrolled_at)
     VALUES (?1, ?2, 'r', ?3, 'user', '0.1.0', ?4)`,
  )
    .bind(
      runnerId,
      OWNER_ACCOUNT_ID,
      JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'x'.repeat(43) }),
      SEEDED_AT,
    )
    .run();
  await env.DB.prepare(
    `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, runner_id, lease_until,
       token_hash, created_at)
     VALUES (?1, ?2, ?3, ?4, 'ui-designer', 'owner', 'running', ?5, '2099-01-01T00:00:00.000Z', ?6, ?7)`,
  )
    .bind(jobId, OWNER_ACCOUNT_ID, slug, kind, runnerId, 'f'.repeat(58) + jobId.slice(-6), SEEDED_AT)
    .run();
}

export interface SeededRevision {
  readonly id: string;
  readonly issue: number;
  readonly round?: string;
  readonly baseSha?: string;
  readonly ops?: readonly DesignOp[];
  readonly comments?: readonly DesignRevisionComment[];
  readonly note?: string | null;
  readonly words?: readonly string[];
}

/** An open revision as the route stores it after checking it against the round (the words included). */
export async function seedDesignRevision(slug: string, revision: SeededRevision): Promise<void> {
  const created = await new DesignRevisionsRepo(env.DB).create(
    {
      id: revision.id,
      accountId: OWNER_ACCOUNT_ID,
      projectSlug: slug,
      issue: revision.issue,
      round: revision.round ?? 'v1',
      baseSha: revision.baseSha ?? 'a'.repeat(40),
      ops: revision.ops ?? [],
      comments: revision.comments ?? [],
      note: revision.note ?? null,
      words: revision.words ?? [],
      createdBy: 'owner',
      createdAt: SEEDED_AT,
    },
    {
      accountId: OWNER_ACCOUNT_ID,
      at: SEEDED_AT,
      actorKind: 'user',
      actor: 'owner',
      kind: 'design-revision.created',
      target: revision.id,
      details: { revision: revision.id },
    },
  );
  if (created !== 'created') {
    throw new Error(`seeding a design revision answered ${created}`);
  }
}
