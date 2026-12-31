import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID } from '@shared/contracts';
import type { NewAuditEvent } from '../accounts/audit.repo';
import { seedGitHubProject } from '../../testing/tracker-kit';
import {
  VERDICT_ROW_HEAD as HEAD,
  pullRequest,
  signer,
  ulid,
  verdict,
  type Signer,
} from '../../testing/verdict-rows';
import { RunnersRepo } from '../runners/runners.repo';
import { GateEvidenceRepo, mergeEvidenceOf, type ConfirmedMergeRecord } from './gate-evidence.repo';

// #1567 (migration 0085): which confirmed merges count for the switch to the console gate, against a real D1.

const repo = new GateEvidenceRepo(env.DB);
const RULE = '{"qa":"always"}';
const SINCE = '2026-12-01T00:00:00.000Z';
const at = (day: number, hour = 0): string =>
  `2026-12-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00.000Z`;

function auditOf(kind: NewAuditEvent['kind'], target: string): NewAuditEvent {
  return {
    accountId: OWNER_ACCOUNT_ID,
    at: at(1),
    actorKind: 'user',
    actor: 'owner',
    kind,
    target,
    details: {},
  };
}

async function auditCount(target: string): Promise<number> {
  const row = await env.DB.prepare(`SELECT count(*) AS n FROM audit_events WHERE target = ?1`)
    .bind(target)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

async function merge(pullRequestId: number, mergedAt: string | null): Promise<void> {
  await env.DB.prepare(`UPDATE pull_requests SET state = 'merged', merged_at = ?2 WHERE id = ?1`)
    .bind(pullRequestId, mergedAt)
    .run();
}

async function rehearse(slug: string, createdAt: string): Promise<string> {
  const rehearsalSlug = await seedGitHubProject();
  const id = ulid();
  await repo.recordRehearsal(
    { id, projectSlug: slug, rehearsalSlug, at: createdAt, by: 'owner' },
    auditOf('project.gate-rehearsal-recorded', id),
  );
  return rehearsalSlug;
}

interface World {
  readonly slug: string;
  readonly by: Signer;
  readonly pullRequestId: number;
  readonly verdictId: string;
}

/** Rehearsed on the 2nd; pull request 5 approved on the 3rd, confirmed on the 4th unless `confirmed` is false. */
async function world(
  options: { confirmed?: boolean; rehearsedAt?: string; isolation?: string } = {},
): Promise<World> {
  const slug = await seedGitHubProject();
  const by = await signer(options.isolation);
  await rehearse(slug, options.rehearsedAt ?? at(2));
  const pullRequestId = await pullRequest(slug, 5);
  const verdictId = await verdict(slug, pullRequestId, by, at(3));
  const w = { slug, by, pullRequestId, verdictId };
  if (options.confirmed !== false) {
    expect(await confirm(w)).toBe(true);
  }
  return w;
}

const confirm = (
  w: World,
  over: { headSha?: string; newestVerdictId?: string; id?: string } = {},
): Promise<boolean> => {
  const id = over.id ?? ulid();
  return repo.confirm(
    {
      id,
      projectSlug: w.slug,
      pullRequestId: w.pullRequestId,
      headSha: over.headSha ?? HEAD,
      baseRef: 'dev',
      verdictIds: [w.verdictId],
      neededSecurity: true,
      requiredRule: RULE,
      newestVerdictId: over.newestVerdictId ?? w.verdictId,
      at: at(4),
      by: 'owner',
    },
    auditOf('project.gate-merge-confirmed', id),
  );
};

const counted = async (slug: string, rule = RULE, since = SINCE): Promise<number[]> =>
  (await repo.confirmedMergesOf(slug, rule, since)).map((row) => row.pr);

describe('GateEvidenceRepo.confirm', () => {
  it('writes one row and one audit row', async () => {
    const w = await world({ confirmed: false });
    const id = ulid();
    expect(await confirm(w, { id })).toBe(true);
    expect(await auditCount(id)).toBe(1);
  });

  it('writes nothing when a verdict recorded since carries an earlier time', async () => {
    const w = await world({ confirmed: false });
    await verdict(w.slug, w.pullRequestId, w.by, at(2, 5), 'changes-requested');
    expect(await confirm(w)).toBe(false);
  });

  it('writes nothing while the commit was refused since on another pull request, not on another commit', async () => {
    const w = await world({ confirmed: false });
    const other = await pullRequest(w.slug, 6);
    await verdict(w.slug, other, w.by, at(3, 1), 'changes-requested', { headSha: 'b'.repeat(40) });
    await verdict(w.slug, other, w.by, at(3, 2), 'changes-requested');
    expect(await confirm(w)).toBe(false);
    await verdict(w.slug, other, w.by, at(3, 3));
    expect(await confirm(w)).toBe(true);
  });

  it('writes nothing once the head moved, the pull request closed or another verdict came', async () => {
    const w = await world({ confirmed: false });
    const id = ulid();
    expect(await confirm(w, { id, headSha: 'b'.repeat(40) })).toBe(false);
    await verdict(w.slug, w.pullRequestId, w.by, at(3, 5));
    expect(await confirm(w, { id })).toBe(false);
    const closed = await world({ confirmed: false });
    await merge(closed.pullRequestId, at(4));
    expect(await confirm(closed, { id })).toBe(false);
    expect(await auditCount(id)).toBe(0);
  });
});

describe('GateEvidenceRepo.confirmedMergesOf', () => {
  it('drops a merge whose commit was refused later on another pull request', async () => {
    const w = await world();
    await merge(w.pullRequestId, at(5));
    const other = await pullRequest(w.slug, 6);
    await verdict(w.slug, other, w.by, at(6), 'changes-requested', { headSha: 'b'.repeat(40) });
    expect(await counted(w.slug)).toEqual([5]);
    await verdict(w.slug, other, w.by, at(7), 'changes-requested');
    expect(await counted(w.slug)).toEqual([]);
  });

  it('counts a merge at the confirmed head after the confirmation, once however often it was confirmed', async () => {
    const w = await world();
    expect(await counted(w.slug)).toEqual([]);
    expect(await confirm(w)).toBe(true);
    await merge(w.pullRequestId, at(5));
    expect(await repo.confirmedMergesOf(w.slug, RULE, SINCE)).toEqual([
      { pr: 5, at: at(4), neededSecurity: true, wasSentBack: false },
    ]);
  });

  it('says that the pull request was sent back before', async () => {
    const w = await world({ confirmed: false });
    const newestVerdictId = await verdict(w.slug, w.pullRequestId, w.by, at(2, 5), 'changes-requested');
    expect(await confirm(w, { newestVerdictId })).toBe(true);
    await merge(w.pullRequestId, at(5));
    expect((await repo.confirmedMergesOf(w.slug, RULE, SINCE))[0]?.wasSentBack).toBe(true);
  });

  it.each<[string, (w: World) => Promise<unknown>]>([
    ['merged before the confirmation', (w) => merge(w.pullRequestId, at(3, 5))],
    ['merged at an unknown time', (w) => merge(w.pullRequestId, null)],
    [
      'merged at another head',
      async (w) => {
        await merge(w.pullRequestId, at(5));
        await env.DB.prepare(`UPDATE pull_requests SET head_sha = ?2 WHERE id = ?1`)
          .bind(w.pullRequestId, 'b'.repeat(40))
          .run();
      },
    ],
    [
      'merged into another base',
      async (w) => {
        await merge(w.pullRequestId, at(5));
        await env.DB.prepare(`UPDATE pull_requests SET base_ref = 'main' WHERE id = ?1`)
          .bind(w.pullRequestId)
          .run();
      },
    ],
    [
      'given another verdict after the confirmation',
      async (w) => {
        await verdict(w.slug, w.pullRequestId, w.by, at(4, 5));
        await merge(w.pullRequestId, at(5));
      },
    ],
    [
      'given a verdict after the confirmation that carries an earlier time',
      async (w) => {
        await verdict(w.slug, w.pullRequestId, w.by, at(3, 5));
        await merge(w.pullRequestId, at(5));
      },
    ],
    [
      'signed with a key revoked since',
      async (w) => {
        await merge(w.pullRequestId, at(5));
        await env.DB.prepare(`UPDATE role_keys SET revoked_at = ?2 WHERE id = ?1`)
          .bind(w.by.keyId, at(6))
          .run();
      },
    ],
    [
      'signed on a runner removed since',
      async (w) => {
        await merge(w.pullRequestId, at(5));
        await env.DB.prepare(`UPDATE runners SET revoked_at = ?2 WHERE id = ?1`)
          .bind(w.by.runnerId, at(6))
          .run();
      },
    ],
  ])('leaves out a pull request %s', async (_what, change) => {
    const w = await world();
    await change(w);
    expect(await counted(w.slug)).toEqual([]);
  });

  it('leaves out what was confirmed before the rehearsal, too long ago or under other settings', async () => {
    const early = await world({ rehearsedAt: at(4, 1) });
    await merge(early.pullRequestId, at(5));
    expect(await counted(early.slug)).toEqual([]);
    const w = await world();
    await merge(w.pullRequestId, at(5));
    expect(await counted(w.slug, RULE, at(4, 1))).toEqual([]);
    expect(await counted(w.slug, '{"qa":"code"}')).toEqual([]);
    expect(await counted(w.slug)).toEqual([5]);
  });

  it('keeps counting when a key made for one Actions job ends with it', async () => {
    const w = await world({ isolation: 'actions-ephemeral' });
    await merge(w.pullRequestId, at(5));
    await env.DB.prepare(`UPDATE role_keys SET revoked_at = ?2 WHERE id = ?1`).bind(w.by.keyId, at(6)).run();
    expect(await counted(w.slug)).toEqual([5]);
  });

  it('stops counting when the owner revoked the runner of an Actions job', async () => {
    const w = await world({ isolation: 'actions-ephemeral' });
    await merge(w.pullRequestId, at(5));
    await new RunnersRepo(env.DB).revoke(
      OWNER_ACCOUNT_ID,
      w.by.runnerId,
      at(6),
      auditOf('runner.revoked', w.by.runnerId),
    );
    expect(await counted(w.slug)).toEqual([]);
  });

  it('stops counting when the owner revoked the key of an Actions job', async () => {
    const w = await world({ isolation: 'actions-ephemeral' });
    await merge(w.pullRequestId, at(5));
    await env.DB.prepare(`UPDATE role_keys SET revoked_at = ?2 WHERE id = ?1`).bind(w.by.keyId, at(6)).run();
    await env.DB.prepare(
      `INSERT INTO audit_events (account_id, at, actor_kind, actor, kind, target, details)
       VALUES (?1, ?2, 'user', 'owner', 'runner.role-key-revoked', ?3, '{}')`,
    )
      .bind(OWNER_ACCOUNT_ID, at(6), w.by.runnerId)
      .run();
    expect(await counted(w.slug)).toEqual([]);
  });

  it.each([
    ['2026-12-04 05:00:00', []],
    ['2026-12-03 05:00:00', [5]],
  ])('reads a revocation written as %s as the instant it is', async (revokedAt, expected) => {
    const w = await world();
    await merge(w.pullRequestId, at(5));
    await env.DB.prepare(`UPDATE role_keys SET revoked_at = ?2 WHERE id = ?1`)
      .bind(w.by.keyId, revokedAt)
      .run();
    expect(await counted(w.slug)).toEqual(expected);
  });

  it('counts nothing of another project', async () => {
    const w = await world();
    await merge(w.pullRequestId, at(5));
    const other = await world();
    expect(await counted(other.slug)).toEqual([]);
  });
});

describe('GateEvidenceRepo.isRehearsed', () => {
  it('needs an approval on a merged head and a review that asked for changes, on another project', async () => {
    const slug = await seedGitHubProject();
    const other = await seedGitHubProject();
    const by = await signer();
    expect(await repo.isRehearsed(slug, other)).toBe(false);
    const passed = await pullRequest(other, 1);
    await verdict(other, passed, by, at(3));
    await merge(passed, at(4));
    expect(await repo.isRehearsed(slug, other)).toBe(false);
    await verdict(other, await pullRequest(other, 2), by, at(3), 'changes-requested');
    expect(await repo.isRehearsed(slug, other)).toBe(true);
    expect(await repo.isRehearsed(other, other)).toBe(false);
    expect(await repo.isRehearsed(slug, 'no-such-project')).toBe(false);
  });

  it('answers the first rehearsal recorded', async () => {
    const slug = await seedGitHubProject();
    expect(await repo.rehearsalOf(slug)).toBeNull();
    const first = await rehearse(slug, at(2));
    await rehearse(slug, at(3));
    expect(await repo.rehearsalOf(slug)).toEqual({ projectSlug: first, at: at(2) });
  });
});

describe('migration 0085 guards', () => {
  it.each(['gate_confirmations', 'gate_rehearsals'])(
    'never changes or deletes a row of %s',
    async (table) => {
      const { slug } = await world();
      for (const statement of [
        `UPDATE ${table} SET created_by = 'x' WHERE project_slug = ?1`,
        `DELETE FROM ${table} WHERE project_slug = ?1`,
        `INSERT OR REPLACE INTO ${table} SELECT * FROM ${table} WHERE project_slug = ?1`,
      ]) {
        await expect(env.DB.prepare(statement).bind(slug).run()).rejects.toThrow(
          'gate evidence is append-only',
        );
      }
    },
  );

  it('refuses a confirmation for a pull request of another project', async () => {
    const w = await world();
    const other = await seedGitHubProject();
    await expect(
      env.DB.prepare(
        `INSERT INTO gate_confirmations SELECT ?2, ?3, pull_request_id, head_sha, base_ref, verdict_ids, newest_verdict_id, needed_security,
           required_rule, created_at, created_by FROM gate_confirmations WHERE project_slug = ?1`,
      )
        .bind(w.slug, ulid(), other)
        .run(),
    ).rejects.toThrow('a confirmation is for a pull request of its project');
  });
});

describe('mergeEvidenceOf', () => {
  const rehearsal = { projectSlug: 'sandbox', at: at(1) };
  const merges = (count: number, over: Partial<ConfirmedMergeRecord> = {}): ConfirmedMergeRecord[] =>
    Array.from({ length: count }, (_, index) => ({
      pr: index + 1,
      at: at(4),
      neededSecurity: index === 0,
      wasSentBack: index === 1,
      ...over,
    }));

  it.each([
    ['ten with both kinds after a rehearsal', rehearsal, merges(10), true],
    ['nine', rehearsal, merges(9), false],
    ['none that needed SECURITY', rehearsal, merges(10, { neededSecurity: false }), false],
    ['none that was sent back', rehearsal, merges(10, { wasSentBack: false }), false],
    ['no rehearsal', null, merges(10), false],
  ])('%s', (_what, given, rows, met) => {
    expect(mergeEvidenceOf(given, rows)).toMatchObject({ confirmedMerges: rows.length, met });
  });
});
