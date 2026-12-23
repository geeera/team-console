import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID, OWNER_USER_ID, type OwnerDecisionRecord } from '@shared/contracts';
import {
  entryOfPlainAnswer,
  entryOfRecord,
  entryOfTrackerDecision,
  ftsQueryOf,
  type DecisionLogEntry,
  type GitHubDecisionContext,
} from '@worker/decision-log';
import {
  AT,
  OWNER_ACTOR,
  seedGitHubProject,
  seedTrackerItem,
  seedTrackerProject,
} from '../../testing/tracker-kit';
import { OwnerDecisionsRepo } from '../tracker/owner-decisions.repo';
import { DECISION_LOG_EDIT_MARKERS_MAX, DecisionLogRepo } from './decision-log.repo';

const log = (): DecisionLogRepo => new DecisionLogRepo(env.DB);
const REVISION = 'a'.repeat(64);
const OTHER_ACCOUNT = '01M6YSNJ0000000000001327A1';
const OWNER = { kind: 'owner', login: 'acme-owner', userId: '4242' } as const;

function context(slug: string, commentId: number, labels: readonly string[] = []): GitHubDecisionContext {
  return {
    accountId: OWNER_ACCOUNT_ID,
    projectSlug: slug,
    comment: {
      id: commentId,
      url: `https://github.com/acme/${slug}/issues/7#issuecomment-${String(commentId)}`,
      createdAt: AT,
    },
    issue: {
      number: 7,
      title: 'Решение про хранилище',
      url: `https://github.com/acme/${slug}/issues/7`,
      labels,
    },
    decidedBy: OWNER,
  };
}

function plain(
  slug: string,
  commentId: number,
  overrides: Partial<{ revision: string | null }> = {},
): DecisionLogEntry {
  return entryOfPlainAnswer(
    { command: 'approve', text: '', ownerSaid: 'Берём R2', via: 'web', revision: overrides.revision ?? null },
    context(slug, commentId, ['owner:scope']),
  );
}

const RECORD: OwnerDecisionRecord = {
  command: 'approve',
  questions: [
    {
      number: 1,
      text: 'Which storage do we use?',
      options: [
        { letter: 'a', text: 'Cloudflare R2' },
        { letter: 'b', text: 'Self-hosted SeaweedFS' },
      ],
      recommended: 'a',
      chosen: 'b',
    },
  ],
  ownerSaid: 'Давайте сначала без облака',
  categories: ['money', 'scope'],
  via: 'push',
  revision: REVISION,
  decidedAt: AT,
  item: { slug: 'x', number: 7, key: null, url: null },
};

async function count(sql: string, ...binds: unknown[]): Promise<number> {
  return (
    (
      await env.DB.prepare(sql)
        .bind(...binds)
        .first<{ n: number }>()
    )?.n ?? -1
  );
}

async function matches(query: string): Promise<number[]> {
  const fts = ftsQueryOf(query);
  if (fts.kind !== 'match') {
    throw new Error(`no match query for ${query}`);
  }
  const { results } = await env.DB.prepare(
    'SELECT rowid AS id FROM decision_log_fts WHERE decision_log_fts MATCH ?1 ORDER BY rowid',
  )
    .bind(fts.query)
    .all<{ id: number }>();
  return results.map((row) => row.id);
}

