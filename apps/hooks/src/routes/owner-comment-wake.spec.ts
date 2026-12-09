import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID } from '@shared/contracts';
import { OrchestrationRepo, ownWriteContentHash, type NewAuditEvent } from '@worker/db';
import { wakeOrchestration } from '@worker/orchestration';
import { issueCommentEvent } from '../testing/payloads';
import { deliver, resetDatabase, seedAccount, seedProject } from '../testing/webhook-kit';

// #1128: an owner's comment on GitHub wakes a console run that waits for the owner, as an answer in the console does.
// The wake itself (what it releases, the step it takes) is @worker/orchestration's; here, which comments reach it.

const SLUG = 'storify';
const OWNER_GITHUB_ID = 1001; // the id `payloads.ts` gives every comment author
const RUN = '01M6YSNJ00000000000000HKR1';
const T0 = '2026-12-03T10:00:00.000Z';
const STEP_ID = '01M6YSNJ00000000000000HKS1';

const audit = (kind: NewAuditEvent['kind'], target: string, accountId: string): NewAuditEvent => ({
  accountId,
  at: T0,
  actorKind: 'system',
  actor: 'spec',
  kind,
  target,
});

async function connectOwner(userId = OWNER_GITHUB_ID): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO owner_connections (environment, login, user_id, access_token_enc, refresh_token_enc,
       access_expires_at, refresh_expires_at, key_id, connected_at, updated_at)
     VALUES ('dev', 'geeera', ?1, 'x', 'x', 0, 0, 'k', ?2, ?2)`,
  )
    .bind(userId, T0)
    .run();
}

/** A run whose step 1 is still queued. */
async function startedRun(slug: string, accountId = OWNER_ACCOUNT_ID): Promise<void> {
  const outcome = await new OrchestrationRepo(env.DB).start(
    slug,
    RUN,
    {
      id: STEP_ID,
      accountId,
      projectSlug: slug,
      kind: 'orchestrate',
      role: 'orchestrator',
      payload: { items: [], run: RUN, step: 1 },
      priority: 1,
      requestedBy: 'system:orchestration',
      dedupeKey: `${slug}:orchestrator`,
      needsLocal: false,
      maxMinutes: 30,
      at: T0,
    },
    audit('orchestration.started', slug, accountId),
    audit('job.dispatched', STEP_ID, accountId),
  );
  expect(outcome).toBe('started');
}

/** A run whose one step finished with `next` and took no step since. */
async function waitingRun(slug: string, next: string | null, accountId = OWNER_ACCOUNT_ID): Promise<void> {
  await startedRun(slug, accountId);
  await env.DB.prepare(`UPDATE jobs SET state = 'finished', finished_at = ?2, result = ?3 WHERE id = ?1`)
    .bind(STEP_ID, T0, JSON.stringify({ summary: 'step', metrics: next === null ? {} : { next } }))
    .run();
}

/**
 * Ends the run's live step (queued at T0, claimed at `claimedAt`) with `next`, and wakes the run as the finish route
 * does. A runner-less step goes from queued to finished here: what matters to the wake is that it was live, and since
 * when.
 */
async function finishStep(next: string, claimedAt = T0): Promise<void> {
  await env.DB.prepare(
    `UPDATE jobs SET state = 'finished', claimed_at = ?2, finished_at = ?3, result = ?4 WHERE id = ?1`,
  )
    .bind(
      STEP_ID,
      claimedAt,
      new Date().toISOString(),
      JSON.stringify({ summary: 'step', metrics: { next } }),
    )
    .run();
  await wakeOrchestration(env.DB, SLUG, 'finish', new Date());
}

async function stepCount(slug: string): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM jobs WHERE project_slug = ?1 AND kind = 'orchestrate'`,
  )
    .bind(slug)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

async function ownerCommentedAt(slug: string): Promise<string | null> {
  const row = await env.DB.prepare('SELECT owner_commented_at AS at FROM team_state WHERE project_slug = ?1')
    .bind(slug)
    .first<{ at: string | null }>();
  return row?.at ?? null;
}

async function wakeCauses(slug: string): Promise<unknown[]> {
  const { results } = await env.DB.prepare(
    `SELECT json_extract(details, '$.cause') AS cause FROM audit_events
     WHERE kind = 'job.dispatched' AND json_extract(details, '$.slug') = ?1 AND actor = 'orchestration'`,
  )
    .bind(slug)
    .all<{ cause: unknown }>();
  return results.map((row) => row.cause);
}

const comment = (options: Parameters<typeof issueCommentEvent>[0] = {}) =>
  deliver(issueCommentEvent(options), { event: 'issue_comment' });

