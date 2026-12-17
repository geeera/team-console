import { env } from 'cloudflare:test';
import { DecisionLogRepo, ownWriteContentHash } from '@worker/db';
import { issueCommentEvent } from '../testing/payloads';
import { deliver, resetDatabase, seedAccount, seedProject } from '../testing/webhook-kit';

// #1327: an owner answer typed on GitHub lands in the decision log as it is written. Provenance comes from outside the
// comment's bytes (#1402): the owner's numeric id, the `created` delivery, the first command line an answer; a
// decision-form body never came from the console here (its own writes are dropped before), so it is refused.

const OWNER_GITHUB_ID = 1001; // the id `payloads.ts` gives every comment author
const T0 = '2026-12-11T09:00:00.000Z';
// The decision log never deletes, so projects (which it references) are never reset between cases: each takes its own.
let projectCounter = 0;

async function connectOwner(userId = OWNER_GITHUB_ID): Promise<void> {
  await env.DB.prepare('DELETE FROM owner_connections').run();
  await env.DB.prepare(
    `INSERT INTO owner_connections (environment, login, user_id, access_token_enc, refresh_token_enc,
       access_expires_at, refresh_expires_at, key_id, connected_at, updated_at)
     VALUES ('dev', 'geeera', ?1, 'x', 'x', 0, 0, 'k', ?2, ?2)`,
  )
    .bind(userId, T0)
    .run();
}

async function project(accountId?: string): Promise<{ slug: string; repo: string }> {
  projectCounter += 1;
  const slug = `log-${String(projectCounter)}`;
  const repo = `geeera/log-${String(projectCounter)}`;
  await seedProject(
    slug,
    repo,
    accountId === undefined ? {} : { accountId, installationId: 4700 + projectCounter },
  );
  return { slug, repo };
}

async function rowsOf(slug: string): Promise<number> {
  const row = await env.DB.prepare('SELECT count(*) AS n FROM decision_log WHERE project_slug = ?1')
    .bind(slug)
    .first<{ n: number }>();
  return row?.n ?? -1;
}

type CommentOptions = Parameters<typeof issueCommentEvent>[0];

async function comment(options: CommentOptions & { readonly repo: string }) {
  return deliver(issueCommentEvent(options), { event: 'issue_comment' });
}

const DECISION_BODY =
  '/approve — owner (2026-12-10, team console): «Как рекомендовано»\n\n' +
  '- Q1. Which storage do we use? → (a)\n  - (a) Cloudflare R2 — recommended\n  - (b) Self-hosted SeaweedFS\n\n' +
  `<!-- pt-owner-decision {"n":1,"rev":"${'b'.repeat(64)}","v":1} -->\n`;

beforeAll(async () => {
  await resetDatabase();
});