describe('DecisionLogRepo.appendStatements', () => {
  it('appends the entry, its index row and its import_map row in one batch', async () => {
    const slug = await seedGitHubProject();
    expect(
      await log().append(entryOfRecord(RECORD, context(slug, 9001, ['owner:scope', 'owner:money'])), AT),
    ).toBe('appended');
    const stored = await log().findByComment(slug, 9001);
    expect(stored).toMatchObject({
      accountId: OWNER_ACCOUNT_ID,
      source: 'github',
      ownerDecisionId: null,
      commentId: 9001,
      itemNumber: 7,
      itemTitle: 'Решение про хранилище',
      form: 'decision',
      command: 'approve',
      ownerSaid: 'Давайте сначала без облака',
      questions: RECORD.questions,
      revision: REVISION,
      categories: ['money', 'scope'],
      kind: 'money',
      decidedByKind: 'owner',
      decidedBy: 'acme-owner',
      decidedByUserId: '4242',
      decidedAt: AT,
      via: 'push',
      channel: 'team console',
      epicNumber: null,
    });
    expect(await count('SELECT count(*) AS n FROM decision_log_fts WHERE rowid = ?1', stored?.id)).toBe(1);
    expect(
      await env.DB.prepare(
        `SELECT target_table, target_id FROM import_map WHERE project_slug = ?1 AND source_kind = 'comment' AND source_id = '9001'`,
      )
        .bind(slug)
        .first(),
    ).toEqual({ target_table: 'decision_log', target_id: String(stored?.id) });
  });

  it('finds both word forms through D1 FTS5: Russian by the stemmer, English by porter', async () => {
    const slug = await seedGitHubProject();
    await log().append(plain(slug, 9101), AT);
    const russian = (await log().findByComment(slug, 9101))?.id;
    const english = entryOfPlainAnswer(
      { command: 'reject', text: 'Storage decided elsewhere', ownerSaid: 'no', via: 'web', revision: null },
      {
        ...context(slug, 9102),
        issue: { ...context(slug, 9102).issue, number: 8, title: 'Approve the release plan' },
      },
    );
    await log().append(english, AT);
    const englishId = (await log().findByComment(slug, 9102))?.id;
    expect(await matches('решения')).toContain(russian);
    expect(await matches('хранилища')).toContain(russian);
    expect(await matches('хранилища')).not.toContain(englishId);
    expect(await matches('storages')).toContain(englishId);
    expect(await matches('decide')).toContain(englishId);
    expect(await matches('approved')).toContain(englishId);
    const both = await matches('решение storage');
    expect(both).not.toContain(russian);
    expect(both).not.toContain(englishId);
  });

  it('refuses a second entry for the comment as a duplicate, writing nothing', async () => {
    const slug = await seedGitHubProject();
    expect(await log().append(plain(slug, 9201), AT)).toBe('appended');
    expect(await log().append(plain(slug, 9201), AT)).toBe('duplicate');
    expect(await count('SELECT count(*) AS n FROM decision_log WHERE project_slug = ?1', slug)).toBe(1);
  });

  it('keeps the first decision per revision (#1402): a second comment for it is a duplicate-revision', async () => {
    const slug = await seedGitHubProject();
    expect(await log().append(plain(slug, 9301, { revision: REVISION }), AT)).toBe('appended');
    expect(await log().append(plain(slug, 9302, { revision: REVISION }), AT)).toBe('duplicate-revision');
    expect(await log().findByComment(slug, 9302)).toBeNull();
    expect(
      await count(
        `SELECT count(*) AS n FROM import_map WHERE project_slug = ?1 AND source_id = '9302'`,
        slug,
      ),
    ).toBe(0);
  });

  it('stores decided_at as one fixed-width UTC instant, so GitHub and tracker times sort together', async () => {
    const slug = await seedGitHubProject();
    const at = (commentId: number, createdAt: string): DecisionLogEntry => {
      const base = context(slug, commentId, ['owner:scope']);
      return entryOfPlainAnswer(
        { command: 'approve', text: '', ownerSaid: 'Берём R2', via: 'web', revision: null },
        { ...base, comment: { ...base.comment, createdAt } },
      );
    };
    // GitHub's whole second, the console's milliseconds, an offset: `…00Z` would sort after `…00.500Z` as text.
    await log().append(at(9401, '2026-11-04T10:00:00Z'), AT);
    await log().append(at(9402, '2026-11-04T10:00:00.500Z'), AT);
    await log().append(at(9403, '2026-11-04T12:00:00.000+02:00'), AT);
    const { results } = await env.DB.prepare(
      'SELECT comment_id, decided_at FROM decision_log WHERE project_slug = ?1 ORDER BY decided_at DESC, id DESC',
    )
      .bind(slug)
      .all<{ comment_id: number; decided_at: string }>();
    expect(results).toEqual([
      { comment_id: 9402, decided_at: '2026-11-04T10:00:00.500Z' },
      { comment_id: 9403, decided_at: '2026-11-04T10:00:00.000Z' },
      { comment_id: 9401, decided_at: '2026-11-04T10:00:00.000Z' },
    ]);
    await expect(log().append(at(9404, 'yesterday'), AT)).rejects.toThrow(/decided_at/);
    // #1445: an instant without a zone would be read as the Worker's local time: refused, never guessed.
    await expect(log().append(at(9405, '2026-11-04T10:00:00'), AT)).rejects.toThrow(/decided_at/);
    await expect(log().append(at(9406, '2026-11-04T10:00:00.000'), AT)).rejects.toThrow(/decided_at/);
  });

  it('refuses, in the schema (0069), a decided_at that is not the fixed-width UTC shape', async () => {
    const slug = await seedGitHubProject();
    const insert = (commentId: number, decidedAt: string) =>
      env.DB.prepare(
        `INSERT INTO decision_log (account_id, project_slug, source, comment_id, item_number, form, command,
           decided_by_kind, decided_by, decided_at, via, search_text, recorded_at)
         VALUES (?1, ?2, 'github', ?3, 7, 'plain', 'approve', 'owner', 'acme-owner', ?4, 'github', '', ?5)`,
      )
        .bind(OWNER_ACCOUNT_ID, slug, commentId, decidedAt, AT)
        .run();
    for (const [index, shape] of [
      '2026-11-04T10:00:00Z',
      '2026-11-04T10:00:00.5Z',
      '2026-11-04 10:00:00',
    ].entries()) {
      await expect(insert(9410 + index, shape)).rejects.toThrow(/UTC instant with milliseconds/);
    }
    await insert(9419, '2026-11-04T10:00:00.000Z');
    // The backfill's expression: GitHub's whole second and an offset come out in the stored shape, the stored shape
    // unchanged (so the migration's WHERE leaves it alone).
    const row = await env.DB.prepare(
      `SELECT strftime('%Y-%m-%dT%H:%M:%fZ', '2026-11-04T10:00:00Z') AS github,
         strftime('%Y-%m-%dT%H:%M:%fZ', '2026-11-04T12:00:00.250+02:00') AS offset,
         strftime('%Y-%m-%dT%H:%M:%fZ', '2026-11-04T10:00:00.500Z') AS stored`,
    ).first<{ github: string; offset: string; stored: string }>();
    expect(row).toEqual({
      github: '2026-11-04T10:00:00.000Z',
      offset: '2026-11-04T10:00:00.250Z',
      stored: '2026-11-04T10:00:00.500Z',
    });
  });

  it('appends a tracker entry in the batch of its owner_decisions row', async () => {
    const { slug, keyPrefix } = await seedTrackerProject();
    const itemId = await seedTrackerItem(slug, 3);
    const decisions = new OwnerDecisionsRepo(env.DB);
    const entry = entryOfTrackerDecision(
      {
        command: 'reject',
        text: 'Not this sprint',
        questions: null,
        revision: null,
        decidedAt: AT,
        via: 'web',
      },
      {
        accountId: OWNER_ACCOUNT_ID,
        projectSlug: slug,
        ownerDecision: { newestOfItem: itemId },
        item: { number: 3, key: `${keyPrefix}-3`, title: 'Item 3' },
        epicNumber: 1,
        categories: ['design'],
        decidedBy: { kind: 'owner', login: 'owner', userId: OWNER_USER_ID },
      },
    );
    await env.DB.batch([
      ...decisions.createStatements(
        slug,
        itemId,
        {
          command: 'reject',
          text: 'Not this sprint',
          askId: null,
          reversesCommentId: null,
          via: 'web',
          idempotencyKey: `k-${slug}`,
        },
        OWNER_ACTOR,
        AT,
      ),
      ...log().appendStatements(entry, AT),
    ]);
    const decision = await decisions.findByKey(itemId, `k-${slug}`);
    expect(await log().findByOwnerDecision(decision?.id ?? 0)).toMatchObject({
      source: 'tracker',
      commentId: null,
      itemKey: `${keyPrefix}-3`,
      form: 'tracker',
      command: 'reject',
      text: 'Not this sprint',
      kind: 'design',
      epicNumber: 1,
    });
    expect(await count(`SELECT count(*) AS n FROM import_map WHERE project_slug = ?1`, slug)).toBe(0);
    expect(await log().unloggedTrackerDecisions(50)).toEqual(
      expect.not.arrayContaining([expect.objectContaining({ id: decision?.id })]),
    );
  });

  it('lists tracker decisions written without an entry for the backfill, never an imported one', async () => {
    const { slug } = await seedTrackerProject();
    const itemId = await seedTrackerItem(slug, 4);
    const decisions = new OwnerDecisionsRepo(env.DB);
    await env.DB.batch(
      decisions.createStatements(
        slug,
        itemId,
        {
          command: 'approve',
          text: 'ok',
          askId: null,
          reversesCommentId: null,
          via: 'push',
          idempotencyKey: `b-${slug}`,
        },
        OWNER_ACTOR,
        AT,
      ),
    );
    const id = (await decisions.findByKey(itemId, `b-${slug}`))?.id;
    const unlogged = await log().unloggedTrackerDecisions(500);
    expect(unlogged.find((row) => row.id === id)).toMatchObject({
      projectSlug: slug,
      accountId: OWNER_ACCOUNT_ID,
      itemNumber: 4,
      itemTitle: 'Item 4',
      command: 'approve',
      text: 'ok',
      via: 'push',
      parentNumber: null,
    });
  });
});

