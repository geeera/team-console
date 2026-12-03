import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID } from '@shared/contracts';
import { OrchestrationRepo, type NewAuditEvent } from '@worker/db';
import { issueCommentEvent } from '../testing/payloads';
import { deliver, resetDatabase, seedAccount, seedProject } from '../testing/webhook-kit';

// #1128: an owner's comment on GitHub wakes a console run that waits for the owner, as an answer in the console does.
// The wake itself (what it releases, the step it takes) is @worker/orchestration's; here, which comments reach it.

const SLUG = 'storify';
const OWNER_GITHUB_ID = 1001; // the id `payloads.ts` gives every comment author
const RUN = '01M6YSNJ00000000000000HKR1';
const T0 = '2026-12-03T10:00:00.000Z';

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

/** A run whose one step finished with `next` and took no step since. */
async function waitingRun(slug: string, next: string | null, accountId = OWNER_ACCOUNT_ID): Promise<void> {
  const stepId = '01M6YSNJ00000000000000HKS1';
  const outcome = await new OrchestrationRepo(env.DB).start(
    slug,
    RUN,
    {
      id: stepId,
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
    audit('job.dispatched', stepId, accountId),
  );
  expect(outcome).toBe('started');
  await env.DB.prepare(`UPDATE jobs SET state = 'finished', finished_at = ?2, result = ?3 WHERE id = ?1`)
    .bind(stepId, T0, JSON.stringify({ summary: 'step', metrics: next === null ? {} : { next } }))
    .run();
}

async function stepCount(slug: string): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM jobs WHERE project_slug = ?1 AND kind = 'orchestrate'`,
  )
    .bind(slug)
    .first<{ n: number }>();
  return row?.n ?? 0;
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

  it('answers the delivery as before when no run is on', async () => {
    await connectOwner();
    const { response } = await comment();
    expect(response.ok).toBe(true);
    expect(await stepCount(SLUG)).toBe(0);
  });
});
