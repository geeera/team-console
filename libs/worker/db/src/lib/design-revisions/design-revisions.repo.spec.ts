import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID } from '@shared/contracts';
import type { NewAuditEvent } from '../accounts/audit.repo';
import { AT, seedGitHubProject } from '../../testing/tracker-kit';
import { DesignRevisionsRepo, type NewDesignRevision } from './design-revisions.repo';

// #1171 (#780 S6): migration 0060's guards on `design_revisions` against a fresh D1, and the repo's in-batch
// judgements (one open revision per issue, a live job for the answer, the audit row only on a change).

const SHA = 'b'.repeat(40);
const COMMIT = 'c'.repeat(40);
const CLOSED_AT = '2026-11-04T11:00:00.000Z';
const repo = new DesignRevisionsRepo(env.DB);

let counter = 0;
const ulid = (tag: string): string => {
  counter += 1;
  return `01M6YSNJ00000000000${tag}${String(counter).padStart(5, '0')}`.slice(0, 26);
};
const randomHex = (length: number): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(length)), (byte) => (byte % 16).toString(16)).join('');

const audit = (kind: NewAuditEvent['kind'], target: string): NewAuditEvent => ({
  accountId: OWNER_ACCOUNT_ID,
  at: AT,
  actorKind: 'user',
  actor: 'owner-user',
  kind,
  target,
  details: { revision: target },
});

function revision(slug: string, issue = 781): NewDesignRevision {
  return {
    id: ulid('DR'),
    accountId: OWNER_ACCOUNT_ID,
    projectSlug: slug,
    issue,
    round: 'v3',
    baseSha: SHA,
    ops: [{ op: 'setText', id: 't1', text: 'Сейчас' }],
    comments: [{ id: 'c1', target: 's1', text: 'Крупнее' }],
    note: null,
    words: ['Text t1: “a” → “Сейчас” (draft)', 'Comment on s1: “Крупнее”'],
    createdBy: 'owner-user',
    createdAt: AT,
  };
}

async function auditCount(target: string): Promise<number> {
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM audit_events WHERE target = ?1')
    .bind(target)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

async function job(
  slug: string,
  state: 'running' | 'finished' = 'running',
  role = 'ui-designer',
): Promise<{ id: string; tokenHash: string }> {
  const id = ulid('JB');
  const tokenHash = randomHex(64);
  const running = state === 'running';
  let runnerId: string | null = null;
  if (running) {
    runnerId = ulid('RN');
    await env.DB.prepare(
      `INSERT INTO runners (id, account_id, name, public_key_jwk, isolation, version, enrolled_at)
       VALUES (?1, ?2, 'r', ?3, 'user', '0.1.0', ?4)`,
    )
      .bind(runnerId, OWNER_ACCOUNT_ID, JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'x'.repeat(43) }), AT)
      .run();
  }
  await env.DB.prepare(
    `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, runner_id, lease_until,
       token_hash, created_at)
     VALUES (?1, ?2, ?3, 'task', ?9, 'owner', ?4, ?5, ?6, ?7, ?8)`,
  )
    .bind(
      id,
      OWNER_ACCOUNT_ID,
      slug,
      state,
      runnerId,
      running ? CLOSED_AT : null,
      running ? tokenHash : null,
      AT,
      role,
    )
    .run();
  return { id, tokenHash };
}

async function created(slug: string, issue = 781): Promise<NewDesignRevision> {
  const row = revision(slug, issue);
  expect(await repo.create(row, audit('design-revision.created', row.id))).toBe('created');
  return row;
}