describe('decision_log is append-only and never deleted (#1327, #1332)', () => {
  async function seeded(): Promise<{ slug: string; id: number }> {
    const slug = await seedGitHubProject();
    await log().append(plain(slug, 9401), AT);
    return { slug, id: (await log().findByComment(slug, 9401))?.id ?? 0 };
  }

  it('refuses an UPDATE of any recorded column', async () => {
    const { id } = await seeded();
    for (const assignment of [
      "owner_said = 'edited'",
      "kind = 'scope'",
      "search_text = ''",
      "decided_at = '2020-01-01'",
    ]) {
      await expect(
        env.DB.prepare(`UPDATE decision_log SET ${assignment} WHERE id = ?1`).bind(id).run(),
      ).rejects.toThrow(/append-only/);
    }
  });

  it('refuses a DELETE: no retention ever trims the log', async () => {
    const { id } = await seeded();
    await expect(env.DB.prepare('DELETE FROM decision_log WHERE id = ?1').bind(id).run()).rejects.toThrow(
      /never deleted/,
    );
    expect(await count('SELECT count(*) AS n FROM decision_log WHERE id = ?1', id)).toBe(1);
  });

  it('sets the epic once, then refuses another change', async () => {
    const { id } = await seeded();
    await env.DB.prepare('UPDATE decision_log SET epic_number = 12, epic_checked_at = ?2 WHERE id = ?1')
      .bind(id, AT)
      .run();
    expect((await log().find(id))?.epicNumber).toBe(12);
    for (const assignment of ['epic_number = 13', 'epic_number = NULL', "epic_checked_at = '2027-01-01'"]) {
      await expect(
        env.DB.prepare(`UPDATE decision_log SET ${assignment} WHERE id = ?1`).bind(id).run(),
      ).rejects.toThrow(/append-only/);
    }
    expect(await log().find(id)).toMatchObject({ epicNumber: 12 });
  });

  // Security follow-up on #1417: the epic is one state change, never a number rewritten while unchecked.
  it('never stores or rewrites an epic number while it is unchecked', async () => {
    const { id } = await seeded();
    await expect(
      env.DB.prepare('UPDATE decision_log SET epic_number = 12 WHERE id = ?1').bind(id).run(),
    ).rejects.toThrow(/append-only|CHECK/);
    await expect(
      env.DB.prepare(
        'UPDATE decision_log SET epic_number = 12, epic_checked_at = ?2, owner_said = ?3 WHERE id = ?1',
      )
        .bind(id, AT, 'edited')
        .run(),
    ).rejects.toThrow(/append-only/);
    expect(
      await count(
        'SELECT count(*) AS n FROM decision_log WHERE id = ?1 AND epic_number IS NULL AND epic_checked_at IS NULL',
        id,
      ),
    ).toBe(1);
  });

  // Security follow-up on #1417: `UPDATE … SET rowid` and every REPLACE path would otherwise move or drop a row
  // without the UPDATE OF / DELETE triggers seeing it.
  it('refuses a rowid move and every REPLACE of a recorded row', async () => {
    const { slug, id } = await seeded();
    const before = await log().find(id);
    await expect(
      env.DB.prepare('UPDATE decision_log SET rowid = rowid + 100000 WHERE id = ?1').bind(id).run(),
    ).rejects.toThrow(/append-only/);
    await expect(
      env.DB.prepare('UPDATE decision_log SET id = id + 100000 WHERE id = ?1').bind(id).run(),
    ).rejects.toThrow(/append-only/);
    const replace = (verb: string, rowId: number | null, commentId: number, revision: string | null) =>
      env.DB.prepare(
        `${verb} INTO decision_log (id, account_id, project_slug, source, comment_id, item_number, form, command,
           revision, decided_by_kind, decided_by, decided_at, via, search_text, recorded_at)
         VALUES (?1, ?2, ?3, 'github', ?4, 7, 'plain', 'reject', ?5, 'owner', 'forged', ?6, 'github', '', ?6)`,
      )
        .bind(rowId, OWNER_ACCOUNT_ID, slug, commentId, revision, AT)
        .run();
    await expect(replace('INSERT OR REPLACE', id, 9999, null)).rejects.toThrow(/append-only/);
    await expect(replace('REPLACE', id, 9999, null)).rejects.toThrow(/append-only/);
    await expect(replace('INSERT OR REPLACE', null, 9401, null)).rejects.toThrow(
      /already holds this comment/,
    );
    expect(await log().find(id)).toEqual(before);
    expect(await count('SELECT count(*) AS n FROM decision_log WHERE project_slug = ?1', slug)).toBe(1);
    expect(await count("SELECT count(*) AS n FROM decision_log WHERE decided_by = 'forged'")).toBe(0);
  });

  it('refuses a REPLACE over the first decision of a revision or an owner decision', async () => {
    const slug = await seedGitHubProject();
    await log().append(plain(slug, 9411, { revision: REVISION }), AT);
    const first = await log().findByComment(slug, 9411);
    await expect(
      env.DB.prepare(
        `INSERT OR REPLACE INTO decision_log (account_id, project_slug, source, comment_id, item_number, form, command,
           revision, decided_by_kind, decided_by, decided_at, via, search_text, recorded_at)
         VALUES (?1, ?2, 'github', 9412, 7, 'plain', 'reject', ?3, 'owner', 'forged', ?4, 'github', '', ?4)`,
      )
        .bind(OWNER_ACCOUNT_ID, slug, REVISION, AT)
        .run(),
    ).rejects.toThrow(/already holds a decision on this revision/);
    expect(await log().findByComment(slug, 9411)).toEqual(first);

    const { slug: trackerSlug } = await seedTrackerProject();
    const itemId = await seedTrackerItem(trackerSlug, 5);
    const decisions = new OwnerDecisionsRepo(env.DB);
    await env.DB.batch(
      decisions.createStatements(
        trackerSlug,
        itemId,
        {
          command: 'approve',
          text: '',
          askId: null,
          reversesCommentId: null,
          via: 'web',
          idempotencyKey: `r-${trackerSlug}`,
        },
        OWNER_ACTOR,
        AT,
      ),
    );
    const decisionId = (await decisions.findByKey(itemId, `r-${trackerSlug}`))?.id ?? 0;
    await env.DB.prepare(
      `INSERT INTO decision_log (account_id, project_slug, source, owner_decision_id, item_number, form, command,
         decided_by_kind, decided_by, decided_at, via, search_text, recorded_at)
       VALUES (?1, ?2, 'tracker', ?3, 5, 'tracker', 'approve', 'owner', 'owner', ?4, 'web', '', ?4)`,
    )
      .bind(OWNER_ACCOUNT_ID, trackerSlug, decisionId, AT)
      .run();
    await expect(
      env.DB.prepare(
        `INSERT OR REPLACE INTO decision_log (account_id, project_slug, source, owner_decision_id, item_number, form,
           command, decided_by_kind, decided_by, decided_at, via, search_text, recorded_at)
         VALUES (?1, ?2, 'tracker', ?3, 5, 'tracker', 'reject', 'owner', 'forged', ?4, 'web', '', ?4)`,
      )
        .bind(OWNER_ACCOUNT_ID, trackerSlug, decisionId, AT)
        .run(),
    ).rejects.toThrow(/already holds this owner decision/);
    expect(await log().findByOwnerDecision(decisionId)).toMatchObject({
      command: 'approve',
      decidedBy: 'owner',
    });
  });

  it('refuses a tracker row without its owner decision, a GitHub row without its comment and a tracker import', async () => {
    const slug = await seedGitHubProject();
    const insert = (source: string, ownerDecision: number | null, comment: number | null, via: string) =>
      env.DB.prepare(
        `INSERT INTO decision_log (account_id, project_slug, source, owner_decision_id, comment_id, item_number, form,
           command, decided_by_kind, decided_by, decided_at, via, search_text, recorded_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 1, 'plain', 'approve', 'owner', 'o', ?6, ?7, '', ?6)`,
      )
        .bind(OWNER_ACCOUNT_ID, slug, source, ownerDecision, comment, AT, via)
        .run();
    await expect(insert('tracker', null, null, 'web')).rejects.toThrow(/CHECK/);
    await expect(insert('github', null, null, 'github')).rejects.toThrow(/CHECK/);
    await expect(insert('github', null, 1, 'import')).resolves.toBeDefined();
  });

  it('refuses a malformed question set (0065 shape)', async () => {
    const slug = await seedGitHubProject();
    const broken = { ...entryOfRecord(RECORD, context(slug, 9501)) };
    const statements = log().appendStatements(broken, AT);
    // The record is well formed: tamper with the stored JSON through a raw insert of the same columns.
    await expect(
      env.DB.prepare(
        `INSERT INTO decision_log (account_id, project_slug, source, comment_id, item_number, form, command, questions,
           revision, decided_by_kind, decided_by, decided_at, via, search_text, recorded_at)
         VALUES (?1, ?2, 'github', 9502, 7, 'decision', 'approve', '[{"n":1,"text":"q","options":[],"recommended":"a","chosen":"a"}]',
           ?3, 'owner', 'o', ?4, 'github', '', ?4)`,
      )
        .bind(OWNER_ACCOUNT_ID, slug, REVISION, AT)
        .run(),
    ).rejects.toThrow(/bounded question set/);
    expect(statements).toHaveLength(2);
  });
});

