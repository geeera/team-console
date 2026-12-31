import { env } from 'cloudflare:test';
import {
  CHAT_ACTION_KINDS,
  OWNER_ACCOUNT_ID,
  OWNER_USER_ID,
  chatActionTierOf,
  type AuditEventKind,
} from '@shared/contracts';
import type { NewAuditEvent } from '../accounts/audit.repo';
import { AT, seedTrackerItem, seedTrackerProject } from '../../testing/tracker-kit';
import {
  ChatActionsRepo,
  chatActionRefusalOf,
  chatDecisionKeyOf,
  isChatCommandNotTaken,
  type NewChatAction,
  type NewChatCommand,
} from './chat-actions.repo';
import { OwnerDecisionsRepo, isDecisionOvertaken, type NewDecision } from '../tracker/owner-decisions.repo';
import type { TrackerActor } from '../tracker/item-events.repo';
import { TeamStateRepo } from '../jobs/team-state.repo';
import { ChatMessagesRepo } from './chat-messages.repo';

// #1553 (migration 0072): the schema half of the chat action rules. Every guard here is a trigger or an index, so a
// route that forgot a check still cannot write the row.

const LEASE = '2026-11-04T11:00:00.000Z';
const actions = new ChatActionsRepo(env.DB);
const messages = new ChatMessagesRepo(env.DB);

let counter = 0;
const ulid = (tag: string): string => {
  counter += 1;
  return `01M6YSNJ00000000000${tag}${String(counter).padStart(5, '0')}`.slice(0, 26);
};
const after = (minutes: number): string => new Date(Date.parse(AT) + minutes * 60_000).toISOString();

const audit = (kind: AuditEventKind, target: string): NewAuditEvent => ({
  accountId: OWNER_ACCOUNT_ID,
  at: AT,
  actorKind: 'job',
  actor: 'job',
  kind,
  target,
  details: { action: target },
});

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
      live ? 'a'.repeat(40) + String(counter).padStart(24, '0') : null,
      AT,
    )
    .run();
  return id;
}

async function ownerMessage(slug: string, at = AT, body = 'Заведи задачу'): Promise<string> {
  const id = ulid('CM');
  await env.DB.batch([
    messages.ownerStatement({
      id,
      accountId: OWNER_ACCOUNT_ID,
      projectSlug: slug,
      authorUserId: OWNER_USER_ID,
      body,
      clientKey: ulid('KY'),
      at,
    }),
  ]);
  return id;
}

async function reply(slug: string, jobId: string, at = AT): Promise<string> {
  const id = ulid('CM');
  await env.DB.batch([
    messages.receiptStatement({
      id,
      accountId: OWNER_ACCOUNT_ID,
      projectSlug: slug,
      jobId,
      body: 'Done.',
      at,
    }),
  ]);
  return id;
}

interface Turn {
  readonly slug: string;
  readonly jobId: string;
  readonly message: string;
}

async function turn(): Promise<Turn> {
  const { slug } = await seedTrackerProject();
  const jobId = await job(slug);
  return { slug, jobId, message: await ownerMessage(slug) };
}

async function action(t: Turn, overrides: Partial<NewChatAction> = {}): Promise<NewChatAction> {
  const at = overrides.at ?? after(1);
  return {
    id: ulid('CA'),
    accountId: OWNER_ACCOUNT_ID,
    projectSlug: t.slug,
    jobId: t.jobId,
    messageId: overrides.messageId ?? (await reply(t.slug, overrides.jobId ?? t.jobId, at)),
    authorisedByMessageId: t.message,
    kind: 'comment.note',
    target: { item: 1 },
    binding: { version: 1 },
    change: {},
    text: { body: 'A note' },
    matchedWord: null,
    state: 'proposed',
    resultItemNumber: null,
    clientKey: ulid('KY'),
    fromFiles: false,
    at,
    ...overrides,
  };
}

async function insert(row: NewChatAction): Promise<void> {
  await env.DB.batch(actions.insertStatements(row, [audit('chat.action-proposed', row.id)]));
}

async function refusalOf(write: Promise<unknown>): Promise<string | null> {
  try {
    await write;
    return null;
  } catch (error: unknown) {
    return chatActionRefusalOf(error) ?? (error instanceof Error ? error.message : 'unknown');
  }
}