describe('DesignRevisionsRepo', () => {
  it('creates an open revision with its audit row and reads it back', async () => {
    const slug = await seedGitHubProject();
    const row = await created(slug);
    expect(await repo.find(slug, 781, row.id)).toMatchObject({
      id: row.id,
      ops: row.ops,
      comments: row.comments,
      words: row.words,
      state: 'open',
      outcomeCommit: null,
      requestUrl: null,
      closedAt: null,
    });
    expect(await auditCount(row.id)).toBe(1);
  });

  it('keeps one open revision per issue and writes nothing for the second', async () => {
    const slug = await seedGitHubProject();
    await created(slug);
    const second = revision(slug);
    expect(await repo.create(second, audit('design-revision.created', second.id))).toBe('open-exists');
    expect(await repo.find(slug, 781, second.id)).toBeNull();
    expect(await auditCount(second.id)).toBe(0);
    // Another issue of the same project is free.
    await created(slug, 782);
  });

  it('reads within the project and the issue only', async () => {
    const slug = await seedGitHubProject();
    const other = await seedGitHubProject();
    const row = await created(slug);
    expect(await repo.find(other, 781, row.id)).toBeNull();
    expect(await repo.find(slug, 782, row.id)).toBeNull();
  });

  it('lists an issue newest first', async () => {
    const slug = await seedGitHubProject();
    const first = await created(slug);
    await repo.withdraw(slug, 781, first.id, CLOSED_AT, audit('design-revision.withdrawn', first.id));
    const second = { ...revision(slug), createdAt: CLOSED_AT };
    await repo.create(second, audit('design-revision.created', second.id));
    expect((await repo.listFor(slug, 781, 20)).map((item) => item.id)).toEqual([second.id, first.id]);
    expect(await repo.listFor(slug, 781, 1)).toHaveLength(1);
  });

  it('records the request comment once', async () => {
    const slug = await seedGitHubProject();
    const row = await created(slug);
    await repo.recordRequest(row.id, 11, 'https://github.com/acme/x/issues/781#issuecomment-11');
    await repo.recordRequest(row.id, 12, 'https://github.com/acme/x/issues/781#issuecomment-12');
    expect(await repo.find(slug, 781, row.id)).toMatchObject({
      requestCommentId: 11,
      requestUrl: 'https://github.com/acme/x/issues/781#issuecomment-11',
    });
    await expect(
      env.DB.prepare('UPDATE design_revisions SET request_comment_id = 13 WHERE id = ?1').bind(row.id).run(),
    ).rejects.toThrow(/recorded once/);
  });

  it('withdraws an open revision once', async () => {
    const slug = await seedGitHubProject();
    const row = await created(slug);
    expect(
      await repo.withdraw(slug, 781, row.id, CLOSED_AT, audit('design-revision.withdrawn', row.id)),
    ).toBe('closed');
    expect(await repo.find(slug, 781, row.id)).toMatchObject({ state: 'withdrawn', closedAt: CLOSED_AT });
    expect(
      await repo.withdraw(slug, 781, row.id, CLOSED_AT, audit('design-revision.withdrawn', row.id)),
    ).toBe('not-open');
    expect(
      await repo.withdraw(slug, 781, ulid('XX'), CLOSED_AT, audit('design-revision.withdrawn', 'x')),
    ).toBe('not-found');
    expect(await auditCount(row.id)).toBe(2);
  });

  it('takes the running job’s answer, applied or a question, and nothing after', async () => {
    const slug = await seedGitHubProject();
    const designer = await job(slug);
    const applied = await created(slug);
    expect(
      await repo.answer(
        slug,
        781,
        applied.id,
        { applied: { commit: COMMIT } },
        designer,
        CLOSED_AT,
        audit('design-revision.answered', applied.id),
      ),
    ).toBe('closed');
    expect(await repo.find(slug, 781, applied.id)).toMatchObject({
      state: 'applied',
      outcomeCommit: COMMIT,
      outcomeText: null,
      outcomeJobId: designer.id,
    });
    expect(
      await repo.answer(
        slug,
        781,
        applied.id,
        { question: { text: 'Позже?' } },
        designer,
        CLOSED_AT,
        audit('design-revision.answered', applied.id),
      ),
    ).toBe('not-open');

    const asked = await created(slug);
    expect(
      await repo.answer(
        slug,
        781,
        asked.id,
        { question: { text: 'Какой тон?' } },
        designer,
        CLOSED_AT,
        audit('design-revision.answered', asked.id),
      ),
    ).toBe('closed');
    expect(await repo.find(slug, 781, asked.id)).toMatchObject({
      state: 'question',
      outcomeText: 'Какой тон?',
    });
    expect(await auditCount(applied.id)).toBe(2);
    expect(await auditCount(asked.id)).toBe(2);
  });

  it('refuses an answer from a job that is not running under that token', async () => {
    const slug = await seedGitHubProject();
    const row = await created(slug);
    const finished = await job(slug, 'finished');
    const live = await job(slug);
    const answer = { applied: { commit: COMMIT } };
    expect(
      await repo.answer(
        slug,
        781,
        row.id,
        answer,
        finished,
        CLOSED_AT,
        audit('design-revision.answered', row.id),
      ),
    ).toBe('job-not-live');
    expect(
      await repo.answer(
        slug,
        781,
        row.id,
        answer,
        { ...live, tokenHash: randomHex(64) },
        CLOSED_AT,
        audit('design-revision.answered', row.id),
      ),
    ).toBe('job-not-live');
    const otherProject = await job(await seedGitHubProject());
    expect(
      await repo.answer(
        slug,
        781,
        row.id,
        answer,
        otherProject,
        CLOSED_AT,
        audit('design-revision.answered', row.id),
      ),
    ).toBe('job-not-live');
    expect(await repo.find(slug, 781, row.id)).toMatchObject({ state: 'open' });
    expect(await auditCount(row.id)).toBe(1);
  });

  it('refuses an answer from a running job of another role', async () => {
    const slug = await seedGitHubProject();
    const row = await created(slug);
    const pm = await job(slug, 'running', 'pm');
    expect(
      await repo.answer(
        slug,
        781,
        row.id,
        { applied: { commit: COMMIT } },
        pm,
        CLOSED_AT,
        audit('design-revision.answered', row.id),
      ),
    ).toBe('job-not-live');
    expect(await repo.find(slug, 781, row.id)).toMatchObject({ state: 'open' });
  });

  describe('migration 0060 guards', () => {
    it('keeps what the owner sent', async () => {
      const slug = await seedGitHubProject();
      const row = await created(slug);
      for (const assignment of [
        "ops = '[]'",
        "note = 'x'",
        "base_sha = '" + 'd'.repeat(40) + "'",
        "words = '[]'",
      ]) {
        await expect(
          env.DB.prepare(`UPDATE design_revisions SET ${assignment} WHERE id = ?1`).bind(row.id).run(),
        ).rejects.toThrow(/append-only/);
      }
    });

    it('keeps a closed revision final', async () => {
      const slug = await seedGitHubProject();
      const row = await created(slug);
      await repo.withdraw(slug, 781, row.id, CLOSED_AT, audit('design-revision.withdrawn', row.id));
      await expect(
        env.DB.prepare("UPDATE design_revisions SET state = 'open', closed_at = NULL WHERE id = ?1")
          .bind(row.id)
          .run(),
      ).rejects.toThrow(/final/);
    });

    it('never deletes or replaces a row', async () => {
      const slug = await seedGitHubProject();
      const row = await created(slug);
      await expect(
        env.DB.prepare('DELETE FROM design_revisions WHERE id = ?1').bind(row.id).run(),
      ).rejects.toThrow(/append-only/);
      // Closed first, so the one-open rule is not what refuses the same id again.
      await repo.withdraw(slug, 781, row.id, CLOSED_AT, audit('design-revision.withdrawn', row.id));
      await expect(repo.create(row, audit('design-revision.created', row.id))).rejects.toThrow(/append-only/);
    });

    it('never lets INSERT OR REPLACE push out the open revision', async () => {
      const slug = await seedGitHubProject();
      const row = await created(slug);
      const other = revision(slug);
      await expect(
        env.DB.prepare(
          `INSERT OR REPLACE INTO design_revisions (id, account_id, project_slug, issue, round, base_sha, ops, comments,
             words, created_by, created_at)
           VALUES (?1, ?2, ?3, 781, 'v3', ?4, '[]', '[]', '[]', 'x', ?5)`,
        )
          .bind(other.id, OWNER_ACCOUNT_ID, slug, SHA, AT)
          .run(),
      ).rejects.toThrow(/open for this issue/);
      expect(await repo.find(slug, 781, row.id)).toMatchObject({ state: 'open' });
    });

    it('refuses an outcome that does not match its state', async () => {
      const slug = await seedGitHubProject();
      const row = await created(slug);
      await expect(
        env.DB.prepare(
          "UPDATE design_revisions SET state = 'applied', closed_at = ?2, outcome_text = 'x' WHERE id = ?1",
        )
          .bind(row.id, CLOSED_AT)
          .run(),
      ).rejects.toThrow(/CHECK constraint failed/);
    });

    it('caps the ops at 64 KB', async () => {
      const slug = await seedGitHubProject();
      const big = {
        ...revision(slug),
        ops: [{ op: 'setText' as const, id: 't1', text: 'x'.repeat(65_600) }],
      };
      await expect(repo.create(big, audit('design-revision.created', big.id))).rejects.toThrow(
        /CHECK constraint failed/,
      );
    });
  });
});