describe('decision_log_links (0068)', () => {
  async function twoDecisions(): Promise<{ slug: string; earlier: number; later: number }> {
    const slug = await seedGitHubProject();
    await log().append(plain(slug, 9601), '2026-11-04T10:00:00.000Z');
    const later = { ...plain(slug, 9602), decidedAt: '2026-11-05T10:00:00.000Z' };
    await log().append(later, AT);
    return {
      slug,
      earlier: (await log().findByComment(slug, 9601))?.id ?? 0,
      later: (await log().findByComment(slug, 9602))?.id ?? 0,
    };
  }

  const link = (account: string, decisionId: number, supersededBy: number) =>
    env.DB.prepare(
      `INSERT INTO decision_log_links (account_id, decision_id, superseded_by, linked_by, linked_at)
       VALUES (?1, ?2, ?3, ?4, ?5)`,
    )
      .bind(account, decisionId, supersededBy, OWNER_USER_ID, AT)
      .run();

  beforeAll(async () => {
    await env.DB.prepare(
      `INSERT OR IGNORE INTO users (id, provider, provider_user_id, login, created_at, last_seen_at)
       VALUES (?1, 'github', '4242', 'acme-owner', ?2, ?2)`,
    )
      .bind(OWNER_USER_ID, AT)
      .run();
  });

  it('links a later decision of the same account once, and never edits or deletes the link', async () => {
    const { earlier, later } = await twoDecisions();
    await link(OWNER_ACCOUNT_ID, earlier, later);
    await expect(link(OWNER_ACCOUNT_ID, earlier, later)).rejects.toThrow(/UNIQUE|the link exists/);
    await expect(env.DB.prepare("UPDATE decision_log_links SET reason = 'x'").run()).rejects.toThrow(
      /append-only/,
    );
    await expect(env.DB.prepare('DELETE FROM decision_log_links').run()).rejects.toThrow(/never deleted/);
  });

  it('refuses a rowid move and a REPLACE of a link (security follow-up on #1417)', async () => {
    const { earlier, later } = await twoDecisions();
    await link(OWNER_ACCOUNT_ID, earlier, later);
    const row = await env.DB.prepare('SELECT id FROM decision_log_links WHERE decision_id = ?1')
      .bind(earlier)
      .first<{ id: number }>();
    const linkId = row?.id ?? 0;
    await expect(
      env.DB.prepare('UPDATE decision_log_links SET rowid = rowid + 100000 WHERE id = ?1').bind(linkId).run(),
    ).rejects.toThrow(/append-only/);
    const replace = (rowId: number | null) =>
      env.DB.prepare(
        `INSERT OR REPLACE INTO decision_log_links (id, account_id, decision_id, superseded_by, reason, linked_by,
           linked_at) VALUES (?1, ?2, ?3, ?4, 'forged', ?5, ?6)`,
      )
        .bind(rowId, OWNER_ACCOUNT_ID, earlier, later, OWNER_USER_ID, AT)
        .run();
    await expect(replace(linkId)).rejects.toThrow(/append-only/);
    await expect(replace(null)).rejects.toThrow(/append-only/);
    expect(
      await count(
        "SELECT count(*) AS n FROM decision_log_links WHERE decision_id = ?1 AND reason = ''",
        earlier,
      ),
    ).toBe(1);
  });

  it('refuses an earlier replacement, a self link and another account', async () => {
    const { earlier, later } = await twoDecisions();
    await env.DB.prepare(
      `INSERT INTO accounts (id, slug, name, created_at) VALUES (?1, 'other-1327', 'Other', ?2)`,
    )
      .bind(OTHER_ACCOUNT, AT)
      .run();
    await expect(link(OWNER_ACCOUNT_ID, later, earlier)).rejects.toThrow(/the later replacing the earlier/);
    await expect(link(OWNER_ACCOUNT_ID, earlier, earlier)).rejects.toThrow(/CHECK|the later replacing/);
    await expect(link(OTHER_ACCOUNT, earlier, later)).rejects.toThrow(/one project/);
  });
});

