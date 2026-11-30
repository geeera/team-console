import { env } from 'cloudflare:test';
import {
  CHAT_REPLIES_PER_JOB,
  OWNER_ACCOUNT_ID,
  OWNER_USER_ID,
  type AuditEventKind,
} from '@shared/contracts';
import type { NewAuditEvent } from '../accounts/audit.repo';
import { AT, seedGitHubProject } from '../../testing/tracker-kit';
import { ChatMessagesRepo, type NewOwnerMessage, type NewPmReply } from './chat-messages.repo';

const LEASE = '2026-11-04T11:00:00.000Z';
const repo = new ChatMessagesRepo(env.DB);

let counter = 0;
/** Time-ordered test ULIDs: the counter is the tail, so a later call sorts after an earlier one. */
const ulid = (tag: string): string => {
  counter += 1;
  return `01M6YSNJ00000000000${tag}${String(counter).padStart(5, '0')}`.slice(0, 26);
};

const auditOf = (kind: AuditEventKind, slug: string): NewAuditEvent => ({
  accountId: OWNER_ACCOUNT_ID,
  at: AT,
  actorKind: 'user',
  actor: OWNER_USER_ID,
  kind,
  target: slug,
  details: { slug },
});

async function auditCount(kind: AuditEventKind, slug: string): Promise<number> {
  const row = await env.DB.prepare(`SELECT count(*) AS n FROM audit_events WHERE kind = ?1 AND target = ?2`)
    .bind(kind, slug)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

let runnerId: string | null = null;
async function runner(): Promise<string> {
  if (runnerId === null) {
    runnerId = ulid('RN');
    await env.DB.prepare(
      `INSERT INTO runners (id, account_id, name, public_key_jwk, capabilities, isolation, allowed_projects, version, enrolled_at)
       VALUES (?1, ?2, 'r', ?3, '{"local":true,"maxConcurrency":1}', 'user', '[]', '0.1.0', ?4)`,
    )
      .bind(runnerId, OWNER_ACCOUNT_ID, JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'x'.repeat(43) }), AT)
      .run();
  }
  return runnerId;
}

/** A job row of the project in `state`; a live one carries the runner, lease and token the jobs CHECK asks for. */
async function job(slug: string, kind = 'chat', state = 'running'): Promise<string> {
  const id = ulid('JB');
  const live = state === 'claimed' || state === 'running';
  await env.DB.prepare(
    `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, runner_id, lease_until, token_hash, created_at)
     VALUES (?1, ?2, ?3, ?4, 'pm', 'owner', ?5, ?6, ?7, ?8, ?9)`,
  )
    .bind(
      id,
      OWNER_ACCOUNT_ID,
      slug,
      kind,
      state,
      live ? await runner() : null,
      live ? LEASE : null,
      live
        ? id
            .toLowerCase()
            .replace(/[^0-9a-f]/g, 'a')
            .padEnd(64, '0')
            .slice(0, 64)
        : null,
      AT,
    )
    .run();
  return id;
}

const ownerMessage = (slug: string, body = 'What is left?', clientKey = ulid('KY')): NewOwnerMessage => ({
  id: ulid('CM'),
  accountId: OWNER_ACCOUNT_ID,
  projectSlug: slug,
  authorUserId: OWNER_USER_ID,
  body,
  clientKey,
  at: AT,
});

const pmReply = (slug: string, jobId: string, n = 1, body = 'Two items left.'): NewPmReply => ({
  id: ulid('CM'),
  accountId: OWNER_ACCOUNT_ID,
  projectSlug: slug,
  jobId,
  body,
  clientKey: `${jobId}:${String(n)}`,
  at: AT,
});