describe('the decision log captures an owner answer typed on GitHub (#1327)', () => {
  it('records a plain /approve by the owner id, with the issue facts and the comment time', async () => {
    await connectOwner();
    const { slug, repo } = await project();
    const { response, logs } = await comment({
      repo,
      commentId: 7_100_001,
      body: '/approve looks right, go ahead\n',
      title: 'Решение про хранилище',
      labels: ['owner:scope', 'needs:owner'],
      createdAt: '2026-12-11T08:59:00Z',
    });
    expect(response.ok).toBe(true);
    expect(await new DecisionLogRepo(env.DB).findByComment(slug, 7_100_001)).toMatchObject({
      source: 'github',
      itemNumber: 42,
      itemTitle: 'Решение про хранилище',
      form: 'plain',
      command: 'approve',
      text: 'looks right, go ahead',
      ownerSaid: '',
      categories: ['scope'],
      kind: 'scope',
      decidedByKind: 'owner',
      decidedBy: 'geeera',
      decidedByUserId: String(OWNER_GITHUB_ID),
      decidedAt: '2026-12-11T08:59:00.000Z',
      via: 'github',
      channel: null,
      commentUrl: `https://github.com/${repo}/issues/42#issuecomment-7100001`,
    });
    expect(
      logs.some(
        (line) => line['msg'] === 'decision log recorded' || line['message'] === 'decision log recorded',
      ),
    ).toBe(true);
  });

  it("records the hub's /reject head and a pasted answerComment in their forms", async () => {
    await connectOwner();
    const { slug, repo } = await project();
    await comment({
      repo,
      commentId: 7_200_001,
      body: '/reject — owner (2026-12-09, hub chat): «не сейчас» Recorded by the hub.\n',
    });
    await comment({
      repo,
      commentId: 7_200_002,
      number: 43,
      body: '/reject the scope is too wide\n\n_Answered by the owner in the team chat: «режем»_\n',
    });
    const repoLog = new DecisionLogRepo(env.DB);
    expect(await repoLog.findByComment(slug, 7_200_001)).toMatchObject({
      form: 'head-only',
      command: 'reject',
      ownerSaid: 'не сейчас',
      text: 'Recorded by the hub.',
      channel: 'hub chat',
    });
    expect(await repoLog.findByComment(slug, 7_200_002)).toMatchObject({
      form: 'legacy',
      command: 'reject',
      ownerSaid: 'режем',
      text: 'the scope is too wide',
      channel: 'team chat',
    });
  });

  it('records a redelivered comment once', async () => {
    await connectOwner();
    const { slug, repo } = await project();
    await comment({ repo, commentId: 7_300_001, body: '/approve\n' });
    const again = await comment({ repo, commentId: 7_300_001, body: '/approve\n' });
    expect(again.response.ok).toBe(true);
    expect(await rowsOf(slug)).toBe(1);
  });

  it.each<[string, () => Promise<void>, CommentOptions]>([
    ['another author, even one with the owner’s login', () => connectOwner(4242), {}],
    [
      'no owner connection in this environment',
      () =>
        env.DB.prepare('DELETE FROM owner_connections')
          .run()
          .then(() => undefined),
      {},
    ],
    ['an edited comment', () => connectOwner(), { action: 'edited' }],
    ['a quoted command', () => connectOwner(), { body: '> /approve looks right\n\nquoting the owner\n' }],
    ['a command in a code block', () => connectOwner(), { body: '```\n/approve\n```\n' }],
    ['a team note header', () => connectOwner(), { body: '**PM** — the owner answered:\n\n/approve\n' }],
    ['a command that is no answer', () => connectOwner(), { body: '/resume\n' }],
  ])('records nothing for %s', async (_, setup, options) => {
    await setup();
    const { slug, repo } = await project();
    const { response } = await comment({ body: '/approve looks right\n', ...options, repo });
    expect(response.ok).toBe(true);
    expect(await rowsOf(slug)).toBe(0);
  });

  it('refuses a decision-form body as a forgery candidate (#1402): never stored, logged by ids', async () => {
    await connectOwner();
    const { slug, repo } = await project();
    const { response, rawLogs } = await comment({ repo, commentId: 7_400_001, body: DECISION_BODY });
    expect(response.ok).toBe(true);
    expect(await rowsOf(slug)).toBe(0);
    const refusal = rawLogs.find((line) => line.includes('decision log refused'));
    expect(refusal).toContain('not-own-write');
    expect(refusal).not.toContain('Cloudflare R2');
  });

  it('never sees the console’s own decision comment: the own write is dropped first', async () => {
    await connectOwner();
    const { slug, repo } = await project();
    await env.DB.prepare(
      `INSERT INTO own_writes (comment_id, repo, issue_number, kind, body_hash, url, created_at, revision)
       VALUES (?1, ?2, 42, 'answer', ?3, 'https://github.com/x', ?4, ?5)`,
    )
      .bind(7_400_002, repo, await ownWriteContentHash(repo, 42, DECISION_BODY), T0, 'b'.repeat(64))
      .run();
    const { response } = await comment({ repo, commentId: 7_400_002, body: DECISION_BODY });
    await expect(response.json()).resolves.toMatchObject({ reason: 'own-write' });
    expect(await rowsOf(slug)).toBe(0);
  });

  it('records nothing on a pull request’s conversation', async () => {
    await connectOwner();
    const { slug, repo } = await project();
    const payload = issueCommentEvent({ repo, body: '/approve\n' });
    const withPull = { ...payload, issue: { ...(payload['issue'] as object), pull_request: { url: 'x' } } };
    await deliver(withPull, { event: 'issue_comment' });
    expect(await rowsOf(slug)).toBe(0);
  });

  it('records nothing on a project of another account (until T-4)', async () => {
    await connectOwner();
    const accountId = await seedAccount();
    const { slug, repo } = await project(accountId);
    await deliver(issueCommentEvent({ repo, body: '/approve\n', installationId: 4700 + projectCounter }), {
      event: 'issue_comment',
    });
    expect(await rowsOf(slug)).toBe(0);
  });
});

