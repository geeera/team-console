import { env } from 'cloudflare:test';
import { AT, JOB_ACTOR, OWNER_ACTOR, seedTrackerItem, seedTrackerProject } from '../../testing/tracker-kit';
import { ItemEventsRepo } from './item-events.repo';
import { RANK_GAP, planQueueMove, type QueuePlan } from './item-rank';
import { ItemsRepo, type NewItem } from './items.repo';
import { SprintsRepo } from './sprints.repo';
import { TrackerProjectsRepo } from './tracker-projects.repo';

const items = (): ItemsRepo => new ItemsRepo(env.DB);
const events = (): ItemEventsRepo => new ItemEventsRepo(env.DB);
const LATER = '2026-11-04T11:00:00.000Z';

function newItem(number: number, overrides: Partial<NewItem> = {}): NewItem {
  return {
    number,
    kind: 'feature',
    status: 'proposed',
    severity: null,
    tier: null,
    sprint: null,
    title: `Item ${String(number)}`,
    body: 'What and why',
    flags: [],
    ...overrides,
  };
}

async function create(slug: string, overrides: Partial<NewItem> = {}): Promise<number> {
  const number = await new TrackerProjectsRepo(env.DB).allocateItemNumber(slug);
  if (number === null) {
    throw new Error('no number');
  }
  await items().create(slug, newItem(number, overrides), OWNER_ACTOR, AT);
  return number;
}

async function countRows(table: 'items' | 'item_events' | 'item_labels'): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>();
  return row?.n ?? 0;
}