describe('ChatMessagesRepo', () => {
  describe('insertOwner', () => {
    it('writes the message and its audit row', async () => {
      const slug = await seedGitHubProject();
      const outcome = await repo.insertOwner(ownerMessage(slug), auditOf('chat.sent', slug));
      expect(outcome.kind).toBe('inserted');
      expect(outcome.kind === 'inserted' && outcome.message).toMatchObject({
        projectSlug: slug,
        authorKind: 'owner',
        authorUserId: OWNER_USER_ID,
        jobId: null,
      });
      expect(await auditCount('chat.sent', slug)).toBe(1);
    });

    it('answers a repeated key with the same body with the first row and writes nothing', async () => {
      const slug = await seedGitHubProject();
      const first = ownerMessage(slug);
      await repo.insertOwner(first, auditOf('chat.sent', slug));
      const again = await repo.insertOwner({ ...first, id: ulid('CM') }, auditOf('chat.sent', slug));
      expect(again).toMatchObject({ kind: 'replayed', message: { id: first.id } });
      expect(await auditCount('chat.sent', slug)).toBe(1);
      expect((await repo.pageOf(slug)).messages).toHaveLength(1);
    });

    it('refuses a repeated key with another body', async () => {
      const slug = await seedGitHubProject();
      const first = ownerMessage(slug);
      await repo.insertOwner(first, auditOf('chat.sent', slug));
      expect(
        await repo.insertOwner({ ...first, id: ulid('CM'), body: 'else' }, auditOf('chat.sent', slug)),
      ).toEqual({
        kind: 'key-reused',
      });
    });

    it('lets two projects use the same key', async () => {
      const [a, b] = [await seedGitHubProject(), await seedGitHubProject()];
      const key = ulid('KY');
      expect((await repo.insertOwner(ownerMessage(a, 'hi', key), auditOf('chat.sent', a))).kind).toBe(
        'inserted',
      );
      expect((await repo.insertOwner(ownerMessage(b, 'hi', key), auditOf('chat.sent', b))).kind).toBe(
        'inserted',
      );
    });
  });

  describe('insertReply', () => {
    it('writes a reply of the live chat job', async () => {
      const slug = await seedGitHubProject();
      const jobId = await job(slug);
      const outcome = await repo.insertReply(pmReply(slug, jobId), auditOf('chat.replied', slug));
      expect(outcome).toMatchObject({
        kind: 'inserted',
        message: { authorKind: 'pm', jobId, authorUserId: null },
      });
      expect(await auditCount('chat.replied', slug)).toBe(1);
    });

    it.each([
      ['a finished chat job', 'chat', 'finished'],
      ['a queued chat job', 'chat', 'queued'],
      ['a running job of another kind', 'orchestrate', 'running'],
    ])('refuses %s', async (_name, kind, state) => {
      const slug = await seedGitHubProject();
      const jobId = await job(slug, kind, state);
      expect(await repo.insertReply(pmReply(slug, jobId), auditOf('chat.replied', slug))).toEqual({
        kind: 'job-not-live',
      });
      expect(await auditCount('chat.replied', slug)).toBe(0);
    });

    it("refuses another project's live chat job", async () => {
      const [mine, other] = [await seedGitHubProject(), await seedGitHubProject()];
      const jobId = await job(other);
      expect((await repo.insertReply(pmReply(mine, jobId), auditOf('chat.replied', mine))).kind).toBe(
        'job-not-live',
      );
    });

    it(`stops at ${String(CHAT_REPLIES_PER_JOB)} replies per job, judged inside the INSERT`, async () => {
      const slug = await seedGitHubProject();
      const jobId = await job(slug);
      for (let n = 1; n <= CHAT_REPLIES_PER_JOB; n += 1) {
        expect((await repo.insertReply(pmReply(slug, jobId, n), auditOf('chat.replied', slug))).kind).toBe(
          'inserted',
        );
      }
      const extra = pmReply(slug, jobId, CHAT_REPLIES_PER_JOB + 1);
      expect(await repo.insertReply(extra, auditOf('chat.replied', slug))).toEqual({ kind: 'reply-cap' });
      expect(await auditCount('chat.replied', slug)).toBe(CHAT_REPLIES_PER_JOB);
      // A replay of a stored reply is still answered past the cap.
      const replay = await repo.insertReply(
        { ...pmReply(slug, jobId, 1), body: 'Two items left.' },
        auditOf('chat.replied', slug),
      );
      expect(replay.kind).toBe('replayed');
    });

    it('does not let a job replay an owner key as its own reply', async () => {
      const slug = await seedGitHubProject();
      const owner = ownerMessage(slug, 'same text');
      await repo.insertOwner(owner, auditOf('chat.sent', slug));
      const jobId = await job(slug);
      const forged = { ...pmReply(slug, jobId, 1, 'same text'), clientKey: owner.clientKey };
      expect(await repo.insertReply(forged, auditOf('chat.replied', slug))).toEqual({ kind: 'key-reused' });
    });
  });

  describe('reads', () => {
    it('pages newest first with a cursor, and the tail oldest first', async () => {
      const slug = await seedGitHubProject();
      const ids: string[] = [];
      for (let n = 0; n < 5; n += 1) {
        const message = ownerMessage(slug, `m${String(n)}`);
        await repo.insertOwner(message, auditOf('chat.sent', slug));
        ids.push(message.id);
      }
      const first = await repo.pageOf(slug, { limit: 2 });
      expect(first.messages.map((m) => m.id)).toEqual([ids[4], ids[3]]);
      expect(first.nextCursor).toBe(ids[3]);
      const second = await repo.pageOf(slug, { before: first.nextCursor ?? '', limit: 2 });
      expect(second.messages.map((m) => m.id)).toEqual([ids[2], ids[1]]);
      const last = await repo.pageOf(slug, { before: second.nextCursor ?? '', limit: 2 });
      expect(last).toEqual({ messages: [expect.objectContaining({ id: ids[0] })], nextCursor: null });
      const tail = await repo.pageOf(slug, { after: ids[2] ?? '' });
      expect(tail.messages.map((m) => m.id)).toEqual([ids[3], ids[4]]);
      expect(await repo.latestIdOf(slug)).toBe(ids[4]);
    });

    it("never shows another project's messages", async () => {
      const [mine, other] = [await seedGitHubProject(), await seedGitHubProject()];
      await repo.insertOwner(ownerMessage(other), auditOf('chat.sent', other));
      expect(await repo.pageOf(mine)).toEqual({ messages: [], nextCursor: null });
      expect(await repo.pendingCountOf(mine)).toBe(0);
    });

    it('counts as unanswered only the owner messages after the last reply', async () => {
      const slug = await seedGitHubProject();
      const before = ownerMessage(slug, 'first');
      await repo.insertOwner(before, auditOf('chat.sent', slug));
      expect(await repo.unansweredOf(slug)).toEqual({
        messages: [expect.objectContaining({ id: before.id })],
        lastReplyId: null,
      });
      const jobId = await job(slug);
      const reply = pmReply(slug, jobId);
      await repo.insertReply(reply, auditOf('chat.replied', slug));
      expect(await repo.pendingCountOf(slug)).toBe(0);
      const after = ownerMessage(slug, 'second');
      await repo.insertOwner(after, auditOf('chat.sent', slug));
      expect(await repo.unansweredOf(slug)).toEqual({
        messages: [expect.objectContaining({ id: after.id })],
        lastReplyId: reply.id,
      });
      expect(await repo.pendingCountOf(slug)).toBe(1);
    });
  });

  // Migration 0053's guards, proven on the table itself.
  describe('schema', () => {
    async function stored(slug: string): Promise<string> {
      const message = ownerMessage(slug);
      await repo.insertOwner(message, auditOf('chat.sent', slug));
      return message.id;
    }

    it('admits the scrub marker in the body as the only update', async () => {
      const slug = await seedGitHubProject();
      const id = await stored(slug);
      await env.DB.prepare(`UPDATE chat_messages SET body = '[scrubbed]' WHERE id = ?1`).bind(id).run();
      const { results } = await env.DB.prepare('SELECT name FROM pragma_table_info(?1) ORDER BY name')
        .bind('chat_messages')
        .all<{ name: string }>();
      // A column added later fails here until its update rule is decided.
      expect(results.map((row) => row.name)).toEqual([
        'account_id',
        'author_kind',
        'author_user_id',
        'body',
        'client_key',
        'created_at',
        'id',
        'job_id',
        'project_slug',
      ]);
      for (const [column, value] of [
        ['body', 'rewritten'],
        ['author_kind', 'pm'],
        ['author_user_id', null],
        ['client_key', 'other-key-1'],
        ['created_at', '2030-01-01T00:00:00.000Z'],
      ] as const) {
        await expect(
          env.DB.prepare(`UPDATE chat_messages SET ${column} = ?2 WHERE id = ?1`).bind(id, value).run(),
        ).rejects.toThrow(/append-only/);
      }
    });

    it('refuses a replace through the id or the client key', async () => {
      const slug = await seedGitHubProject();
      const message = ownerMessage(slug);
      await repo.insertOwner(message, auditOf('chat.sent', slug));
      const replace = (id: string, key: string) =>
        env.DB.prepare(
          `INSERT OR REPLACE INTO chat_messages (id, account_id, project_slug, author_kind, body, client_key, created_at)
           VALUES (?1, ?2, ?3, 'owner', 'x', ?4, ?5)`,
        )
          .bind(id, OWNER_ACCOUNT_ID, slug, key, AT)
          .run();
      await expect(replace(message.id, ulid('KY'))).rejects.toThrow(/append-only/);
      await expect(replace(ulid('CM'), message.clientKey)).rejects.toThrow(/append-only/);
    });

    it("refuses a row whose account is not its project's", async () => {
      const slug = await seedGitHubProject();
      await expect(
        env.DB.prepare(
          `INSERT INTO chat_messages (id, account_id, project_slug, author_kind, body, created_at)
           VALUES (?1, '01M6YSNJ0000000000000OTHER', ?2, 'owner', 'x', ?3)`,
        )
          .bind(ulid('CM'), slug, AT)
          .run(),
      ).rejects.toThrow(/account/);
    });

    it.each([
      ['a pm row without a job', `'pm', NULL, NULL`],
      ['an owner row with a job', `'owner', NULL, 'job'`],
      ['a pm row with an author user', `'pm', '${OWNER_USER_ID}', 'job'`],
    ])('refuses %s', async (_name, values) => {
      const slug = await seedGitHubProject();
      await expect(
        env.DB.prepare(
          `INSERT INTO chat_messages (id, account_id, project_slug, author_kind, author_user_id, job_id, body, created_at)
           VALUES (?1, ?2, ?3, ${values}, 'x', ?4)`,
        )
          .bind(ulid('CM'), OWNER_ACCOUNT_ID, slug, AT)
          .run(),
      ).rejects.toThrow();
    });

    it.each([
      ['an empty body', ''],
      ['a body over 4000 characters', 'a'.repeat(4001)],
    ])('refuses %s', async (_name, body) => {
      const slug = await seedGitHubProject();
      await expect(
        env.DB.prepare(
          `INSERT INTO chat_messages (id, account_id, project_slug, author_kind, body, created_at)
           VALUES (?1, ?2, ?3, 'owner', ?4, ?5)`,
        )
          .bind(ulid('CM'), OWNER_ACCOUNT_ID, slug, body, AT)
          .run(),
      ).rejects.toThrow(/CHECK/);
    });
  });
});