describe('decision_log_edits (0069, #1445)', () => {
  it('marks each body edit of a logged GitHub comment once, and never edits the entry', async () => {
    const slug = await seedGitHubProject();
    await log().append(plain(slug, 9701), AT);
    const before = await log().findByComment(slug, 9701);
    expect(await log().markEdited(slug, 9701, '2026-11-05T10:00:00Z', AT)).toBe(true);
    // A redelivery of the same edit marks nothing twice; a later edit is a second marker.
    expect(await log().markEdited(slug, 9701, '2026-11-05T10:00:00.000Z', AT)).toBe(false);
    expect(await log().markEdited(slug, 9701, '2026-11-06T10:00:00Z', AT)).toBe(true);
    // A comment the log does not hold marks nothing.
    expect(await log().markEdited(slug, 9799, '2026-11-06T10:00:00Z', AT)).toBe(false);
    expect(
      await count('SELECT count(*) AS n FROM decision_log_edits WHERE decision_id = ?1', before?.id),
    ).toBe(2);
    expect(await log().findByComment(slug, 9701)).toEqual(before);
    await expect(log().markEdited(slug, 9701, '2026-11-06T10:00:00', AT)).rejects.toThrow(/decided_at/);
  });

  it('refuses an edit, a delete, a REPLACE and a marker on a tracker entry', async () => {
    const slug = await seedGitHubProject();
    await log().append(plain(slug, 9702), AT);
    const id = (await log().findByComment(slug, 9702))?.id ?? 0;
    await log().markEdited(slug, 9702, '2026-11-05T10:00:00Z', AT);
    await expect(
      env.DB.prepare("UPDATE decision_log_edits SET edited_at = '2026-11-07T10:00:00.000Z'").run(),
    ).rejects.toThrow(/append-only/);
    await expect(env.DB.prepare('DELETE FROM decision_log_edits').run()).rejects.toThrow(/never deleted/);
    await expect(
      env.DB.prepare(
        `INSERT OR REPLACE INTO decision_log_edits (decision_id, edited_at, recorded_at)
         VALUES (?1, '2026-11-05T10:00:00.000Z', ?2)`,
      )
        .bind(id, AT)
        .run(),
    ).rejects.toThrow(/append-only/);
    const tracker = await env.DB.prepare(
      `SELECT id FROM decision_log WHERE source = 'tracker' LIMIT 1`,
    ).first<{
      id: number;
    }>();
    // The tracker entry `appendStatements` wrote above (storage is shared across this file's cases).
    expect(tracker).not.toBeNull();
    await expect(
      env.DB.prepare(
        `INSERT INTO decision_log_edits (decision_id, edited_at, recorded_at) VALUES (?1, '2026-11-05T10:00:00.000Z', ?2)`,
      )
        .bind(tracker?.id ?? 0, AT)
        .run(),
    ).rejects.toThrow(/GitHub entry only/);
  });
});