describe('an owner answer edited on GitHub after it was logged (#1445)', () => {
  async function marksOf(slug: string, commentId: number): Promise<string[]> {
    const { results } = await env.DB.prepare(
      `SELECT e.edited_at FROM decision_log_edits e JOIN decision_log d ON d.id = e.decision_id
       WHERE d.project_slug = ?1 AND d.comment_id = ?2 ORDER BY e.edited_at`,
    )
      .bind(slug, commentId)
      .all<{ edited_at: string }>();
    return results.map((row) => row.edited_at);
  }

  it('appends one marker per body edit, keeps the entry as first written, and never marks a redelivery twice', async () => {
    await connectOwner();
    const { slug, repo } = await project();
    await comment({
      repo,
      commentId: 7_500_001,
      body: '/approve first words\n',
      createdAt: '2026-12-11T08:00:00Z',
    });
    const first = await new DecisionLogRepo(env.DB).findByComment(slug, 7_500_001);
    const edit = {
      repo,
      commentId: 7_500_001,
      action: 'edited',
      body: '/reject other words\n',
      createdAt: '2026-12-11T08:00:00Z',
      updatedAt: '2026-12-11T09:30:00Z',
    } as const;
    const { logs } = await comment(edit);
    await comment(edit);
    expect(await marksOf(slug, 7_500_001)).toEqual(['2026-12-11T09:30:00.000Z']);
    expect(await new DecisionLogRepo(env.DB).findByComment(slug, 7_500_001)).toEqual(first);
    expect(await rowsOf(slug)).toBe(1);
    // Ids only: neither body reaches a log line.
    expect(JSON.stringify(logs)).not.toContain('other words');
  });

  it('marks an edit of the console’s own answer comment too, before the own write is dropped', async () => {
    await connectOwner();
    const { slug, repo } = await project();
    await comment({ repo, commentId: 7_500_002, body: '/approve\n', createdAt: '2026-12-11T08:00:00Z' });
    await env.DB.prepare(
      `INSERT INTO own_writes (comment_id, repo, issue_number, kind, body_hash, url, created_at)
       VALUES (?1, ?2, 42, 'answer', 'x', 'https://github.com/x', ?3)`,
    )
      .bind(7_500_002, repo, T0)
      .run();
    await comment({
      repo,
      commentId: 7_500_002,
      action: 'edited',
      body: '/approve, edited\n',
      createdAt: '2026-12-11T08:00:00Z',
      updatedAt: '2026-12-11T10:00:00Z',
    });
    expect(await marksOf(slug, 7_500_002)).toEqual(['2026-12-11T10:00:00.000Z']);
  });

  it('marks nothing for a comment the log does not hold, or an edit that did not change the body', async () => {
    await connectOwner();
    const { slug, repo } = await project();
    await comment({
      repo,
      commentId: 7_500_003,
      action: 'edited',
      body: 'just a note\n',
      updatedAt: '2026-12-11T10:00:00Z',
    });
    await comment({ repo, commentId: 7_500_004, body: '/approve\n', createdAt: '2026-12-11T08:00:00Z' });
    await comment({ repo, commentId: 7_500_004, action: 'edited', body: '/approve\n' });
    expect(await marksOf(slug, 7_500_003)).toEqual([]);
    expect(await marksOf(slug, 7_500_004)).toEqual([]);
  });
});