describe('ItemsRepo', () => {
  it('creates an item with its flags and a created event, and reads it back by number', async () => {
    const { slug } = await seedTrackerProject(310);
    const number = await create(slug, { flags: ['security', 'architect-note'], tier: 'heavy' });
    const item = await items().findByNumber(slug, number);
    expect(item).toMatchObject({
      number: 310,
      kind: 'feature',
      status: 'proposed',
      tier: 'heavy',
      sprintNumber: null,
      title: 'Item 310',
      body: 'What and why',
      flags: ['architect-note', 'security'],
      closedAt: null,
      createdByKind: 'owner',
      createdBy: 'owner',
      createdAt: AT,
      updatedAt: AT,
      version: 1,
      source: 'console',
    });
    const trail = await events().list(item?.id ?? 0, 0, 10);
    expect(trail).toEqual([
      expect.objectContaining({
        kind: 'created',
        actorKind: 'owner',
        before: null,
        after: expect.objectContaining({ title: 'Item 310', flags: ['architect-note', 'security'] }),
      }),
    ]);
    await expect(items().findByNumber(slug, 999)).resolves.toBeNull();
  });

  it('writes nothing when a flag is not one of the project labels', async () => {
    const { slug } = await seedTrackerProject();
    const before = await Promise.all([countRows('items'), countRows('item_events')]);
    await expect(create(slug, { flags: ['no-such-label'] })).rejects.toThrow(/FOREIGN KEY/);
    expect(await Promise.all([countRows('items'), countRows('item_events')])).toEqual(before);
  });

  it('refuses a column-backed label as a flag row and a sprint of another project', async () => {
    const { slug } = await seedTrackerProject();
    const other = await seedTrackerProject();
    await new SprintsRepo(env.DB).create(other.slug, 1, { dueOn: null, description: '', at: AT });
    const foreign = await new SprintsRepo(env.DB).findByNumber(other.slug, 1);
    await expect(create(slug, { flags: ['status:qa'] })).rejects.toThrow(/CHECK constraint failed/);
    await expect(create(slug, { sprint: { id: foreign?.id ?? 0, number: 1 } })).rejects.toThrow(
      /FOREIGN KEY/,
    );
  });

  it('updates at the expected version, bumps it and records the event with the flags in the same batch', async () => {
    const { slug } = await seedTrackerProject();
    const number = await create(slug, { flags: ['needs-design'] });
    const item = await items().findByNumber(slug, number);
    const event = {
      kind: 'labels' as const,
      before: { flags: ['needs-design'] },
      after: { flags: ['security'] },
    };
    expect(
      await items().update(
        item?.id ?? 0,
        1,
        {},
        { add: ['security'], remove: ['needs-design'] },
        OWNER_ACTOR,
        [event],
        LATER,
      ),
    ).toBe(true);
    await expect(items().findByNumber(slug, number)).resolves.toMatchObject({
      flags: ['security'],
      version: 2,
      updatedAt: LATER,
    });
    const trail = await events().list(item?.id ?? 0, 0, 10);
    expect(trail.map((row) => [row.kind, row.after])).toEqual([
      ['created', expect.anything()],
      ['labels', { flags: ['security'] }],
    ]);
  });

  it('writes nothing at a stale version: no column, no flag and no event (412 item-version)', async () => {
    const { slug } = await seedTrackerProject();
    const number = await create(slug);
    const item = await items().findByNumber(slug, number);
    const id = item?.id ?? 0;
    const event = { kind: 'edited' as const, before: { title: 'Item' }, after: { title: 'B' } };
    await items().update(id, 1, { title: 'A' }, { add: [], remove: [] }, OWNER_ACTOR, [event], LATER);
    expect(
      await items().update(
        id,
        1,
        { title: 'B' },
        { add: ['security'], remove: [] },
        OWNER_ACTOR,
        [event],
        LATER,
      ),
    ).toBe(false);
    await expect(items().findByNumber(slug, number)).resolves.toMatchObject({
      title: 'A',
      version: 2,
      flags: [],
    });
    expect(await events().list(id, 0, 10)).toHaveLength(2);
  });

  it('rethrows a failure at the current version instead of calling it stale', async () => {
    const { slug } = await seedTrackerProject();
    const number = await create(slug);
    const id = (await items().findByNumber(slug, number))?.id ?? 0;
    const event = { kind: 'labels' as const, before: { flags: [] }, after: { flags: ['no-such-label'] } };
    await expect(
      items().update(id, 1, {}, { add: ['no-such-label'], remove: [] }, OWNER_ACTOR, [event], LATER),
    ).rejects.toThrow(/FOREIGN KEY/);
    await expect(items().findByNumber(slug, number)).resolves.toMatchObject({ version: 1 });
  });

  it('writes one event per kind of change in the same batch', async () => {
    const { slug } = await seedTrackerProject();
    const number = await create(slug);
    const id = (await items().findByNumber(slug, number))?.id ?? 0;
    const status = { kind: 'status' as const, before: { status: 'proposed' }, after: { status: 'approved' } };
    const edited = { kind: 'edited' as const, before: { title: 'Item' }, after: { title: 'New' } };
    expect(
      await items().update(
        id,
        1,
        { status: 'approved', title: 'New', approvedAt: LATER },
        { add: [], remove: [] },
        OWNER_ACTOR,
        [status, edited],
        LATER,
      ),
    ).toBe(true);
    expect((await events().list(id, 0, 10)).map((row) => row.kind)).toEqual(['created', 'status', 'edited']);
  });

  it('closes as done with the status and refuses a done item that is open', async () => {
    const { slug } = await seedTrackerProject();
    const number = await create(slug);
    const item = await items().findByNumber(slug, number);
    const event = { kind: 'closed' as const, before: { status: 'proposed' }, after: { status: 'done' } };
    await expect(
      items().update(
        item?.id ?? 0,
        1,
        { status: 'done' },
        { add: [], remove: [] },
        OWNER_ACTOR,
        [event],
        LATER,
      ),
    ).rejects.toThrow(/CHECK constraint failed/);
    expect(
      await items().update(
        item?.id ?? 0,
        1,
        { status: 'done', closedAt: LATER, closedReason: 'done' },
        { add: [], remove: [] },
        OWNER_ACTOR,
        [event],
        LATER,
      ),
    ).toBe(true);
    await expect(items().findByNumber(slug, number)).resolves.toMatchObject({
      status: 'done',
      closedAt: LATER,
      closedReason: 'done',
    });
  });

  // #452: the owner's approval is a recorded fact, kept by the schema.
  it('records the approval of an item created in a workable status, and none for a proposed or done one', async () => {
    const { slug } = await seedTrackerProject();
    const approvedAtOf = async (number: number) => (await items().findByNumber(slug, number))?.approvedAt;
    await expect(approvedAtOf(await create(slug, { status: 'in-progress' }))).resolves.toBe(AT);
    await expect(approvedAtOf(await create(slug))).resolves.toBeNull();
    await expect(approvedAtOf(await create(slug, { status: 'done' }))).resolves.toBeNull();
  });

  it('refuses a workable status without an approval, and never clears or changes one', async () => {
    const { slug } = await seedTrackerProject();
    const id = (await items().findByNumber(slug, await create(slug)))?.id ?? 0;
    const move = (patch: Parameters<ItemsRepo['update']>[2], version: number) =>
      items().update(id, version, patch, { add: [], remove: [] }, OWNER_ACTOR, [], LATER);
    await expect(move({ status: 'in-progress' }, 1)).rejects.toThrow(/approved_at must be set/);
    await expect(move({ status: 'in-progress', approvedAt: LATER }, 1)).resolves.toBe(true);
    await expect(move({ approvedAt: AT }, 2)).rejects.toThrow(/never cleared or changed/);
    await expect(move({ status: 'proposed' }, 2)).resolves.toBe(true);
    await expect(items().findByNumber(slug, 1)).resolves.toMatchObject({
      status: 'proposed',
      approvedAt: LATER,
    });
  });

  // #456: the queue.
  describe('the queue order', () => {
    async function rankOf(slug: string, number: number): Promise<number> {
      const row = await env.DB.prepare('SELECT rank FROM items WHERE project_slug = ?1 AND number = ?2')
        .bind(slug, number)
        .first<{ rank: number }>();
      return row?.rank ?? Number.NaN;
    }
    const approved = { status: 'approved' as const };

    it('creates an item at number × gap and reads its place in its lane', async () => {
      const { slug } = await seedTrackerProject(40);
      const a = await create(slug, approved);
      const b = await create(slug, approved);
      const other = await create(slug, { status: 'qa' });
      const closed = await create(slug, { status: 'done' });
      expect(await rankOf(slug, a)).toBe(40 * RANK_GAP);
      expect(await rankOf(slug, b)).toBe(41 * RANK_GAP);
      await expect(items().findByNumber(slug, a)).resolves.toMatchObject({
        queue: { position: 1, total: 2 },
      });
      await expect(items().findByNumber(slug, b)).resolves.toMatchObject({
        queue: { position: 2, total: 2 },
      });
      await expect(items().findByNumber(slug, other)).resolves.toMatchObject({
        queue: { position: 1, total: 1 },
      });
      await expect(items().findByNumber(slug, closed)).resolves.toMatchObject({ queue: null });
    });

    it('reads a lane in queue order: open items of the same sprint and status only', async () => {
      const { slug } = await seedTrackerProject();
      await new SprintsRepo(env.DB).create(slug, 1, { dueOn: '2026-11-17', description: '', at: AT });
      const sprint = await new SprintsRepo(env.DB).findByNumber(slug, 1);
      const inSprint = { ...approved, sprint: { id: sprint?.id ?? 0, number: 1 } };
      const a = await create(slug, approved);
      const b = await create(slug, inSprint);
      await create(slug, { ...inSprint, status: 'qa' });
      const c = await create(slug, inSprint);
      const item = await items().findByNumber(slug, b);
      expect((await items().laneOf(item?.id ?? 0)).map((row) => row.number)).toEqual([b, c]);
      const backlog = await items().findByNumber(slug, a);
      expect((await items().laneOf(backlog?.id ?? 0)).map((row) => row.number)).toEqual([a]);
    });

    it('moves First, Up and Down in one batch with the reordered event, and lists and pages by the new order', async () => {
      const { slug } = await seedTrackerProject();
      const a = await create(slug, approved);
      const b = await create(slug, approved);
      const c = await create(slug, approved);
      const read = async (number: number) => {
        const item = await items().findByNumber(slug, number);
        if (item === null) throw new Error('gone');
        return item;
      };
      const move = async (number: number, kind: 'first' | 'up' | 'down') => {
        const item = await read(number);
        const lane = await items().laneOf(item.id);
        const plan = planQueueMove(lane, item.id, kind);
        if (plan === null || plan.kind !== 'move') throw new Error(`no move: ${JSON.stringify(plan)}`);
        return items().reorder(item.id, item.version, await rankOf(slug, number), plan, OWNER_ACTOR, LATER);
      };
      const order = async () =>
        (await items().list(slug, { state: 'open' }, 0, 100)).items.map((i) => i.number);

      expect(await move(c, 'first')).toBe('ok');
      expect(await order()).toEqual([c, a, b]);
      expect(await rankOf(slug, c)).toBe((await rankOf(slug, a)) - RANK_GAP);
      await expect(read(c)).resolves.toMatchObject({
        version: 2,
        updatedAt: LATER,
        queue: { position: 1, total: 3 },
      });
      await expect(read(a)).resolves.toMatchObject({ version: 1 });

      expect(await move(b, 'up')).toBe('ok');
      expect(await order()).toEqual([c, b, a]);
      // The neighbour's version moves with its rank, its event trail does not.
      await expect(read(a)).resolves.toMatchObject({ version: 2, queue: { position: 3, total: 3 } });
      const trail = await events().list((await read(a)).id, 0, 10);
      expect(trail.map((row) => row.kind)).toEqual(['created']);
      const moved = await events().list((await read(b)).id, 0, 10);
      expect(moved.map((row) => [row.kind, row.before, row.after])).toEqual([
        ['created', null, expect.anything()],
        ['reordered', { rank: 2 * RANK_GAP }, { rank: RANK_GAP }],
      ]);

      expect(await move(c, 'down')).toBe('ok');
      expect(await order()).toEqual([b, c, a]);

      // Pages continue after the cursor's place in the queue, not after its number.
      const first = await items().list(slug, { state: 'open' }, 0, 1);
      expect(first.items.map((i) => i.number)).toEqual([b]);
      expect(first.next).toBe(b);
      const rest = await items().list(slug, { state: 'open' }, b, 2);
      expect(rest.items.map((i) => i.number)).toEqual([c, a]);
      expect(rest.next).toBeNull();
    });

    it('writes nothing when the version is stale or the neighbour moved: stale and lost-race', async () => {
      const { slug } = await seedTrackerProject();
      const a = await create(slug, approved);
      const b = await create(slug, approved);
      const item = await items().findByNumber(slug, b);
      const neighbour = await items().findByNumber(slug, a);
      const up: QueuePlan = {
        kind: 'move',
        rank: RANK_GAP,
        neighbour: { id: neighbour?.id ?? 0, rankRead: RANK_GAP, rank: 2 * RANK_GAP },
        rebalance: false,
      };
      const before = await countRows('item_events');
      expect(await items().reorder(item?.id ?? 0, 7, 2 * RANK_GAP, up, OWNER_ACTOR, LATER)).toBe('stale');
      const gone: QueuePlan = {
        ...up,
        neighbour: { id: neighbour?.id ?? 0, rankRead: 999, rank: 2 * RANK_GAP },
      };
      expect(await items().reorder(item?.id ?? 0, 1, 2 * RANK_GAP, gone, OWNER_ACTOR, LATER)).toBe(
        'lost-race',
      );
      // A neighbour that left the lane since the read is a lost race too.
      await items().update(
        neighbour?.id ?? 0,
        1,
        { status: 'qa' },
        { add: [], remove: [] },
        OWNER_ACTOR,
        [],
        LATER,
      );
      const moved: QueuePlan = {
        ...up,
        neighbour: { id: neighbour?.id ?? 0, rankRead: RANK_GAP, rank: 2 * RANK_GAP },
      };
      expect(await items().reorder(item?.id ?? 0, 1, 2 * RANK_GAP, moved, OWNER_ACTOR, LATER)).toBe(
        'lost-race',
      );
      expect(await rankOf(slug, a)).toBe(RANK_GAP);
      expect(await rankOf(slug, b)).toBe(2 * RANK_GAP);
      await expect(items().findByNumber(slug, b)).resolves.toMatchObject({ version: 1 });
      expect(await countRows('item_events')).toBe(before); // no reordered row (the status change above wrote none)
    });

    it('rebalances the whole project to row_number × gap in the same batch as the move, or not at all', async () => {
      const { slug } = await seedTrackerProject();
      const a = await create(slug, approved);
      const b = await create(slug, { status: 'qa' });
      const c = await create(slug, approved);
      // Ranks a gap-exhausted midpoint would leave behind: c has to go between a and b with no room.
      await env.DB.prepare('UPDATE items SET rank = ?2 WHERE project_slug = ?1 AND number = ?3')
        .bind(slug, 5, a)
        .run();
      await env.DB.prepare('UPDATE items SET rank = ?2 WHERE project_slug = ?1 AND number = ?3')
        .bind(slug, 6, b)
        .run();
      const item = await items().findByNumber(slug, c);
      // After the rebalance a = 1024, b = 2048, c = 3072: c goes between a and b at their midpoint.
      const plan: QueuePlan = { kind: 'move', rank: 1536, neighbour: null, rebalance: true };
      expect(await items().reorder(item?.id ?? 0, 9, 3 * RANK_GAP, plan, OWNER_ACTOR, LATER)).toBe('stale');
      expect((await items().ranksOf(slug)).map((row) => [row.number, row.rank])).toEqual([
        [a, 5],
        [b, 6],
        [c, 3 * RANK_GAP],
      ]);
      expect(await items().reorder(item?.id ?? 0, 1, 3 * RANK_GAP, plan, OWNER_ACTOR, LATER)).toBe('ok');
      expect((await items().ranksOf(slug)).map((row) => [row.number, row.rank])).toEqual([
        [a, RANK_GAP],
        [c, 1536],
        [b, 2 * RANK_GAP],
      ]);
    });
  });

  it('lists in queue order with filters and a cursor, without bodies', async () => {
    const { slug } = await seedTrackerProject();
    await new SprintsRepo(env.DB).create(slug, 1, { dueOn: '2026-11-17', description: '', at: AT });
    const sprint = await new SprintsRepo(env.DB).findByNumber(slug, 1);
    const a = await create(slug, { kind: 'bug', severity: 'high' });
    const b = await create(slug, { flags: ['security'], sprint: { id: sprint?.id ?? 0, number: 1 } });
    const c = await create(slug, { status: 'done' });

    const open = await items().list(slug, { state: 'open' }, 0, 1);
    expect(open.items.map((item) => item.number)).toEqual([a]);
    expect(open.next).toBe(a);
    expect('body' in (open.items[0] ?? {})).toBe(false);
    const rest = await items().list(slug, { state: 'open' }, a, 1);
    expect(rest).toMatchObject({ items: [{ number: b, sprintNumber: 1, flags: ['security'] }], next: null });

    const numbersOf = async (filter: Parameters<ItemsRepo['list']>[1]) =>
      (await items().list(slug, filter, 0, 100)).items.map((item) => item.number);
    await expect(numbersOf({ state: 'closed' })).resolves.toEqual([c]);
    await expect(numbersOf({ state: 'all' })).resolves.toEqual([a, b, c]);
    await expect(numbersOf({ state: 'all', kind: 'bug', severity: 'high' })).resolves.toEqual([a]);
    await expect(numbersOf({ state: 'all', sprint: 1 })).resolves.toEqual([b]);
    await expect(numbersOf({ state: 'all', sprint: 'none' })).resolves.toEqual([a, c]);
    await expect(numbersOf({ state: 'all', flag: 'security' })).resolves.toEqual([b]);
    await expect(numbersOf({ state: 'all', status: 'done' })).resolves.toEqual([c]);
  });

  it('refuses INSERT OR REPLACE / REPLACE INTO over an item or an event, keeping plain inserts working', async () => {
    const { slug } = await seedTrackerProject();
    const number = await create(slug);
    const item = await items().findByNumber(slug, number);
    const id = item?.id ?? 0;
    const [event] = await events().list(id, 0, 1);
    for (const verb of ['INSERT OR REPLACE INTO', 'REPLACE INTO']) {
      await expect(
        env.DB.prepare(
          `${verb} items (id, project_slug, number, kind, status, title, created_by_kind, created_by, created_at, updated_at)
           VALUES (?1, ?2, ?3, 'bug', 'proposed', 'Replaced', 'owner', 'owner', ?4, ?4)`,
        )
          .bind(id, slug, number, AT)
          .run(),
      ).rejects.toThrow(/never deleted/);
      // Through the UNIQUE (project_slug, number) with a fresh id.
      await expect(
        env.DB.prepare(
          `${verb} items (project_slug, number, kind, status, title, created_by_kind, created_by, created_at, updated_at)
           VALUES (?1, ?2, 'bug', 'proposed', 'Replaced', 'owner', 'owner', ?3, ?3)`,
        )
          .bind(slug, number, AT)
          .run(),
      ).rejects.toThrow(/never deleted/);
      await expect(
        env.DB.prepare(
          `${verb} item_events (id, item_id, at, actor_kind, actor, kind) VALUES (?1, ?2, ?3, 'owner', 'x', 'edited')`,
        )
          .bind(event?.id ?? 0, id, AT)
          .run(),
      ).rejects.toThrow(/append-only/);
    }
    await expect(items().findByNumber(slug, number)).resolves.toMatchObject({
      title: `Item ${String(number)}`,
    });
    expect(await events().list(id, 0, 10)).toEqual([event]);
    await expect(create(slug)).resolves.toBe(number + 1);
  });

  it('never deletes an item, and its events can be neither changed nor deleted', async () => {
    const { slug } = await seedTrackerProject();
    const number = await create(slug);
    await expect(
      env.DB.prepare('DELETE FROM items WHERE project_slug = ?1 AND number = ?2').bind(slug, number).run(),
    ).rejects.toThrow(/never deleted/);
    await expect(env.DB.prepare("UPDATE item_events SET actor = 'someone'").run()).rejects.toThrow(
      /append-only/,
    );
    await expect(env.DB.prepare('DELETE FROM item_events').run()).rejects.toThrow(/append-only/);
  });

  it('scrubs the text of the created and edited events of one item, counts them and records the scrub', async () => {
    const { slug } = await seedTrackerProject();
    const number = await create(slug, { title: 'Leaked' });
    const other = await create(slug, { title: 'Untouched' });
    const item = await items().findByNumber(slug, number);
    if (item === null) {
      throw new Error('no item');
    }
    await items().update(
      item.id,
      1,
      { title: 'Clean', status: 'proposed' },
      { add: [], remove: [] },
      OWNER_ACTOR,
      [{ kind: 'edited', before: { title: 'Leaked' }, after: { title: 'Clean' } }],
      LATER,
    );

    const first = await events().scrub(item.id, OWNER_ACTOR, LATER);
    expect(first.masked).toBe(2);
    const trail = await events().list(item.id, 0, 10);
    expect(trail.map((event) => [event.kind, event.before, event.after])).toEqual([
      ['created', null, expect.objectContaining({ title: '[scrubbed]', kind: 'feature' })],
      ['edited', { title: '[scrubbed]' }, { title: '[scrubbed]' }],
      ['scrubbed', null, { events: 2, fields: ['title', 'body'] }],
    ]);
    expect(await events().find(item.id, first.eventId)).toMatchObject({
      kind: 'scrubbed',
      actorKind: 'owner',
    });
    expect((await events().scrub(item.id, OWNER_ACTOR, LATER)).masked).toBe(0);

    const otherItem = await items().findByNumber(slug, other);
    expect((await events().list(otherItem?.id ?? 0, 0, 10))[0]?.after).toMatchObject({ title: 'Untouched' });
    expect(await events().find(otherItem?.id ?? 0, first.eventId)).toBeNull();
  });

  // #462: the one update is the owner's scrub, which migration 0019's trigger confines to masking title and body.
  it('exposes no update or delete for events but the scrub (append-only in the repo API too)', () => {
    const methods = Object.getOwnPropertyNames(ItemEventsRepo.prototype).filter(
      (name) => name !== 'constructor',
    );
    // #445: `prLinkStatement` appends a `pr-linked` event and `findPrLink` reads one; #529: `linkPr` appends one too.
    // #780 S4: `linkedPullRequestsOf` reads the links of many items. #1553: `hasTextByOthers` reads whether anyone but
    // the owner wrote the item's text. None changes a row.
    expect(methods.sort()).toEqual([
      'find',
      'findPrLink',
      'hasTextByOthers',
      'linkPr',
      'linkedPullRequestsOf',
      'list',
      'prLinkStatement',
      'scrub',
    ]);
  });

  it('reads the pull requests linked to many items in one query, each once, with the mirror state (#780 S4)', async () => {
    const { slug } = await seedTrackerProject();
    const first = await seedTrackerItem(slug, 1);
    const second = await seedTrackerItem(slug, 2);
    await seedTrackerItem(slug, 3);
    const events = new ItemEventsRepo(env.DB);
    const link = (number: number) => ({
      number,
      url: `https://github.com/acme/x/pull/${String(number)}`,
      headRef: 'f/x',
    });
    await events.linkPr(first, link(57), JOB_ACTOR, AT);
    await events.linkPr(first, link(58), JOB_ACTOR, AT);
    await events.linkPr(second, link(57), JOB_ACTOR, AT);
    await env.DB.prepare(
      `INSERT INTO pull_requests (project_slug, external_id, number, title, head_ref, head_sha, base_ref, state, url,
         updated_at, synced_at)
       VALUES (?1, '57', 57, 'PR', 'f/x', ?2, 'dev', 'merged', 'https://github.com/acme/x/pull/57', ?3, ?3)`,
    )
      .bind(slug, 'a'.repeat(40), AT)
      .run();

    expect(await events.linkedPullRequestsOf(slug, [1, 2, 3, 99])).toEqual([
      { item: 1, number: 57, state: 'merged' },
      { item: 1, number: 58, state: null },
      { item: 2, number: 57, state: 'merged' },
    ]);
    expect(await events.linkedPullRequestsOf(slug, [])).toEqual([]);
    expect(await events.linkedPullRequestsOf('other-project', [1])).toEqual([]);
  });

  it('links a pull request once: a second link of the same number writes nothing of its batch (#529)', async () => {
    const { slug } = await seedTrackerProject();
    const itemId = await seedTrackerItem(slug, 1);
    const events = new ItemEventsRepo(env.DB);
    const link = { number: 57, url: 'https://github.com/acme/x/pull/57', headRef: 'feature/x' };
    const marker = (n: number) =>
      env.DB.prepare(
        `INSERT INTO item_events (item_id, at, actor_kind, actor, kind, after) VALUES (?1, ?2, 'job', 'dev', 'commented', ?3)`,
      ).bind(itemId, AT, JSON.stringify({ marker: n }));
    expect(await events.linkPr(itemId, link, JOB_ACTOR, AT, [marker(1)])).toBe(true);
    expect(await events.linkPr(itemId, { ...link, headRef: 'feature/y' }, JOB_ACTOR, AT, [marker(2)])).toBe(
      false,
    );
    // Another number on the same item, and the same number on another item, are links of their own.
    expect(await events.linkPr(itemId, { ...link, number: 58 }, JOB_ACTOR, AT)).toBe(true);
    const other = await seedTrackerItem(slug, 2);
    expect(await events.linkPr(other, link, JOB_ACTOR, AT)).toBe(true);
    const { results } = await env.DB.prepare(
      `SELECT kind, after FROM item_events WHERE item_id = ?1 AND kind IN ('pr-linked', 'commented') ORDER BY id`,
    )
      .bind(itemId)
      .all<{ kind: string; after: string }>();
    expect(results.map((row) => [row.kind, JSON.parse(row.after) as unknown])).toEqual([
      ['pr-linked', link],
      ['commented', { marker: 1 }],
      ['pr-linked', { ...link, number: 58 }],
    ]);
  });

  it('lists the items a pull request is linked to, once each, closed ones included (#627)', async () => {
    const { slug } = await seedTrackerProject();
    const other = await seedTrackerProject();
    const linked = await create(slug, { flags: ['security'] });
    const done = await create(slug, { status: 'done' });
    const unlinked = await create(slug);
    const foreign = await create(other.slug);
    const link = { number: 57, url: 'https://github.com/acme/x/pull/57', headRef: 'feature/x' };
    const idOf = async (project: string, number: number): Promise<number> =>
      (await items().findByNumber(project, number))?.id ?? 0;
    for (const id of [await idOf(slug, linked), await idOf(slug, done), await idOf(other.slug, foreign)]) {
      expect(await events().linkPr(id, link, JOB_ACTOR, AT)).toBe(true);
    }
    expect(await events().linkPr(await idOf(slug, linked), { ...link, number: 58 }, JOB_ACTOR, AT)).toBe(
      true,
    );
    expect(await events().linkPr(await idOf(slug, unlinked), { ...link, number: 58 }, JOB_ACTOR, AT)).toBe(
      true,
    );

    const numbersOf = async (pullRequest: number, after = 0, limit = 100) =>
      (await items().list(slug, { state: 'all', pullRequest }, after, limit)).items.map(
        (item) => item.number,
      );
    await expect(numbersOf(57)).resolves.toEqual([linked, done]);
    await expect(numbersOf(58)).resolves.toEqual([linked, unlinked]);
    await expect(numbersOf(59)).resolves.toEqual([]);
    const first = await items().list(slug, { state: 'all', pullRequest: 57 }, 0, 1);
    expect(first).toMatchObject({ items: [{ number: linked, flags: ['security'] }], next: linked });
    await expect(numbersOf(57, linked, 1)).resolves.toEqual([done]);
  });

  it('appends a pr-linked event and finds it by pull request number (#445)', async () => {
    const { slug } = await seedTrackerProject();
    const itemId = await seedTrackerItem(slug, 1);
    const events = new ItemEventsRepo(env.DB);
    const link = { number: 57, url: 'https://github.com/acme/x/pull/57', headRef: 'feature/x' };
    await env.DB.batch([events.prLinkStatement(itemId, link, JOB_ACTOR, AT)]);
    expect(await events.findPrLink(itemId, 57)).toMatchObject({
      kind: 'pr-linked',
      actorKind: 'job',
      jobId: JOB_ACTOR.jobId,
      before: null,
      after: link,
    });
    expect(await events.findPrLink(itemId, 58)).toBeNull();
  });
});