describe('DecisionLogRepo.page with before (#1445)', () => {
  it('lists the nearest newer entries newest first, ties broken by id, with the extra row last', async () => {
    const slug = await seedGitHubProject();
    const at = [
      '2026-11-01T10:00:00.000Z',
      '2026-11-02T10:00:00.000Z',
      '2026-11-02T10:00:00.000Z',
      '2026-11-03T10:00:00.000Z',
      '2026-11-04T10:00:00.000Z',
    ];
    const ids: number[] = [];
    for (const [index, decidedAt] of at.entries()) {
      await log().append({ ...plain(slug, 9900 + index), decidedAt }, AT);
      ids.push((await log().findByComment(slug, 9900 + index))?.id ?? 0);
    }
    const filter = {
      viewer: { ownedAccountIds: [OWNER_ACCOUNT_ID], memberAccountIds: [] },
      project: slug,
      epic: null,
      item: null,
      kind: null,
      match: null,
      after: null,
    };
    const page = async (before: { decidedAt: string; id: number }, limit: number) =>
      (await log().page({ ...filter, before, limit })).map((row) => row.id);
    const [first, second, tied, fourth, fifth] = ids;
    // Above the oldest: the two nearest (the tie, newer id first), then the extra row past the limit.
    expect(await page({ decidedAt: at[0] ?? '', id: first ?? 0 }, 2)).toEqual([tied, second, fourth]);
    // Above one of the tied pair: only its tie partner with the larger id counts as newer.
    expect(await page({ decidedAt: at[1] ?? '', id: second ?? 0 }, 3)).toEqual([fifth, fourth, tied]);
    // At the top: nothing newer.
    expect(await page({ decidedAt: at[4] ?? '', id: fifth ?? 0 }, 2)).toEqual([]);
  });
});

