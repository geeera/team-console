import { env } from 'cloudflare:test';
import {
  DECISION_LOG_EPICS_MAX,
  isDecisionLogEntryDto,
  isDecisionLogEpicsDto,
  isDecisionLogListDto,
  type DecisionLogEntryDto,
  type DecisionLogEpicsDto,
} from '@shared/contracts';
import { DecisionLogRepo } from '@worker/db';
import {
  decisionWorld,
  decisionsAs,
  idsAs,
  listAs,
  seedDecision,
  seedLink,
  setEpic,
  type DecisionWorld,
} from '../testing/decision-log-kit';
import { seedAccountProject, sendAsSession } from '../testing/session-kit';
import { jobActor, send, slugOf } from '../testing/tracker-kit';

// #1327 S2: the decision log's read API through the whole app on local D1.

const OWNER_ONLY_KINDS = ['money', 'legal', 'access', 'release'] as const;

/** One entry of every kind and one without, oldest first, each a day apart; the ids in that order. */
async function everyKind(world: DecisionWorld): Promise<Record<string, number>> {
  const kinds = ['scope', 'design', ...OWNER_ONLY_KINDS, null] as const;
  const ids: Record<string, number> = {};
  for (const [index, kind] of kinds.entries()) {
    ids[kind ?? 'none'] = await seedDecision(world.account, world.slug, {
      kind,
      ownerSaid: `Хранилище ${kind ?? 'none'}`,
      decidedAt: `2026-12-0${String(index + 1)}T10:00:00Z`,
    });
  }
  return ids;
}