describe('chat_actions (migration 0072)', () => {
  it('stores a proposal with its audit row and reads it back', async () => {
    const t = await turn();
    const row = await action(t);
    await insert(row);
    expect(await actions.find(t.slug, row.id)).toMatchObject({
      state: 'proposed',
      kind: 'comment.note',
      target: { item: 1 },
      text: { body: 'A note' },
      authorisedByMessageId: t.message,
      changedAt: row.at,
    });
    expect(await actions.find('another-project', row.id)).toBeNull();
  });

  describe('who authorises a row', () => {
    it(`refuses a message older than 30 minutes, with no exception`, async () => {
      const t = await turn();
      await insert(await action(t, { at: after(29.9) }));
      expect(await refusalOf(insert(await action(t, { at: after(30.01) })))).toBe('unauthorised');
    });

    it('refuses a pm row, a message of another project and a missing id', async () => {
      const t = await turn();
      const other = await turn();
      const pmRow = await reply(t.slug, t.jobId);
      for (const authorisedBy of [pmRow, other.message, ulid('CM')]) {
        expect(await refusalOf(insert(await action(t, { authorisedByMessageId: authorisedBy })))).toBe(
          'unauthorised',
        );
      }
    });

    it('refuses a job that is not a live chat job of the project', async () => {
      const t = await turn();
      for (const jobId of [await job(t.slug, 'orchestrate'), await job(t.slug, 'chat', 'finished')]) {
        const messageId = await reply(t.slug, t.jobId);
        // The receipt guard may fire first: the reply belongs to the live job, not to this one.
        expect(await refusalOf(insert(await action(t, { jobId, messageId })))).toMatch(
          /job-not-live|own message/,
        );
      }
    });

    it("refuses a row whose account is not its project's", async () => {
      const t = await turn();
      const row = await action(t, { accountId: '01M6YSNJ0000000000000THER1' });
      await expect(insert(row)).rejects.toThrow(/account/);
    });

    it('refuses a receipt that is not a reply of the same job', async () => {
      const t = await turn();
      expect(await refusalOf(insert(await action(t, { messageId: t.message })))).toMatch(/own message/);
    });
  });

  describe('the caps, inside the INSERT', () => {
    it('lets one message authorise 3 actions', async () => {
      const t = await turn();
      for (const item of [1, 2, 3]) {
        await insert(await action(t, { target: { item } }));
      }
      expect(await refusalOf(insert(await action(t, { target: { item: 4 } })))).toBe('message-cap');
    });

    it('lets one job write 5 actions', async () => {
      const t = await turn();
      const second = await ownerMessage(t.slug, after(0.5));
      for (const [authorisedBy, item] of [
        [t.message, 1],
        [t.message, 2],
        [t.message, 3],
        [second, 4],
        [second, 5],
      ] as const) {
        await insert(await action(t, { authorisedByMessageId: authorisedBy, target: { item } }));
      }
      const third = await ownerMessage(t.slug, after(0.6));
      expect(
        await refusalOf(insert(await action(t, { authorisedByMessageId: third, target: { item: 6 } }))),
      ).toBe('job-cap');
    });

    it('holds under concurrent inserts', async () => {
      const t = await turn();
      const rows = await Promise.all([1, 2, 3, 4, 5].map(async (item) => action(t, { target: { item } })));
      const outcomes = await Promise.all(rows.map(async (row) => refusalOf(insert(row))));
      expect(outcomes.filter((outcome) => outcome === null)).toHaveLength(3);
      expect(outcomes.filter((outcome) => outcome === 'message-cap')).toHaveLength(2);
    });
  });

  describe('how a row starts', () => {
    it('never inserts an owner-only kind executed', async () => {
      const t = await turn();
      const row = await action(t, { state: 'executed', matchedWord: 'заведи' });
      expect(await refusalOf(insert(row))).toMatch(/starts as a proposal/);
    });

    it('runs an edit at once only on an item without the owner’s approval', async () => {
      const t = await turn();
      await seedTrackerItem(t.slug, 1, { status: 'proposed' });
      await seedTrackerItem(t.slug, 2, { status: 'approved' });
      const edit = {
        kind: 'item.edit',
        state: 'executed',
        matchedWord: 'исправь',
        text: { title: 'T' },
      } as const;
      await insert(await action(t, { ...edit, target: { item: 1 } }));
      expect(await refusalOf(insert(await action(t, { ...edit, target: { item: 2 } })))).toMatch(
        /starts as a proposal/,
      );
    });

    it('needs the matched word for a Tier-A run, and a made item for a create', async () => {
      const t = await turn();
      const create = { kind: 'item.create', target: {}, binding: {}, state: 'executed' } as const;
      expect(await refusalOf(insert(await action(t, { ...create, resultItemNumber: 1 })))).toMatch(
        /starts as a proposal/,
      );
      expect(await refusalOf(insert(await action(t, { ...create, matchedWord: 'заведи' })))).toMatch(
        /starts as a proposal/,
      );
    });

    it('admits a row without a job only in the owner-command shape (D-c)', async () => {
      const t = await turn();
      const raw = (state: string, confirmedBy: string | null, messageId: string) =>
        env.DB.prepare(
          `INSERT INTO chat_actions (id, account_id, project_slug, job_id, message_id, authorised_by_message_id, kind,
             target, binding, change, state, confirmed_by_message_id, created_at, ended_at, changed_at)
           VALUES (?1, ?2, ?3, NULL, ?4, ?5, 'comment.note', '{"item":1}', '{}', '{}', ?6, ?7, ?8,
             CASE WHEN ?6 = 'proposed' THEN NULL ELSE ?8 END, ?8)`,
        )
          .bind(ulid('CA'), OWNER_ACCOUNT_ID, t.slug, messageId, t.message, state, confirmedBy, after(1))
          .run();
      await expect(raw('proposed', null, t.message)).rejects.toThrow(/starts as a proposal/);
      await expect(raw('executed', null, t.message)).rejects.toThrow(/starts as a proposal/);
      const pm = await reply(t.slug, t.jobId);
      await expect(raw('executed', t.message, pm)).rejects.toThrow();
      await raw('executed', t.message, t.message);
      // The command's message must be an owner row of the project.
      const pmAuthorised = env.DB.prepare(
        `INSERT INTO chat_actions (id, account_id, project_slug, job_id, message_id, authorised_by_message_id, kind,
           target, binding, change, state, confirmed_by_message_id, created_at, ended_at, changed_at)
         VALUES (?1, ?2, ?3, NULL, ?4, ?4, 'comment.note', '{"item":1}', '{}', '{}', 'executed', ?4, ?5, ?5, ?5)`,
      )
        .bind(ulid('CA'), OWNER_ACCOUNT_ID, t.slug, pm, after(1))
        .run();
      await expect(pmAuthorised).rejects.toThrow(/recent owner message/);
    });

    it('keeps the mark of attached files: only a proposal carries it, it never changes and no message confirms it', async () => {
      const t = await turn();
      const create = { kind: 'item.create', target: {}, binding: {}, matchedWord: 'заведи' } as const;
      await expect(
        insert(await action(t, { ...create, state: 'executed', resultItemNumber: 1, fromFiles: true })),
      ).rejects.toThrow(/from files starts as a proposal/);
      const row = await action(t, { fromFiles: true });
      await insert(row);
      expect((await actions.find(t.slug, row.id))?.fromFiles).toBe(true);
      const update = (set: string) =>
        env.DB.prepare(`UPDATE chat_actions SET ${set} WHERE id = ?1`).bind(row.id).run();
      await expect(update('from_files = 0')).rejects.toThrow(/moves forward only/);
      await expect(
        update(
          `state = 'executed', confirmed_by_message_id = authorised_by_message_id, confirmed_at = created_at,
           ended_at = created_at`,
        ),
      ).rejects.toThrow(/moves forward only/);
      expect((await actions.find(t.slug, row.id))?.state).toBe('proposed');
    });

    it('refuses a replace through the id or the client key', async () => {
      const t = await turn();
      const row = await action(t);
      await insert(row);
      expect(await refusalOf(insert({ ...(await action(t, { target: { item: 2 } })), id: row.id }))).toBe(
        'replaced',
      );
      expect(
        await refusalOf(insert({ ...(await action(t, { target: { item: 3 } })), clientKey: row.clientKey })),
      ).toBe('replaced');
    });

    it('keeps one open proposal per kind and target', async () => {
      const t = await turn();
      await insert(await action(t));
      expect(await refusalOf(insert(await action(t)))).toBe('open-conflict');
    });
  });

  describe('transitions', () => {
    async function proposal(t: Turn, kind = 'comment.note'): Promise<NewChatAction> {
      const row = await action(t, { kind });
      await insert(row);
      return row;
    }

    const execute = (
      row: NewChatAction,
      overrides: Partial<Parameters<ChatActionsRepo['executeStatement']>[0]>,
    ) =>
      env.DB.batch([
        actions.executeStatement({
          id: row.id,
          projectSlug: row.projectSlug,
          at: after(5),
          expiredAtOrBefore: after(-25),
          confirmedByMessageId: null,
          confirmedByUserId: OWNER_USER_ID,
          resultItemNumber: null,
          itemVersion: null,
          requireMessageId: null,
          ...overrides,
        }),
      ]);

    it('runs an open proposal once, and never again', async () => {
      const t = await turn();
      const row = await proposal(t);
      await execute(row, {});
      expect(await actions.find(t.slug, row.id)).toMatchObject({
        state: 'executed',
        confirmedByUserId: OWNER_USER_ID,
      });
      expect(await refusalOf(execute(row, {}))).toBe('state');
    });

    it('refuses an expired proposal, a moved item and a confirming message this request did not write', async () => {
      const t = await turn();
      await seedTrackerItem(t.slug, 1);
      const row = await proposal(t);
      expect(await refusalOf(execute(row, { expiredAtOrBefore: after(1) }))).toBe('state');
      expect(
        await refusalOf(execute(row, { itemVersion: { projectSlug: t.slug, number: 1, version: 2 } })),
      ).toBe('state');
      expect(await refusalOf(execute(row, { requireMessageId: ulid('CM') }))).toBe('state');
      expect((await actions.find(t.slug, row.id))?.state).toBe('proposed');
      await execute(row, { itemVersion: { projectSlug: t.slug, number: 1, version: 1 } });
      expect((await actions.find(t.slug, row.id))?.state).toBe('executed');
    });

    it('needs a confirmer, an owner message later than the proposal', async () => {
      const t = await turn();
      const row = await proposal(t);
      expect(await refusalOf(execute(row, { confirmedByUserId: null }))).toBe('state');
      expect(
        await refusalOf(execute(row, { confirmedByUserId: null, confirmedByMessageId: t.message })),
      ).toBe('state');
      const later = await ownerMessage(t.slug, after(2), 'да');
      await execute(row, { confirmedByUserId: null, confirmedByMessageId: later });
      expect((await actions.find(t.slug, row.id))?.confirmedByMessageId).toBe(later);
    });

    it('takes a tap alone for an action from files, though the owner’s later word would confirm any other (#1555)', async () => {
      const t = await turn();
      const row = await action(t, { kind: 'comment.note', fromFiles: true });
      await insert(row);
      const later = await ownerMessage(t.slug, after(2), 'да');
      await expect(execute(row, { confirmedByUserId: null, confirmedByMessageId: later })).rejects.toThrow(
        /moves forward only/,
      );
      expect((await actions.find(t.slug, row.id))?.state).toBe('proposed');
      await execute(row, {});
      expect((await actions.find(t.slug, row.id))?.state).toBe('executed');
    });

    it('never lets a word or a tap confirm a console-confirm-only kind (D-d)', async () => {
      const t = await turn();
      await env.DB.prepare(`INSERT OR IGNORE INTO chat_action_kinds (kind) VALUES ('test.console')`).run();
      const row = await proposal(t, 'test.console');
      const later = await ownerMessage(t.slug, after(2), 'да');
      expect(await refusalOf(execute(row, { confirmedByUserId: null, confirmedByMessageId: later }))).toBe(
        'state',
      );
      expect(await refusalOf(execute(row, { confirmedByUserId: OWNER_USER_ID }))).toBe('state');
      expect((await actions.find(t.slug, row.id))?.state).toBe('proposed');
      expect(await actions.tierOf('test.console')).toBe('console');
    });

    it('takes a tap from an owner of the account alone', async () => {
      const row = await proposal(await turn());
      expect(await refusalOf(execute(row, { confirmedByUserId: ulid('UX') }))).toBe('state');
    });

    it.each([
      ['item.edit', '{}'],
      ['item.edit', '{"Item":1}'],
      ['item.plan', '{"item":"1"}'],
      ['comment.note', '{"item":1,"also":2}'],
      ['item.create', '{"item":1}'],
    ])('refuses a %s whose target is %s', async (kind, target) => {
      const t = await turn();
      const row = await action(t);
      // Raw SQL: the repo writes a target in one canonical form only.
      await expect(
        env.DB.prepare(
          `INSERT INTO chat_actions (id, account_id, project_slug, job_id, message_id, authorised_by_message_id, kind,
             target, binding, change, state, client_key, created_at, changed_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, '{"version":1}', '{}', 'proposed', ?9, ?10, ?10)`,
        )
          .bind(
            row.id,
            row.accountId,
            t.slug,
            t.jobId,
            row.messageId,
            t.message,
            kind,
            target,
            row.clientKey,
            row.at,
          )
          .run(),
      ).rejects.toThrow(/CHECK/);
    });

    it('moves forward only and keeps the row’s identity', async () => {
      const t = await turn();
      const row = await proposal(t);
      await env.DB.batch(
        actions.endStatements(t.slug, row.id, 'dismissed', after(3), audit('chat.action-dismissed', row.id)),
      );
      for (const set of [
        `state = 'proposed', ended_at = NULL`,
        `state = 'executed'`,
        `kind = 'item.edit'`,
        `target = '{"item":9}'`,
        `authorised_by_message_id = message_id`,
        `text = '{"body":"rewritten"}'`,
      ]) {
        await expect(
          env.DB.prepare(`UPDATE chat_actions SET ${set} WHERE id = ?1`).bind(row.id).run(),
        ).rejects.toThrow(/forward only|CHECK/);
      }
      // A second end changes nothing and writes no audit row.
      await env.DB.batch(
        actions.endStatements(t.slug, row.id, 'stale', after(4), audit('chat.action-stale', row.id)),
      );
      expect(await actions.find(t.slug, row.id)).toMatchObject({ state: 'dismissed', changedAt: after(3) });
      const audits = await env.DB.prepare(
        `SELECT count(*) AS n FROM audit_events WHERE target = ?1 AND kind = 'chat.action-stale'`,
      )
        .bind(row.id)
        .first<{ n: number }>();
      expect(audits?.n).toBe(0);
    });

    it('admits the scrub of the text as the only other update', async () => {
      const t = await turn();
      const row = await action(t, {
        kind: 'item.create',
        target: {},
        binding: {},
        text: { title: 'T', body: 'secret' },
      });
      await insert(row);
      await env.DB.batch([actions.scrubTextStatement(t.slug, row.id)]);
      expect((await actions.find(t.slug, row.id))?.text).toEqual({ title: '[scrubbed]', body: '[scrubbed]' });
      await expect(
        env.DB.prepare(`UPDATE chat_actions SET text = '{"title":"[scrubbed]"}' WHERE id = ?1`)
          .bind(row.id)
          .run(),
      ).rejects.toThrow(/forward only/);
    });

    it('decides every column: a column added later fails here until its update rule is decided', async () => {
      const { results } = await env.DB.prepare('SELECT name FROM pragma_table_info(?1) ORDER BY name')
        .bind('chat_actions')
        .all<{ name: string }>();
      expect(results.map((r) => r.name)).toEqual([
        'account_id',
        'authorised_by_message_id',
        'binding',
        'change',
        'changed_at',
        'client_key',
        'confirmed_at',
        'confirmed_by_message_id',
        'confirmed_by_user_id',
        'created_at',
        'decision_id',
        'ended_at',
        // 0087: never (`keeps the mark of attached files` above).
        'from_files',
        'id',
        'job_id',
        'kind',
        // 0077: set once, as a `team.resume` row runs (`the owner’s command row` below).
        'lifted_pause',
        'lifted_while_account_stopped',
        'matched_word',
        'message_id',
        'project_slug',
        'result_item_number',
        'state',
        'target',
        'text',
      ]);
    });
  });

  describe('reads', () => {
    it('pages changes since an instant and finds the cards of messages', async () => {
      const t = await turn();
      const first = await action(t, { at: after(1) });
      const second = await action(t, { at: after(2), target: { item: 2 } });
      await insert(first);
      await insert(second);
      expect((await actions.changedSince(t.slug, after(2), 10)).map((r) => r.id)).toEqual([second.id]);
      expect((await actions.carriedBy(t.slug, [first.messageId])).map((r) => r.id)).toEqual([first.id]);
      expect(await actions.latestChangeOf(t.slug)).toBe(after(2));
      expect(await actions.countsOf(t.message, t.jobId)).toEqual({ message: 2, job: 2 });
    });
  });

  // #1553 slice 3: the owner's command word writes a job-less row in the batch of its effect, proven by the effect.
  describe('the owner’s command row', () => {
    const pauseAt = after(2);
    const command = (
      slug: string,
      messageId: string,
      overrides: Partial<NewChatCommand> = {},
    ): NewChatCommand => ({
      id: ulid('CA'),
      accountId: OWNER_ACCOUNT_ID,
      projectSlug: slug,
      messageId,
      kind: 'team.pause',
      binding: { pausedAt: null },
      matchedWord: 'пауза',
      confirmedByUserId: OWNER_USER_ID,
      at: pauseAt,
      proof: { kind: 'team-paused', at: pauseAt, by: 'owner' },
      ...overrides,
    });
    /** The resume as the team-state repo writes it: the write, then its audit row only when it changed a row. */
    const auditedResume = (slug: string): D1PreparedStatement[] => [
      env.DB.prepare(
        `UPDATE team_state SET paused_at = NULL, paused_by = NULL, updated_at = ?2 WHERE project_slug = ?1`,
      ).bind(slug, pauseAt),
      env.DB.prepare(
        `INSERT INTO audit_events (account_id, at, actor_kind, actor, kind, target, details)
         SELECT ?1, ?2, 'user', 'owner', 'team.resumed', ?3, '{}' WHERE changes() = 1`,
      ).bind(OWNER_ACCOUNT_ID, pauseAt, slug),
    ];
    const pause = (slug: string, by = 'owner'): D1PreparedStatement =>
      env.DB.prepare(
        `INSERT INTO team_state (project_slug, paused_at, paused_by, updated_at) VALUES (?1, ?2, ?3, ?2)
         ON CONFLICT (project_slug) DO UPDATE SET paused_at = ?2, paused_by = ?3, updated_at = ?2`,
      ).bind(slug, pauseAt, by);

    it('is written executed, carried and confirmed by the message, once the effect took', async () => {
      const { slug } = await seedTrackerProject();
      const message = await ownerMessage(slug, pauseAt, 'пауза');
      const row = command(slug, message);
      await env.DB.batch([
        pause(slug),
        ...actions.commandStatements(row, [audit('chat.action-executed', row.id)]),
      ]);
      expect(await actions.find(slug, row.id)).toMatchObject({
        state: 'executed',
        jobId: null,
        messageId: message,
        authorisedByMessageId: message,
        confirmedByMessageId: message,
        matchedWord: 'пауза',
      });
      expect(await actions.findConfirmedBy(slug, message)).toMatchObject({ id: row.id });
    });

    it('refuses the whole batch, the effect included, when the effect is another request’s', async () => {
      const { slug } = await seedTrackerProject();
      const message = await ownerMessage(slug, pauseAt, 'пауза');
      const row = command(slug, message);
      const failure = await env.DB.batch([
        pause(slug, 'someone-else'),
        ...actions.commandStatements(row, []),
      ]).catch((error: unknown) => error);
      expect(isChatCommandNotTaken(failure)).toBe(true);
      expect(await actions.find(slug, row.id)).toBeNull();
      const state = await env.DB.prepare('SELECT paused_at FROM team_state WHERE project_slug = ?')
        .bind(slug)
        .first<{ paused_at: string | null }>();
      expect(state?.paused_at ?? null).toBeNull();
    });

    it('refuses a message that is not the owner’s of this project', async () => {
      const { slug } = await seedTrackerProject();
      const other = await seedTrackerProject();
      const message = await ownerMessage(other.slug, pauseAt, 'пауза');
      const failure = await env.DB.batch([
        pause(slug),
        ...actions.commandStatements(command(slug, message), []),
      ]).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
    });

    it.each([
      ['run-started', { kind: 'run-started', stepId: '01M6YSNJ000000000000NOJOB1' }],
      ['run-stopping', { kind: 'run-stopping', runId: '01M6YSNJ000000000000NORUN1', at: AT }],
      ['team-resumed', { kind: 'team-resumed', at: AT }],
    ] as const)('needs its own %s effect', async (_name, proof) => {
      const { slug } = await seedTrackerProject();
      const message = await ownerMessage(slug, pauseAt, 'старт');
      const failure = await env.DB.batch(
        actions.commandStatements(command(slug, message, { proof }), []),
      ).catch((error: unknown) => error);
      expect(isChatCommandNotTaken(failure)).toBe(true);
    });

    it('ties the receipt to its own write: of two pauses at the same instant, one runs', async () => {
      const { slug } = await seedTrackerProject();
      const team = new TeamStateRepo(env.DB);
      const attempt = async (): Promise<unknown> => {
        const message = await ownerMessage(slug, pauseAt, 'пауза');
        const row = command(slug, message);
        return team
          .pause(slug, 'owner', pauseAt, audit('team.paused', slug), {
            before: [],
            after: actions.commandStatements(row, [audit('chat.action-executed', row.id)]),
          })
          .catch((error: unknown) => error);
      };
      expect(await attempt()).toBe(true);
      expect(isChatCommandNotTaken(await attempt())).toBe(true);
      const counts = await env.DB.prepare(
        `SELECT (SELECT count(*) FROM chat_actions WHERE project_slug = ?1 AND state = 'executed') AS receipts,
                (SELECT count(*) FROM audit_events WHERE target = ?1 AND kind = 'team.paused') AS pauses`,
      )
        .bind(slug)
        .first<{ receipts: number; pauses: number }>();
      expect(counts).toEqual({ receipts: 1, pauses: 1 });
    });

    it('lifts only the pause a chat resume judged, and never a budget pause, in the write itself', async () => {
      const { slug } = await seedTrackerProject();
      const team = new TeamStateRepo(env.DB);
      const resumeAudit = audit('team.resumed', slug);
      await env.DB.batch([pause(slug, 'system:failure-streak')]);
      // Another pause than the one judged: nothing is lifted.
      expect(
        await team.resume(slug, after(3), resumeAudit, undefined, { pausedAt: AT, pausedBy: 'owner' }),
      ).toBe(false);
      expect(
        await team.resume(slug, after(3), resumeAudit, undefined, { pausedAt: pauseAt, pausedBy: 'owner' }),
      ).toBe(false);
      expect((await team.get(slug)).pausedBy).toBe('system:failure-streak');
      await env.DB.batch([pause(slug, 'system:budget')]);
      expect(
        await team.resume(slug, after(3), resumeAudit, undefined, {
          pausedAt: pauseAt,
          pausedBy: 'system:budget',
        }),
      ).toBe(false);
      await env.DB.batch([pause(slug, 'owner')]);
      expect(
        await team.resume(slug, after(3), resumeAudit, undefined, { pausedAt: pauseAt, pausedBy: 'owner' }),
      ).toBe(true);
      expect((await team.get(slug)).pausedAt).toBeNull();
    });

    it('stores what a resume lifted with its receipt, and only there', async () => {
      const { slug } = await seedTrackerProject();
      const message = await ownerMessage(slug, pauseAt, 'продолжай');
      const row = command(slug, message, {
        kind: 'team.resume',
        binding: { pausedAt: pauseAt },
        matchedWord: 'продолжай',
        proof: { kind: 'team-resumed', at: pauseAt },
        lifted: { pause: 'failure-streak', accountStopped: true },
      });
      await env.DB.batch([
        pause(slug, 'system:failure-streak'),
        ...auditedResume(slug),
        ...actions.commandStatements(row, []),
      ]);
      expect(await actions.find(slug, row.id)).toMatchObject({
        state: 'executed',
        liftedPause: 'failure-streak',
        liftedWhileAccountStopped: true,
      });
      // Never on a pause, and never moved afterwards.
      const pauseMessage = await ownerMessage(slug, pauseAt, 'пауза');
      const onPause = await env.DB.batch([
        pause(slug),
        ...actions.commandStatements(
          command(slug, pauseMessage, { lifted: { pause: 'owner', accountStopped: false } }),
          [],
        ),
      ]).catch((error: unknown) => error);
      expect(onPause).toBeInstanceOf(Error);
      const moved = await env.DB.prepare(`UPDATE chat_actions SET lifted_pause = 'owner' WHERE id = ?1`)
        .bind(row.id)
        .run()
        .catch((error: unknown) => error);
      expect(chatActionRefusalOf(moved)).toBe('state');
    });

    it('confirms a proposed run card only with its effect', async () => {
      const t = await turn();
      const row = await action(t, {
        kind: 'team.pause',
        target: {},
        binding: { pausedAt: null },
        text: null,
      });
      await insert(row);
      const execution = {
        id: row.id,
        projectSlug: t.slug,
        at: after(2),
        expiredAtOrBefore: '2000-01-01T00:00:00.000Z',
        confirmedByMessageId: null,
        confirmedByUserId: OWNER_USER_ID,
        resultItemNumber: null,
        itemVersion: null,
        requireMessageId: null,
        proof: { kind: 'team-paused', at: pauseAt, by: 'owner' },
      } as const;
      const failure = await env.DB.batch([actions.executeStatement(execution)]).catch(
        (error: unknown) => error,
      );
      expect(chatActionRefusalOf(failure)).toBe('state');
      await env.DB.batch([pause(t.slug), actions.executeStatement(execution)]);
      expect(await actions.find(t.slug, row.id)).toMatchObject({ state: 'executed' });
    });
  });

  describe('decision cards (0082)', () => {
    const ACTOR = { kind: 'owner', name: 'owner', jobId: null } as const;
    const decisions = new OwnerDecisionsRepo(env.DB);
    const PLAIN = { version: 1, askId: null, revision: null, extras: 'x' };

    interface Seeded {
      readonly t: Turn;
      readonly item: { readonly id: number; readonly number: number };
      readonly row: NewChatAction;
    }

    async function seeded(overrides: Partial<NewChatAction> = {}): Promise<Seeded> {
      const t = await turn();
      const item = { id: await seedTrackerItem(t.slug, 1), number: 1 };
      const row = await action(t, {
        kind: 'decision.reject',
        target: { item: item.number },
        binding: PLAIN,
        text: null,
        ...overrides,
      });
      return { t, item, row };
    }

    const decide = (
      s: Seeded,
      overrides: Partial<NewDecision> = {},
      at = after(2),
      actor: TrackerActor = ACTOR,
    ): D1PreparedStatement[] =>
      decisions.createStatements(
        s.t.slug,
        s.item.id,
        {
          command: 'reject',
          text: 'No',
          askId: null,
          reversesCommentId: null,
          via: 'web',
          idempotencyKey: chatDecisionKeyOf(s.row.id),
          ...overrides,
        },
        actor,
        at,
      );

    const execute = async (s: Seeded, at = after(2)): Promise<D1PreparedStatement> =>
      actions.executeStatement({
        id: s.row.id,
        projectSlug: s.t.slug,
        at,
        expiredAtOrBefore: '2000-01-01T00:00:00.000Z',
        confirmedByMessageId: null,
        confirmedByUserId: OWNER_USER_ID,
        resultItemNumber: null,
        itemVersion: null,
        requireMessageId: null,
        decision: { itemId: s.item.id, extras: await actions.itemExtrasOf(s.item.id) },
      });

    const failureOf = (write: Promise<unknown>): Promise<unknown> => write.catch((error: unknown) => error);

    it.each<[string, Partial<NewChatAction>]>([
      ['run', { state: 'executed', matchedWord: 'одобряю' }],
      ['without a job', { jobId: null as unknown as string }],
      ['with text', { text: { body: 'agreed' } }],
      ['without an item', { target: {} }],
      ['without a version', { binding: { askId: null, revision: null, extras: 'x' } }],
      ['without its digest', { binding: { version: 1, askId: null, revision: null } }],
      ['as a plain reject', { binding: { ...PLAIN, plain: true } }],
      [
        'as a plain approve of a question',
        { kind: 'decision.approve', binding: { ...PLAIN, askId: 4, plain: true } },
      ],
    ])('never starts %s', async (_name, overrides) => {
      const s = await seeded(overrides);
      expect(await failureOf(insert(s.row))).toBeInstanceOf(Error);
      expect(await actions.find(s.t.slug, s.row.id)).toBeNull();
    });

    it('ends executed only with the decision it made, once', async () => {
      const s = await seeded();
      await insert(s.row);
      expect(chatActionRefusalOf(await failureOf(env.DB.batch([await execute(s)])))).toBe('state');
      await env.DB.batch([...decide(s), await execute(s)]);
      expect(await actions.find(s.t.slug, s.row.id)).toMatchObject({ state: 'executed' });
      const [decision] = await decisions.list(s.item.id, 0, 10);
      expect(decision).toMatchObject({ command: 'reject', chatMessageId: s.t.message });
      const plan = await env.DB.prepare(
        `EXPLAIN QUERY PLAN SELECT authorised_by_message_id FROM chat_actions WHERE decision_id = 1`,
      ).all<{ detail: string }>();
      expect(plan.results.map((step) => step.detail).join()).toContain('chat_actions_decision');
    });

    it.each<[string, Partial<NewDecision>, string, TrackerActor]>([
      ['another command', { command: 'approve' }, after(2), ACTOR],
      ['a decision given by push', { via: 'push' }, after(2), ACTOR],
      ['another moment', {}, after(1.5), ACTOR],
      ['a job’s decision', {}, after(2), { kind: 'job', name: 'pm', jobId: 'job-1' }],
    ])('never names %s', async (_name, overrides, at, actor) => {
      const s = await seeded();
      await insert(s.row);
      const failure = await failureOf(env.DB.batch([...decide(s, overrides, at, actor), await execute(s)]));
      expect(chatActionRefusalOf(failure)).toBe('state');
      expect(await decisions.list(s.item.id, 0, 10)).toEqual([]);
    });

    it('never names another item’s decision, another card’s, or any on another kind', async () => {
      const s = await seeded();
      await insert(s.row);
      const other = { id: await seedTrackerItem(s.t.slug, 2), number: 2 };
      const elsewhere = { ...s, item: other };
      expect(
        chatActionRefusalOf(await failureOf(env.DB.batch([...decide(elsewhere), await execute(s)]))),
      ).toBe('state');
      await env.DB.batch([...decide(s), await execute(s)]);
      const decision = (await decisions.list(s.item.id, 0, 10))[0];
      const second = await action(s.t, {
        kind: 'decision.reject',
        target: { item: s.item.number },
        binding: PLAIN,
        text: null,
      });
      await insert(second);
      const note = await action(s.t, { target: { item: s.item.number } });
      await insert(note);
      for (const id of [second.id, note.id]) {
        const failure = await failureOf(
          env.DB.prepare(
            `UPDATE chat_actions SET state = 'executed', decision_id = ?2, confirmed_by_user_id = ?3,
               confirmed_at = ?4, ended_at = ?4, changed_at = ?4 WHERE id = ?1`,
          )
            .bind(id, decision?.id, OWNER_USER_ID, after(2))
            .run(),
        );
        expect(chatActionRefusalOf(failure)).toBe('state');
      }
    });

    it('ends a plain approve without a decision, and only with its item approved', async () => {
      const s = await seeded({ kind: 'decision.approve', binding: { ...PLAIN, plain: true } });
      await insert(s.row);
      expect(chatActionRefusalOf(await failureOf(env.DB.batch([await execute(s)])))).toBe('state');
      await env.DB.batch([
        env.DB.prepare(`UPDATE items SET status = 'approved', approved_at = ?2 WHERE id = ?1`).bind(
          s.item.id,
          after(2),
        ),
        await execute(s),
      ]);
      expect((await actions.find(s.t.slug, s.row.id))?.state).toBe('executed');
    });

    it('keeps an option card’s choices whole in the column’s bound', async () => {
      const choices = Array.from({ length: 20 }, (_, index) => ({ number: index + 1, letter: 'h' }));
      const s = await seeded({
        kind: 'decision.approve',
        binding: { ...PLAIN, version: 999_999, askId: 999_999, revision: 'f'.repeat(64) },
        change: { choices },
      });
      await insert(s.row);
      expect((await actions.find(s.t.slug, s.row.id))?.change).toEqual({ choices });
    });

    it('refuses a decision on an item that moved or was decided since it was judged', async () => {
      const s = await seeded();
      const version =
        (
          await env.DB.prepare('SELECT version FROM items WHERE id = ?1')
            .bind(s.item.id)
            .first<{ version: number }>()
        )?.version ?? 0;
      const judged = { itemVersion: version, newestDecisionId: null };
      const moved = await failureOf(
        env.DB.batch(decide(s, { idempotencyKey: 'a', expects: { ...judged, itemVersion: version + 1 } })),
      );
      expect(isDecisionOvertaken(moved)).toBe(true);
      await env.DB.batch(decide(s, { idempotencyKey: 'b', expects: judged }));
      const second = await failureOf(env.DB.batch(decide(s, { idempotencyKey: 'c', expects: judged })));
      expect(isDecisionOvertaken(second)).toBe(true);
      expect(await decisions.list(s.item.id, 0, 10)).toHaveLength(1);
      expect(await decisions.newestIdOf(s.t.slug, s.item.id)).toBe(
        (await decisions.list(s.item.id, 0, 10))[0]?.id,
      );
    });

    it('counts open cards and knows an item the chat made', async () => {
      const s = await seeded();
      await insert(s.row);
      expect(await actions.openDecisionCount(s.t.slug, AT)).toBe(1);
      expect(await actions.openDecisionCount(s.t.slug, after(1))).toBe(0);
      expect(await actions.isChatMadeItem(s.t.slug, s.item.number)).toBe(false);
    });
  });

  it('mirrors the kinds and tiers of @shared/contracts', async () => {
    const { results } = await env.DB.prepare(
      `SELECT kind, tier FROM chat_action_kinds WHERE kind NOT LIKE 'test.%' ORDER BY kind`,
    ).all<{ kind: string; tier: string }>();
    expect(results).toEqual(
      [...CHAT_ACTION_KINDS].sort().map((kind) => ({ kind, tier: chatActionTierOf(kind) })),
    );
    expect(results).toContainEqual({ kind: 'run.start', tier: 'owner' });
  });
});
