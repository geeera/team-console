import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID } from '@shared/contracts';
import { OrchestrationRepo, ReviewJobsRepo, type NewAuditEvent } from '@worker/db';
import { PULL_HEAD_SHA, pullRequestEvent } from '../testing/payloads';
import { deliver, resetDatabase, seedProject } from '../testing/webhook-kit';

// #1567: a delivery that moves a pull request's head or base cancels the reviews of the earlier one and wakes the run.

const SLUG = 'storify';
const RUN = '01M6YSNJ00000000000000MVR1';
const STEP = '01M6YSNJ00000000000000MVS1';
const REVIEW = '01M6YSNJ00000000000000MVQ1';
const T0 = '2026-10-06T10:00:00.000Z';
const NEXT_HEAD = 'f'.repeat(40);

const audit = (kind: NewAuditEvent['kind'], target: string): NewAuditEvent => ({
  accountId: OWNER_ACCOUNT_ID,
  at: T0,
  actorKind: 'system',
  actor: 'spec',
  kind,
  target,
});

const TARGET = { pr: 12, head_sha: PULL_HEAD_SHA, base_ref: 'dev', role: 'qa' };

async function seedReview(payload: Record<string, unknown> = TARGET, id = REVIEW): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, parent_job_id, payload, created_at)
     VALUES (?1, ?2, ?3, 'review', 'qa', ?4, ?5, ?6, ?7)`,
  )
    .bind(id, OWNER_ACCOUNT_ID, SLUG, `job:${STEP}`, STEP, JSON.stringify(payload), T0)
    .run();
}

const jobOf = (id: string) =>
  env.DB.prepare(`SELECT state, result, token_hash, lease_until FROM jobs WHERE id = ?1`).bind(id).first();

/** Audit rows are append-only, so earlier cases leave theirs. */
const cancelAudits = async (): Promise<number> =>
  (
    await env.DB.prepare(
      `SELECT count(*) AS n FROM audit_events WHERE kind = 'job.cancelled' AND target = ?1`,
    )
      .bind(REVIEW)
      .first<{ n: number }>()
  )?.n ?? 0;

const deliverPull = (options: Parameters<typeof pullRequestEvent>[1], action: 'edited' | 'synchronize') =>
  deliver(
    pullRequestEvent(action, { number: 12, base: 'dev', updatedAt: '2026-10-06T13:00:00Z', ...options }),
    { event: 'pull_request' },
  );

/** Pull request 12 on `dev`, and a run whose finished step asked for one review of it. */
beforeEach(async () => {
  // The run's rows first: they reference the project `resetDatabase` deletes. Children before their parents.
  await env.DB.batch([
    env.DB.prepare('DELETE FROM job_events'),
    env.DB.prepare('DELETE FROM jobs WHERE parent_job_id IS NOT NULL'),
    env.DB.prepare('DELETE FROM jobs'),
    env.DB.prepare('DELETE FROM team_state'),
  ]);
  await resetDatabase();
  await seedProject(SLUG, 'geeera/storify', { displayName: 'Storify' });
  await deliver(pullRequestEvent('opened', { number: 12, base: 'dev' }), { event: 'pull_request' });
  await new OrchestrationRepo(env.DB).start(
    SLUG,
    RUN,
    {
      id: STEP,
      accountId: OWNER_ACCOUNT_ID,
      projectSlug: SLUG,
      kind: 'orchestrate',
      role: 'orchestrator',
      payload: { items: [], run: RUN, step: 1 },
      priority: 1,
      requestedBy: 'system:orchestration',
      dedupeKey: `${SLUG}:orchestrator`,
      needsLocal: false,
      maxMinutes: 30,
      at: T0,
    },
    audit('orchestration.started', SLUG),
    audit('job.dispatched', STEP),
  );
  await env.DB.prepare(`UPDATE jobs SET state = 'finished', finished_at = ?2, result = ?3 WHERE id = ?1`)
    .bind(STEP, T0, JSON.stringify({ metrics: { next: 'review' } }))
    .run();
});

describe('POST /hooks/github — reviews of a moved pull request (#1567)', () => {
  it.each([
    ['head', 'synchronize', { headSha: NEXT_HEAD }],
    ['base', 'edited', { base: 'main' }],
  ] as const)(
    'cancels the review when the %s moves, audited, and wakes the run',
    async (_n, action, change) => {
      await seedReview();
      await deliverPull(change, action);
      expect(await jobOf(REVIEW)).toEqual({
        state: 'cancelled',
        result: '{"reason":"review-target-moved"}',
        token_hash: null,
        lease_until: null,
      });
      const row = await env.DB.prepare(
        `SELECT actor_kind, details FROM audit_events WHERE kind = 'job.cancelled' AND target = ?1`,
      )
        .bind(REVIEW)
        .first<{ actor_kind: string; details: string }>();
      expect(row?.actor_kind).toBe('system');
      expect(JSON.parse(row?.details ?? '{}')).toEqual({
        slug: SLUG,
        kind: 'review',
        role: 'qa',
        state: 'queued',
        reason: 'review-target-moved',
      });
      const { results } = await env.DB.prepare(
        `SELECT id FROM jobs WHERE project_slug = ?1 AND kind = 'orchestrate' AND state = 'queued'`,
      )
        .bind(SLUG)
        .all();
      expect(results).toHaveLength(1);
    },
  );

  it('cancels a running review with its token and lease', async () => {
    await seedReview();
    const runner = '01M6YSNJ00000000000000MVX1';
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO runners (id, account_id, name, public_key_jwk, isolation, version, enrolled_at)
         VALUES (?1, ?2, 'mac', '{"kty":"OKP","crv":"Ed25519","x":"abc"}', 'user', '0.1.0', ?3)`,
      ).bind(runner, OWNER_ACCOUNT_ID, T0),
      env.DB.prepare(
        `UPDATE jobs SET state = 'running', runner_id = ?2, token_hash = ?3, lease_until = '2999-01-01T00:00:00.000Z'
         WHERE id = ?1`,
      ).bind(REVIEW, runner, 'a'.repeat(64)),
    ]);
    await deliverPull({ headSha: NEXT_HEAD }, 'synchronize');
    expect(await jobOf(REVIEW)).toMatchObject({ state: 'cancelled', token_hash: null, lease_until: null });
  });

  it('leaves the review of the same head and base, of another pull request, and one already ended', async () => {
    const other = '01M6YSNJ00000000000000MVQ2';
    const ended = '01M6YSNJ00000000000000MVQ3';
    await seedReview();
    await seedReview({ ...TARGET, pr: 13 }, other);
    await seedReview({ ...TARGET, head_sha: NEXT_HEAD }, ended);
    await env.DB.prepare(`UPDATE jobs SET state = 'finished', finished_at = ?2 WHERE id = ?1`)
      .bind(ended, T0)
      .run();
    await deliverPull({ title: 'New title' }, 'edited');
    expect(await jobOf(REVIEW)).toMatchObject({ state: 'queued' });
    expect(await jobOf(other)).toMatchObject({ state: 'queued' });
    expect(await jobOf(ended)).toMatchObject({ state: 'finished' });
  });

  it('cancels nothing in a review that is current again when the write runs', async () => {
    await seedReview();
    const before = await cancelAudits();
    expect(
      await new ReviewJobsRepo(env.DB).cancelMoved(SLUG, REVIEW, T0, audit('job.cancelled', REVIEW)),
    ).toBe(false);
    expect(await jobOf(REVIEW)).toMatchObject({ state: 'queued' });
    expect(await cancelAudits()).toBe(before);
  });
});