describe('DecisionLogRepo.markEdited limits (#1445)', () => {
  it('keeps at most DECISION_LOG_EDIT_MARKERS_MAX markers per entry, the newest one following later edits (#1476)', async () => {
    const slug = await seedGitHubProject();
    await log().append(plain(slug, 9801), AT);
    const id = (await log().findByComment(slug, 9801))?.id ?? 0;
    for (let n = 0; n < DECISION_LOG_EDIT_MARKERS_MAX; n += 1) {
      await env.DB.prepare(
        'INSERT INTO decision_log_edits (decision_id, edited_at, recorded_at) VALUES (?1, ?2, ?3)',
      )
        .bind(id, new Date(Date.UTC(2026, 10, 5, 0, n)).toISOString(), AT)
        .run();
    }
    const viewer = { ownedAccountIds: [OWNER_ACCOUNT_ID], memberAccountIds: [] };
    const editedAfter = async () => (await log().findVisible(id, viewer))?.editedAfter;
    expect(await log().markEdited(slug, 9801, '2026-11-20T10:00:00Z', AT)).toBe(true);
    expect(await editedAfter()).toBe('2026-11-20T10:00:00.000Z');
    expect(await log().markEdited(slug, 9801, '2026-11-21T10:00:00Z', AT)).toBe(true);
    expect(await editedAfter()).toBe('2026-11-21T10:00:00.000Z');
    // A redelivery, or a late delivery of an older edit, moves nothing back.
    expect(await log().markEdited(slug, 9801, '2026-11-21T10:00:00Z', AT)).toBe(false);
    expect(await log().markEdited(slug, 9801, '2026-11-19T10:00:00Z', AT)).toBe(false);
    expect(await editedAfter()).toBe('2026-11-21T10:00:00.000Z');
    // At the cap the schema lets the newest marker alone move, forward only.
    await expect(
      env.DB.prepare(
        "UPDATE decision_log_edits SET edited_at = '2026-11-22T10:00:00.000Z' WHERE decision_id = ?1 AND edited_at = '2026-11-05T00:00:00.000Z'",
      )
        .bind(id)
        .run(),
    ).rejects.toThrow(/append-only/);
    await expect(
      env.DB.prepare(
        "UPDATE decision_log_edits SET edited_at = '2026-11-10T10:00:00.000Z' WHERE decision_id = ?1 AND edited_at = '2026-11-21T10:00:00.000Z'",
      )
        .bind(id)
        .run(),
    ).rejects.toThrow(/append-only/);
    expect(await count('SELECT count(*) AS n FROM decision_log_edits WHERE decision_id = ?1', id)).toBe(
      DECISION_LOG_EDIT_MARKERS_MAX,
    );
  });

  it('answers false when a racing delivery of the same edit wrote the marker first, and rethrows anything else', async () => {
    const failing = (message: string): D1Database =>
      ({
        prepare: () => ({ bind: () => ({}) }),
        batch: () => Promise.reject(new Error(message)),
      }) as unknown as D1Database;
    await expect(
      new DecisionLogRepo(
        failing('D1_ERROR: decision_log_edits is append-only: the marker exists: SQLITE_CONSTRAINT'),
      ).markEdited('s', 1, '2026-11-06T10:00:00Z', AT),
    ).resolves.toBe(false);
    await expect(
      new DecisionLogRepo(failing('D1_ERROR: network lost')).markEdited('s', 1, '2026-11-06T10:00:00Z', AT),
    ).rejects.toThrow(/network lost/);
  });
});