beforeEach(async () => {
  // The run's rows first: they reference the project `resetDatabase` deletes.
  await env.DB.batch([
    env.DB.prepare('DELETE FROM owner_connections'),
    env.DB.prepare('DELETE FROM job_events'),
    env.DB.prepare('DELETE FROM jobs'),
    env.DB.prepare('DELETE FROM team_state'),
  ]);
  await resetDatabase();
  await seedProject(SLUG, 'geeera/storify', { displayName: 'Storify' });
});

describe('an owner comment on GitHub (#1128)', () => {
  it('wakes a run waiting for the owner with exactly one step of cause answer', async () => {
    await connectOwner();
    await waitingRun(SLUG, 'owner');

    const { response } = await comment();
    expect(response.ok).toBe(true);
    expect(await stepCount(SLUG)).toBe(2);
    expect(await wakeCauses(SLUG)).toEqual(['answer']);
  });

  it('releases item-not-workable too, and never a broken step (next-missing)', async () => {
    await connectOwner();
    await waitingRun(SLUG, 'blocked');
    await comment();
    expect(await stepCount(SLUG)).toBe(2);

    await env.DB.batch([env.DB.prepare('DELETE FROM jobs'), env.DB.prepare('DELETE FROM team_state')]);
    await waitingRun(SLUG, null);
    await comment({ commentId: 9_000_002 });
    expect(await stepCount(SLUG)).toBe(1);
  });

  it.each<[string, () => Promise<void>, Parameters<typeof issueCommentEvent>[0]]>([
    ['another GitHub user, even one GitHub calls OWNER', () => connectOwner(4242), {}],
    ['no owner connection in this environment', async () => undefined, {}],
    ['an edited comment', () => connectOwner(), { action: 'edited' }],
  ])('takes no step for %s', async (_, setup, options) => {
    await setup();
    await waitingRun(SLUG, 'owner');
    const { response } = await comment(options);
    expect(response.ok).toBe(true);
    expect(await stepCount(SLUG)).toBe(1);
  });

  it('takes no step on a project of another account, whose owner the connection is not', async () => {
    await connectOwner();
    const accountId = await seedAccount();
    await env.DB.prepare('DELETE FROM team_state').run();
    await env.DB.prepare('DELETE FROM projects').run();
    await seedProject(SLUG, 'geeera/storify', { displayName: 'Storify', accountId, installationId: 4712 });
    await waitingRun(SLUG, 'owner', accountId);
    const { response } = await comment({ installationId: 4712 });
    // Routed to the project (not refused as another installation), and still no step.
    await expect(response.json()).resolves.not.toMatchObject({ reason: 'installation-mismatch' });
    expect(await stepCount(SLUG)).toBe(1);
  });

  // #1131: a comment while the step runs wakes nothing then; it is recorded, and counts when the step asks the owner.
  it('counts a comment written while the step ran as the answer that step then asks for', async () => {
    await connectOwner();
    await startedRun(SLUG);
    expect((await comment({ createdAt: '2026-12-03T10:00:30Z' })).response.ok).toBe(true);
    expect(await stepCount(SLUG), 'a live step: nothing to wake yet').toBe(1);

    await finishStep('owner');
    expect(await stepCount(SLUG)).toBe(2);
  });

  // #1211: a step waits in the queue before a runner claims it; an answer given then wakes nothing (the step is live)
  // and must still count when that step asks the owner.
  it('counts a comment written after the step was queued and before it was claimed', async () => {
    await connectOwner();
    await startedRun(SLUG);
    const commentedAt = '2026-12-03T10:01:00Z';
    await deliver(issueCommentEvent({ createdAt: commentedAt }), {
      event: 'issue_comment',
      now: () => new Date('2026-12-03T10:01:02.000Z'),
    });
    expect(await stepCount(SLUG), 'a queued step: nothing to wake yet').toBe(1);

    await finishStep('owner', '2026-12-03T10:02:00.000Z');
    expect(await stepCount(SLUG)).toBe(2);
  });

  // #1211: the comment's own `created_at` is when the owner answered; the receipt time moves with redeliveries.
  it('records when the comment was written, not when it arrived', async () => {
    await connectOwner();
    await startedRun(SLUG);
    await deliver(issueCommentEvent({ createdAt: '2026-12-03T10:01:00Z' }), {
      event: 'issue_comment',
      now: () => new Date('2026-12-03T11:30:00.000Z'),
    });
    expect(await ownerCommentedAt(SLUG)).toBe('2026-12-03T10:01:00.000Z');
  });

  it('does not count a comment written before the step was queued, however late it arrives', async () => {
    await connectOwner();
    await startedRun(SLUG);
    await deliver(issueCommentEvent({ createdAt: '2026-12-03T09:59:00Z' }), {
      event: 'issue_comment',
      now: () => new Date('2026-12-03T10:01:00.000Z'),
    });
    await finishStep('owner', '2026-12-03T10:02:00.000Z');
    expect(await stepCount(SLUG)).toBe(1);
  });

  it.each<[string, (comment: Record<string, unknown>) => void]>([
    ['has no created_at', (body) => delete body['created_at']],
    ['has an unreadable created_at', (body) => (body['created_at'] = 'yesterday')],
    ['says it was written after it arrived', (body) => (body['created_at'] = '2026-12-03T12:00:00Z')],
  ])('records the receipt time for a comment that %s', async (_, edit) => {
    await connectOwner();
    await startedRun(SLUG);
    const event = issueCommentEvent();
    edit(event['comment'] as Record<string, unknown>);
    await deliver(event, { event: 'issue_comment', now: () => new Date('2026-12-03T10:05:00.000Z') });
    expect(await ownerCommentedAt(SLUG)).toBe('2026-12-03T10:05:00.000Z');
  });

  it('leaves the run waiting when nobody answered while the step ran', async () => {
    await connectOwner();
    await startedRun(SLUG);
    await finishStep('owner');
    expect(await stepCount(SLUG)).toBe(1);
  });

  it("records nothing for a comment that is not the owner's", async () => {
    await connectOwner(4242);
    await startedRun(SLUG);
    await comment();
    await finishStep('owner');
    expect(await stepCount(SLUG)).toBe(1);
  });

  it('takes no step for a comment the console wrote and recorded with the owner token', async () => {
    await connectOwner();
    await waitingRun(SLUG, 'owner');
    await env.DB.prepare(
      `INSERT INTO own_writes (comment_id, repo, issue_number, kind, body_hash, url, created_at)
       VALUES (9000001, 'geeera/storify', 42, 'request', NULL, 'https://github.com/geeera/storify/issues/42#c', ?1)`,
    )
      .bind(T0)
      .run();
    const { response } = await comment();
    await expect(response.json()).resolves.toEqual({ status: 'ignored', reason: 'own-write' });
    expect(await stepCount(SLUG)).toBe(1);
  });

  // #1131: the console records its comment only after GitHub answered the POST, and the delivery can come first.
  // What the console holds before the POST (the claim on the comment's issue and body) already marks it as its own.
  it.each([
    [
      'exactly as posted',
      'Owner request: ship the onboarding first.',
      'Owner request: ship the onboarding first.',
    ],
    ['with the line ends GitHub may hand back', 'Paused.\n\nReason: travel', 'Paused.\r\n\r\nReason: travel'],
    ['with the trailing newline trimmed', 'Approved.\n\nGo ahead.\n', 'Approved.\n\nGo ahead.'],
  ])(
    'takes no step for a console comment whose delivery beats the record (%s)',
    async (_, posted, delivered) => {
      await connectOwner();
      await waitingRun(SLUG, 'owner');
      await env.DB.prepare('INSERT INTO own_write_claims (body_hash, expires_at) VALUES (?1, ?2)')
        .bind(await ownWriteContentHash('geeera/storify', 42, posted), Date.now() + 60_000)
        .run();

      const { response } = await comment({ body: delivered });
      await expect(response.json()).resolves.toEqual({ status: 'ignored', reason: 'own-write' });
      expect(await stepCount(SLUG)).toBe(1);
    },
  );

  it('still wakes on the owner comment when the console claim on it has expired, or is for another issue', async () => {
    await connectOwner();
    await waitingRun(SLUG, 'owner');
    await env.DB.batch([
      env.DB.prepare('INSERT INTO own_write_claims (body_hash, expires_at) VALUES (?1, ?2)').bind(
        await ownWriteContentHash('geeera/storify', 42, 'Looks good.'),
        Date.now() - 1,
      ),
      env.DB.prepare('INSERT INTO own_write_claims (body_hash, expires_at) VALUES (?1, ?2)').bind(
        await ownWriteContentHash('geeera/storify', 43, 'Looks good.'),
        Date.now() + 60_000,
      ),
    ]);
    await comment();
    expect(await stepCount(SLUG)).toBe(2);
  });

  it('answers the delivery as before when no run is on', async () => {
    await connectOwner();
    const { response } = await comment();
    expect(response.ok).toBe(true);
    expect(await stepCount(SLUG)).toBe(0);
  });
});