describe('GET /api/v1/decisions', () => {
  it('gives the owner every entry of the account, newest first, the kindless one included', async () => {
    const world = await decisionWorld();
    const ids = await everyKind(world);
    const response = await decisionsAs(world.owner);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body: unknown = await response.json();
    expect(isDecisionLogListDto(body)).toBe(true);
    const list = body as { decisions: DecisionLogEntryDto[]; next: string | null };
    expect(list.decisions.map((entry) => entry.id)).toEqual(Object.values(ids).reverse());
    expect(list.decisions.map((entry) => entry.kind)).toEqual([
      null,
      'release',
      'access',
      'legal',
      'money',
      'design',
      'scope',
    ]);
    expect(list.next).toBeNull();
  });

  it('gives a member scope and design only: never money, legal, access, release or a kindless entry', async () => {
    const world = await decisionWorld();
    const ids = await everyKind(world);
    expect(await idsAs(world.member)).toEqual([ids['design'], ids['scope']]);
    // Search matches every seeded entry's words: the hidden ones are not in the results either.
    expect(await idsAs(world.member, '?q=хранилище')).toEqual([ids['design'], ids['scope']]);
    expect(await idsAs(world.member, `?project=${world.slug}`)).toEqual([ids['design'], ids['scope']]);
  });

  it('never lets a hidden entry shape a member’s pages', async () => {
    const world = await decisionWorld();
    const ids = await everyKind(world);
    const first = await listAs(world.member, '?limit=1');
    expect(first.decisions.map((entry) => entry.id)).toEqual([ids['design']]);
    expect(first.next).not.toBeNull();
    const second = await listAs(world.member, `?limit=1&after=${encodeURIComponent(first.next ?? '')}`);
    expect(second.decisions.map((entry) => entry.id)).toEqual([ids['scope']]);
    // The last visible entry ends the member's log, though older hidden ones exist.
    expect(second.next).toBeNull();
  });

  it.each(OWNER_ONLY_KINDS)(
    'refuses a member who filters on %s with 403 account-owner-only',
    async (kind) => {
      const world = await decisionWorld();
      await everyKind(world);
      const response = await decisionsAs(world.member, `?kind=${kind}`);
      expect(response.status).toBe(403);
      expect(await slugOf(response)).toBe('account-owner-only');
    },
  );

  it('filters by kind, project and epic, combined with search', async () => {
    const world = await decisionWorld();
    const ids = await everyKind(world);
    const other = await seedAccountProject(world.account);
    const elsewhere = await seedDecision(world.account, other.slug, {
      kind: 'scope',
      ownerSaid: 'Хранилище',
    });
    await setEpic(ids['scope'] ?? 0, 40);
    expect(await idsAs(world.owner, '?kind=money')).toEqual([ids['money']]);
    expect(await idsAs(world.member, '?kind=scope')).toEqual([elsewhere, ids['scope']]);
    expect(await idsAs(world.member, `?kind=scope&project=${other.slug}`)).toEqual([elsewhere]);
    expect(await idsAs(world.owner, `?project=${world.slug}&epic=40`)).toEqual([ids['scope']]);
    expect(await idsAs(world.owner, `?project=${world.slug}&epic=41`)).toEqual([]);
    expect(await idsAs(world.owner, `?project=${world.slug}&kind=scope&q=хранилищем`)).toEqual([
      ids['scope'],
    ]);
  });

  it('pages newest first without repeating or skipping entries decided at the same instant', async () => {
    const world = await decisionWorld();
    const seeded: number[] = [];
    for (let index = 0; index < 5; index += 1) {
      seeded.push(
        await seedDecision(world.account, world.slug, { kind: 'scope', decidedAt: '2026-12-01T10:00:00Z' }),
      );
    }
    const seen: number[] = [];
    let after: string | null = null;
    let pages = 0;
    do {
      const query = `?limit=2${after === null ? '' : `&after=${encodeURIComponent(after)}`}`;
      const page = await listAs(world.member, query);
      seen.push(...page.decisions.map((entry) => entry.id));
      after = page.next;
      pages += 1;
    } while (after !== null && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toEqual([...seeded].reverse());
  });

  it('shows another account’s member nothing: an empty list, 404 by id, 404 on the project', async () => {
    const world = await decisionWorld();
    const ids = await everyKind(world);
    const stranger = await decisionWorld();
    const theirs = await seedDecision(stranger.account, stranger.slug, { kind: 'scope' });
    // Scope and design rows of the first account are member-visible kinds, but not to a member of another account.
    expect(await idsAs(stranger.member)).toEqual([theirs]);
    expect(await idsAs(stranger.member, '?q=хранилище')).toEqual([]);
    expect(await idsAs(stranger.owner)).toEqual([theirs]);
    for (const id of [ids['scope'], ids['design'], ids['money']]) {
      const response = await sendAsSession(stranger.member, 'GET', `/api/v1/decisions/${String(id)}`);
      expect(response.status).toBe(404);
      expect(await slugOf(response)).toBe('decision-not-found');
    }
    const project = await decisionsAs(stranger.member, `?project=${world.slug}`);
    expect(project.status).toBe(404);
    expect(await slugOf(project)).toBe('project-not-found');
    // An owner of another account owns nothing here: an owner-only kind of this project is still refused.
    const kind = await decisionsAs(stranger.owner, `?project=${world.slug}&kind=money`);
    expect(kind.status).toBe(404);
  });

  it('returns stored text as it is, and marks an entry with no bound user unverified', async () => {
    const world = await decisionWorld();
    await seedDecision(world.account, world.slug, {
      kind: 'scope',
      ownerSaid: '**Берём** <b>R2</b> ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      userId: null,
    });
    const [entry] = (await listAs(world.owner)).decisions;
    expect(entry?.decidedBy).toEqual({ kind: 'owner', login: 'acme-owner', provenance: 'unverified' });
    // Masked at write; markdown and tags are characters, never rendered or re-masked here.
    expect(entry?.ownerSaid).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789');
    expect(entry?.ownerSaid).toContain('<b>R2</b>');
    expect(entry?.imported).toBe(false);
    expect(entry?.sourceUrl).toMatch(/#issuecomment-\d+$/);
  });

  it('names a «Заменено» link on both entries, and never a later entry the caller may not see', async () => {
    const world = await decisionWorld();
    const ids = await everyKind(world);
    // scope (Dec 1) replaced by design (Dec 2); design replaced by money (Dec 3, owner-only).
    await seedLink(world, ids['scope'] ?? 0, ids['design'] ?? 0);
    await seedLink(world, ids['design'] ?? 0, ids['money'] ?? 0);
    const byId = (list: readonly DecisionLogEntryDto[], id: number | undefined) =>
      list.find((entry) => entry.id === id);
    const owner = (await listAs(world.owner)).decisions;
    expect(byId(owner, ids['scope'])?.supersededBy).toEqual([
      { id: ids['design'], decidedAt: '2026-12-02T10:00:00.000Z', ownerSaid: 'Хранилище design' },
    ]);
    expect(byId(owner, ids['design'])?.supersedes).toEqual([
      { id: ids['scope'], decidedAt: '2026-12-01T10:00:00.000Z', ownerSaid: 'Хранилище scope' },
    ]);
    expect(byId(owner, ids['design'])?.supersededBy).toEqual([
      { id: ids['money'], decidedAt: '2026-12-03T10:00:00.000Z', ownerSaid: 'Хранилище money' },
    ]);
    const member = (await listAs(world.member)).decisions;
    expect(byId(member, ids['scope'])?.supersededBy).toEqual([
      { id: ids['design'], decidedAt: '2026-12-02T10:00:00.000Z', ownerSaid: 'Хранилище design' },
    ]);
    expect(byId(member, ids['design'])?.supersededBy).toEqual([]);
    const one = await sendAsSession(world.member, 'GET', `/api/v1/decisions/${String(ids['design'])}`);
    expect(((await one.json()) as DecisionLogEntryDto).supersededBy).toEqual([]);
  });

  it('answers a query that normalises to nothing with an empty list, never a 500', async () => {
    const world = await decisionWorld();
    await everyKind(world);
    for (const q of ['%22', '*', '%22%22%22']) {
      const list = await listAs(world.owner, `?q=${q}`);
      expect(list).toEqual({ decisions: [], next: null, prev: null, total: 0 });
    }
  });

  it.each([
    ['?project=x&project=y', 'project'],
    ['?epic=4', 'epic'],
    ['?kind=budget', 'kind'],
    ['?after=tomorrow', 'after'],
    ['?limit=51', 'limit'],
    ['?sort=oldest', 'sort'],
    [
      `?q=${'abcdefghijklm'
        .split('')
        .map((letter) => `word${letter}`)
        .join('%20')}`,
      'q',
    ],
  ])('refuses %s with 422 query-invalid naming %s', async (query, field) => {
    const world = await decisionWorld();
    const response = await decisionsAs(world.owner, query);
    expect(response.status).toBe(422);
    expect(await slugOf(response)).toBe('query-invalid');
    expect(((await response.json()) as { field: string }).field).toBe(field);
  });

  it('counts every match across pages in total, and never a hidden entry', async () => {
    const world = await decisionWorld();
    await everyKind(world);
    expect((await listAs(world.owner, '?limit=2')).total).toBe(7);
    const member = await listAs(world.member, '?limit=1');
    expect(member.decisions).toHaveLength(1);
    expect(member.total).toBe(2);
    expect((await listAs(world.member, '?q=хранилище')).total).toBe(2);
    expect((await listAs(world.owner, '?kind=money')).total).toBe(1);
    expect((await listAs(world.owner, '?q=%22')).total).toBe(0);
  });

  it('narrows to one item of a project, and to entries outside any epic', async () => {
    const world = await decisionWorld();
    const first = await seedDecision(world.account, world.slug, { kind: 'scope', number: 12 });
    const second = await seedDecision(world.account, world.slug, { kind: 'design', number: 12 });
    const other = await seedDecision(world.account, world.slug, { kind: 'scope', number: 13 });
    await setEpic(other, 40);
    const narrowed = await listAs(world.member, `?project=${world.slug}&item=12`);
    expect(narrowed.decisions.map((entry) => entry.id).sort()).toEqual([first, second].sort());
    expect(narrowed.total).toBe(2);
    expect((await idsAs(world.owner, '?epic=none')).sort()).toEqual([first, second].sort());
    const refused = await decisionsAs(world.owner, '?item=12');
    expect(refused.status).toBe(422);
  });

  it('opens at a focused entry: the first page when it holds it, otherwise a page starting at it', async () => {
    const world = await decisionWorld();
    const ids: number[] = [];
    for (let day = 1; day <= 5; day += 1) {
      ids.push(
        await seedDecision(world.account, world.slug, {
          kind: 'scope',
          decidedAt: `2026-12-0${String(day)}T10:00:00Z`,
        }),
      );
    }
    const [oldest, second] = ids;
    const near = await listAs(world.owner, `?focus=${String(ids[3] ?? 0)}&limit=2`);
    expect(near.decisions.map((entry) => entry.id)).toEqual([ids[4], ids[3]]);
    const far = await listAs(world.owner, `?focus=${String(second ?? 0)}&limit=2`);
    expect(far.decisions.map((entry) => entry.id)).toEqual([second, oldest]);
    expect(far.total).toBe(5);
    expect(far.next).toBeNull();
    expect(near.prev).toBeNull();
    // #1445: the newer entries stay reachable above a focused page, nearest first, without a repeat or a gap.
    expect(far.prev).not.toBeNull();
    const above = await listAs(world.owner, `?before=${encodeURIComponent(far.prev ?? '')}&limit=2`);
    expect(above.decisions.map((entry) => entry.id)).toEqual([ids[3], ids[2]]);
    expect(above.total).toBe(5);
    expect(above.next).not.toBeNull();
    const top = await listAs(world.owner, `?before=${encodeURIComponent(above.prev ?? '')}&limit=2`);
    expect(top.decisions.map((entry) => entry.id)).toEqual([ids[4]]);
    expect(top.prev).toBeNull();
  });

  it('a before page under a filter says no older entries remain when none below it match (#1445)', async () => {
    const world = await decisionWorld();
    const oldest = await seedDecision(world.account, world.slug, {
      kind: 'money',
      decidedAt: '2026-12-01T10:00:00Z',
    });
    for (const day of [2, 3]) {
      await seedDecision(world.account, world.slug, {
        kind: 'scope',
        decidedAt: `2026-12-0${String(day)}T10:00:00Z`,
      });
    }
    const cursor = encodeURIComponent(`2026-12-01T10:00:00.000Z/${String(oldest)}`);
    const scoped = await listAs(world.owner, `?before=${cursor}&kind=scope&limit=5`);
    expect(scoped.decisions).toHaveLength(2);
    expect(scoped.prev).toBeNull();
    // The only entry below is `money`: following `next` would be an empty page.
    expect(scoped.next).toBeNull();
    const all = await listAs(
      world.owner,
      `?before=${encodeURIComponent(`2026-12-02T10:00:00.000Z/${String(oldest + 1)}`)}&limit=5`,
    );
    expect(all.next).not.toBeNull();
  });

  it('refuses after together with before, and a before that is no cursor (#1445)', async () => {
    const world = await decisionWorld();
    const cursor = encodeURIComponent('2026-12-01T10:00:00.000Z/3');
    const both = await decisionsAs(world.owner, `?after=${cursor}&before=${cursor}`);
    expect(both.status).toBe(422);
    expect(await slugOf(both)).toBe('query-invalid');
    expect((await decisionsAs(world.owner, '?before=yesterday')).status).toBe(422);
  });

  it('lists the kindless entries for an owner with kind=none, and refuses a member (#1445)', async () => {
    const world = await decisionWorld();
    const ids = await everyKind(world);
    const none = await listAs(world.owner, '?kind=none');
    expect(none.decisions.map((entry) => entry.id)).toEqual([ids['none']]);
    expect(none.total).toBe(1);
    const member = await decisionsAs(world.member, '?kind=none');
    expect(member.status).toBe(403);
    expect(await slugOf(member)).toBe('account-owner-only');
  });

  it('answers a focus on a hidden entry with 404, and a focus with a filter with 422', async () => {
    const world = await decisionWorld();
    const ids = await everyKind(world);
    const hidden = await decisionsAs(world.member, `?focus=${String(ids['money'] ?? 0)}`);
    expect(hidden.status).toBe(404);
    expect(await slugOf(hidden)).toBe('decision-not-found');
    const visible = await listAs(world.member, `?focus=${String(ids['scope'] ?? 0)}`);
    expect(visible.decisions.map((entry) => entry.id)).toContain(ids['scope']);
    expect((await decisionsAs(world.owner, `?focus=${String(ids['scope'] ?? 0)}&kind=scope`)).status).toBe(
      422,
    );
  });

  it('keeps an archived project’s decisions readable through ?project= (#1445: the log is history)', async () => {
    const world = await decisionWorld();
    const id = await seedDecision(world.account, world.slug, { kind: 'scope' });
    await env.DB.prepare('UPDATE projects SET archived_at = ?2 WHERE slug = ?1')
      .bind(world.slug, '2026-12-10T10:00:00Z')
      .run();
    const owned = await listAs(world.owner, `?project=${world.slug}`);
    expect(owned.decisions.map((entry) => entry.id)).toEqual([id]);
    const member = await listAs(world.member, `?project=${world.slug}`);
    expect(member.decisions.map((entry) => entry.id)).toEqual([id]);
    // Another account's archived project stays the same 404 as a slug that does not exist.
    const stranger = await decisionWorld();
    const response = await decisionsAs(stranger.owner, `?project=${world.slug}`);
    expect(response.status).toBe(404);
    expect(await slugOf(response)).toBe('project-not-found');
  });

  it('refuses a job token', async () => {
    const world = await decisionWorld();
    const response = await send('GET', '/api/v1/decisions', undefined, {
      job: { ...jobActor('pm'), projectSlug: world.slug },
    });
    expect(response.status).toBe(403);
  });
});

describe('GET /api/v1/decisions/:id', () => {
  it('gives the owner any entry of the account, and a member a visible one', async () => {
    const world = await decisionWorld();
    const ids = await everyKind(world);
    const owned = await sendAsSession(world.owner, 'GET', `/api/v1/decisions/${String(ids['none'])}`);
    expect(owned.status).toBe(200);
    const body: unknown = await owned.json();
    expect(isDecisionLogEntryDto(body)).toBe(true);
    expect((body as DecisionLogEntryDto).decidedBy.provenance).toBe('verified');
    const visible = await sendAsSession(world.member, 'GET', `/api/v1/decisions/${String(ids['design'])}`);
    expect(visible.status).toBe(200);
  });

  it('answers a member’s hidden entry with the same 404 as a missing one', async () => {
    const world = await decisionWorld();
    const ids = await everyKind(world);
    for (const id of [ids['money'], ids['legal'], ids['access'], ids['release'], ids['none'], 99_999_999]) {
      const response = await sendAsSession(world.member, 'GET', `/api/v1/decisions/${String(id)}`);
      expect(response.status).toBe(404);
      expect(await slugOf(response)).toBe('decision-not-found');
    }
  });

  it('refuses a malformed id or a query parameter with 422', async () => {
    const world = await decisionWorld();
    // 9007199254740993 is past 2^53: as a number it would round to …992, a neighbour (#1445).
    for (const path of [
      '/api/v1/decisions/0',
      '/api/v1/decisions/1e3',
      '/api/v1/decisions/1?kind=scope',
      '/api/v1/decisions/9007199254740993',
    ]) {
      const response = await sendAsSession(world.owner, 'GET', path);
      expect(response.status).toBe(422);
      expect(await slugOf(response)).toBe('query-invalid');
    }
  });
});

describe('edits after the decision (#1445)', () => {
  it('gives an entry editedAfter from its newest edit marker, and leaves the entry’s words as first written', async () => {
    const world = await decisionWorld();
    const id = await seedDecision(world.account, world.slug, { kind: 'scope', ownerSaid: 'Берём R2' });
    const before = await sendAsSession(world.owner, 'GET', `/api/v1/decisions/${String(id)}`);
    expect(((await before.json()) as DecisionLogEntryDto).editedAfter).toBeNull();
    const repo = new DecisionLogRepo(env.DB);
    const entry = await repo.find(id);
    if (entry === null || entry.commentId === null) {
      throw new Error('seeded entry has no comment');
    }
    expect(
      await repo.markEdited(world.slug, entry.commentId, '2026-12-02T10:00:00Z', '2026-12-02T10:00:01.000Z'),
    ).toBe(true);
    expect(
      await repo.markEdited(world.slug, entry.commentId, '2026-12-03T09:00:00Z', '2026-12-03T09:00:01.000Z'),
    ).toBe(true);
    const listed = await listAs(world.member, '');
    expect(listed.decisions.find((row) => row.id === id)).toMatchObject({
      editedAfter: '2026-12-03T09:00:00.000Z',
      ownerSaid: 'Берём R2',
    });
  });
});

describe('GET /api/v1/decisions/epics (#1445)', () => {
  async function epicsAs(caller: { readonly cookie: string }, query = ''): Promise<Response> {
    return sendAsSession(caller, 'GET', `/api/v1/decisions/epics${query}`);
  }

  async function epicsOf(caller: { readonly cookie: string }, query = ''): Promise<DecisionLogEpicsDto> {
    const response = await epicsAs(caller, query);
    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    if (!isDecisionLogEpicsDto(body)) {
      throw new Error(`not an epics answer: ${JSON.stringify(body)}`);
    }
    return body;
  }

  it('groups the epics of the visible entries by project, named by the epic’s own entry', async () => {
    const world = await decisionWorld();
    const { slug: second } = await seedAccountProject(world.account);
    // Epic 40 is decided on itself (its title), and named by a scope entry of item 41.
    await seedDecision(world.account, world.slug, { number: 40, title: 'Хранилище', kind: 'scope' });
    await setEpic(await seedDecision(world.account, world.slug, { number: 41, kind: 'scope' }), 40);
    // Epic 50 is named only by a money entry: an owner's alone.
    await setEpic(await seedDecision(world.account, world.slug, { number: 51, kind: 'money' }), 50);
    // Epic 60 is decided on itself only as money: a member sees the epic, never that title.
    await seedDecision(world.account, second, { number: 60, title: 'Бюджет', kind: 'money' });
    await setEpic(await seedDecision(world.account, second, { number: 61, kind: 'design' }), 60);

    const owner = await epicsOf(world.owner);
    const sorted = [world.slug, second].sort();
    expect(owner.truncated).toBe(false);
    expect(owner.projects.map((group) => group.project)).toEqual(sorted);
    const groupOf = (dto: DecisionLogEpicsDto, slug: string) =>
      dto.projects.find((group) => group.project === slug)?.epics;
    expect(groupOf(owner, world.slug)).toEqual([
      { number: 40, key: null, title: 'Хранилище' },
      { number: 50, key: null, title: null },
    ]);
    expect(groupOf(owner, second)).toEqual([{ number: 60, key: null, title: 'Бюджет' }]);

    const member = await epicsOf(world.member);
    expect(groupOf(member, world.slug)).toEqual([{ number: 40, key: null, title: 'Хранилище' }]);
    expect(groupOf(member, second)).toEqual([{ number: 60, key: null, title: null }]);

    const one = await epicsOf(world.owner, `?project=${second}`);
    expect(one.projects).toEqual([{ project: second, epics: [{ number: 60, key: null, title: 'Бюджет' }] }]);
  });

  it('names a console-tracker epic by its key and title', async () => {
    const world = await decisionWorld();
    await env.DB.prepare(`UPDATE projects SET key_prefix = 'TC' WHERE slug = ?1`).bind(world.slug).run();
    await env.DB.prepare(
      `INSERT INTO items (project_slug, number, kind, status, title, created_by_kind, created_by, created_at, updated_at)
       VALUES (?1, 70, 'feature', 'proposed', 'Журнал решений', 'owner', 'owner', ?2, ?2)`,
    )
      .bind(world.slug, '2026-12-01T10:00:00.000Z')
      .run();
    await setEpic(await seedDecision(world.account, world.slug, { number: 71, kind: 'scope' }), 70);
    expect((await epicsOf(world.member)).projects).toEqual([
      { project: world.slug, epics: [{ number: 70, key: 'TC-70', title: 'Журнал решений' }] },
    ]);
  });

  it('says truncated past DECISION_LOG_EPICS_MAX, and a project of its own then lists whole (#1483)', async () => {
    const world = await decisionWorld();
    const { slug: second } = await seedAccountProject(world.account);
    const [first, last] = [world.slug, second].sort();
    // One entry per epic, the cap's worth, copied from a real one in a single insert.
    const template = await seedDecision(world.account, first ?? '', { number: 1, kind: 'scope' });
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?2)
       INSERT INTO decision_log (account_id, project_slug, source, comment_id, comment_url, item_number, item_title,
         item_url, epic_number, epic_checked_at, form, command, owner_said, categories, kind, decided_by_kind,
         decided_by, decided_at, via, search_text, recorded_at)
       SELECT d.account_id, d.project_slug, d.source, 5000000 + n.i, d.comment_url, 10000 + n.i, d.item_title,
         d.item_url, n.i, d.recorded_at, d.form, d.command, d.owner_said, d.categories, d.kind, d.decided_by_kind,
         d.decided_by, d.decided_at, d.via, d.search_text, d.recorded_at
       FROM decision_log d, n WHERE d.id = ?1`,
    )
      .bind(template, DECISION_LOG_EPICS_MAX)
      .run();
    const countOf = (dto: DecisionLogEpicsDto) =>
      dto.projects.reduce((sum, group) => sum + group.epics.length, 0);

    // Exactly the cap is the whole list.
    const full = await epicsOf(world.owner);
    expect([countOf(full), full.truncated]).toEqual([DECISION_LOG_EPICS_MAX, false]);

    await setEpic(await seedDecision(world.account, last ?? '', { number: 2, kind: 'scope' }), 7);
    const cut = await epicsOf(world.owner);
    expect([countOf(cut), cut.truncated]).toEqual([DECISION_LOG_EPICS_MAX, true]);
    expect(cut.projects.map((group) => group.project)).toEqual([first]);
    expect(await epicsOf(world.owner, `?project=${last ?? ''}`)).toEqual({
      projects: [{ project: last, epics: [{ number: 7, key: null, title: null }] }],
      truncated: false,
    });
  });

  it('answers 404 for another account’s project and 422 for an unknown parameter or a bad slug', async () => {
    const world = await decisionWorld();
    const other = await decisionWorld();
    expect((await epicsAs(world.owner, `?project=${other.slug}`)).status).toBe(404);
    expect((await epicsAs(world.owner, '?epic=4')).status).toBe(422);
    expect((await epicsAs(world.owner, '?project=Not%20A%20Slug')).status).toBe(422);
    expect((await epicsAs(world.owner, `?project=${world.slug}&project=${world.slug}`)).status).toBe(422);
    expect(await epicsOf(other.member)).toEqual({ projects: [], truncated: false });
  });
});