describe('DecisionLogRepo.epicsOf (#1445)', () => {
  it('lists each visible epic once, project then number, no more than the limit', async () => {
    const slug = await seedGitHubProject();
    const viewer = { ownedAccountIds: [OWNER_ACCOUNT_ID], memberAccountIds: [] };
    for (const [index, epic] of [30, 10, 30, 20].entries()) {
      await log().append({ ...plain(slug, 9800 + index), epicNumber: epic }, AT);
    }
    await log().append(plain(slug, 9810), AT);
    const numbers = async (limit: number) =>
      (await log().epicsOf(viewer, slug, limit)).map((epic) => epic.number);
    expect(await numbers(10)).toEqual([10, 20, 30]);
    expect(await numbers(2)).toEqual([10, 20]);
    expect(await log().epicsOf({ ownedAccountIds: [], memberAccountIds: [] }, slug, 10)).toEqual([]);
  });

  it('never names an epic by an entry of another account, even for a viewer who owns both (#1483)', async () => {
    const slug = await seedGitHubProject();
    await log().append({ ...plain(slug, 9820), epicNumber: 77 }, AT);
    // No writer stores such a row (an entry carries its project's account); the read must not rely on that.
    const foreign = plain(slug, 9821);
    const outcome = await log().append(
      { ...foreign, item: { ...foreign.item, number: 77 }, accountId: OTHER_ACCOUNT },
      AT,
    );
    expect(outcome).toBe('appended');
    const viewer = { ownedAccountIds: [OWNER_ACCOUNT_ID, OTHER_ACCOUNT], memberAccountIds: [] };
    expect(await log().epicsOf(viewer, slug, 10)).toEqual([
      { projectSlug: slug, number: 77, key: null, title: null },
    ]);
  });

  it('holds the schema’s marker cap at DECISION_LOG_EDIT_MARKERS_MAX, so raising one alone fails here (#1476)', async () => {
    const trigger = await env.DB.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'decision_log_edits_append_only_update'",
    ).first<{ sql: string }>();
    expect(trigger?.sql.match(/>= (\d+)/)?.[1]).toBe(String(DECISION_LOG_EDIT_MARKERS_MAX));
  });

  it('seeks the epic’s own entry by index instead of scanning the log (#1483)', async () => {
    const statements: string[] = [];
    const recording = {
      prepare: (sql: string) => {
        statements.push(sql);
        return env.DB.prepare(sql);
      },
    } as unknown as D1Database;
    const viewer = { ownedAccountIds: [OWNER_ACCOUNT_ID], memberAccountIds: [] };
    await new DecisionLogRepo(recording).epicsOf(viewer, null, 10);
    const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${statements[0] ?? ''}`)
      .bind(JSON.stringify([OWNER_ACCOUNT_ID]), '[]', JSON.stringify([OWNER_ACCOUNT_ID]), '[]', 10)
      .all<{ detail: string }>();
    const lookups = results.map((row) => row.detail).filter((detail) => /\bx\b/.test(detail));
    expect(lookups).toHaveLength(2);
    for (const detail of lookups) {
      expect(detail).toContain('USING INDEX decision_log_item (project_slug=? AND item_number=?)');
    }
  });
});
