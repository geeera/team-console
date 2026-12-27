import { env } from 'cloudflare:test';
import { ITEM_BLOCKED_BY_MAX } from '@shared/contracts';
import { AT, OWNER_ACTOR, seedTrackerItem, seedTrackerProject } from '../../testing/tracker-kit';
import { ItemEventsRepo } from './item-events.repo';
import {
  ITEM_LINK_DEPTH_MAX,
  ItemLinksRepo,
  itemLinksTextSql,
  type ItemLinkKind,
  type ItemLinksRecord,
  type ItemLinkTarget,
} from './item-links.repo';

const links = (): ItemLinksRepo => new ItemLinksRepo(env.DB);
const NONE = { parent: null, blockedBy: [] };

async function seedItems(count: number): Promise<{ slug: string; ids: number[] }> {
  const { slug } = await seedTrackerProject();
  const ids: number[] = [];
  for (let number = 1; number <= count; number += 1) {
    ids.push(await seedTrackerItem(slug, number));
  }
  return { slug, ids };
}

/** The id and number of item row `id`. */
async function targetOf(id: number): Promise<ItemLinkTarget> {
  const row = await env.DB.prepare('SELECT id, number FROM items WHERE id = ?1')
    .bind(id)
    .first<ItemLinkTarget>();
  if (row === null) {
    throw new Error('the seeded item is missing');
  }
  return { id: row.id, number: row.number };
}

/** One change as the route makes it; `record` defaults to the links read now, before and after alike. */
async function change(
  slug: string,
  itemId: number,
  kind: ItemLinkKind,
  targetId: number,
  isAdd = true,
  record: { before: ItemLinksRecord; after: ItemLinksRecord } | null = null,
): Promise<void> {
  const before = await links().linksOf(itemId);
  await links().change(
    slug,
    { id: itemId },
    { kind, target: await targetOf(targetId), isAdd },
    record ?? { before, after: before },
    OWNER_ACTOR,
    AT,
    [],
  );
}

const numbers = (record: ItemLinksRecord) => ({
  parent: record.parent?.number ?? null,
  blockedBy: record.blockedBy.map((target) => target.number),
});

async function close(itemId: number): Promise<void> {
  await env.DB.prepare(
    `UPDATE items SET status = 'done', closed_at = ?2, closed_reason = 'done' WHERE id = ?1`,
  )
    .bind(itemId, AT)
    .run();
}

async function editsOf(itemId: number) {
  return (await new ItemEventsRepo(env.DB).list(itemId, 0, 20)).filter((event) => event.kind === 'edited');
}

describe('ItemLinksRepo', () => {
  it('adds, replaces and removes links row by row, with one edited event each', async () => {
    const { slug, ids } = await seedItems(5);
    const [epic, task, blockerA, blockerB, otherEpic] = ids as [number, number, number, number, number];
    await change(slug, task, 'parent', epic);
    await change(slug, task, 'blocked-by', blockerB);
    await change(slug, task, 'blocked-by', blockerA);
    expect(numbers(await links().linksOf(task))).toEqual({ parent: 1, blockedBy: [3, 4] });

    await change(slug, task, 'parent', otherEpic);
    await change(slug, task, 'blocked-by', blockerB, false);
    expect(numbers(await links().linksOf(task))).toEqual({ parent: 5, blockedBy: [3] });
    expect(await editsOf(task)).toHaveLength(5);
  });

  it('records the links before and after as item numbers', async () => {
    const { slug, ids } = await seedItems(2);
    const [epic, task] = ids as [number, number];
    const after = { parent: await targetOf(epic), blockedBy: [] };
    await change(slug, task, 'parent', epic, true, { before: NONE, after });
    const [event] = await editsOf(task);
    expect([event?.before, event?.after]).toEqual([{ links: NONE }, { links: { parent: 1, blockedBy: [] } }]);
  });

  it('keeps every change made from the same stale read', async () => {
    const { slug, ids } = await seedItems(4);
    const [task, epic, blockerA, blockerB] = ids as [number, number, number, number];
    const stale = await links().linksOf(task);
    const write = async (kind: ItemLinkKind, targetId: number) =>
      links().change(
        slug,
        { id: task },
        { kind, target: await targetOf(targetId), isAdd: true },
        { before: stale, after: stale },
        OWNER_ACTOR,
        AT,
        [],
      );
    await write('parent', epic);
    await write('blocked-by', blockerA);
    await write('blocked-by', blockerB);
    // A repeat of an existing blocker is no error and no second row.
    await write('blocked-by', blockerB);
    expect(numbers(await links().linksOf(task))).toEqual({ parent: 2, blockedBy: [3, 4] });
  });

  it('never inserts a blocker beyond the cap', async () => {
    const { slug, ids } = await seedItems(ITEM_BLOCKED_BY_MAX + 2);
    const [task, ...others] = ids as [number, ...number[]];
    for (const other of others) {
      await change(slug, task, 'blocked-by', other);
    }
    expect((await links().linksOf(task)).blockedBy).toHaveLength(ITEM_BLOCKED_BY_MAX);
  });

  it('refuses a second parent row and a link to itself at the schema', async () => {
    const { slug, ids } = await seedItems(3);
    const [a, b, c] = ids as [number, number, number];
    await change(slug, c, 'parent', a);
    const insert = (item: number, target: number, kind: string) =>
      env.DB.prepare(
        `INSERT INTO item_links (project_slug, item_id, target_id, kind, created_at, created_by_kind)
         VALUES (?1, ?2, ?3, ?4, ?5, 'owner')`,
      )
        .bind(slug, item, target, kind, AT)
        .run();
    await expect(insert(c, b, 'parent')).rejects.toThrow(/UNIQUE/);
    await expect(insert(c, c, 'blocked-by')).rejects.toThrow(/CHECK/);
  });

  it('refuses a link across projects at the schema', async () => {
    const first = await seedItems(1);
    const second = await seedItems(1);
    await expect(
      change(first.slug, first.ids[0] as number, 'blocked-by', second.ids[0] as number),
    ).rejects.toThrow(/FOREIGN KEY/);
  });

  it('finds a loop along links of the same kind only', async () => {
    const { slug, ids } = await seedItems(3);
    const [a, b, c] = ids as [number, number, number];
    // a waits for b, b waits for c.
    await change(slug, a, 'blocked-by', b);
    await change(slug, b, 'blocked-by', c);
    expect(await links().loopOf(c, 'blocked-by', a)).toBe('loop');
    expect(await links().loopOf(c, 'parent', a)).toBeNull();
    expect(await links().loopOf(a, 'blocked-by', c)).toBeNull();
  });

  it('walks a chain up to the limit and says too-deep past it', async () => {
    const { slug, ids } = await seedItems(ITEM_LINK_DEPTH_MAX + 3);
    const [outside, ...chain] = ids as [number, ...number[]];
    // Each chain item's epic is the next one; `outside` is in no link, so no walk ever finds it.
    for (let index = 0; index < chain.length - 1; index += 1) {
      await change(slug, chain[index] as number, 'parent', chain[index + 1] as number);
    }
    // ITEM_LINK_DEPTH_MAX - 1 steps to the chain's end: walked to the end, no loop.
    const withinReach = chain[chain.length - ITEM_LINK_DEPTH_MAX] as number;
    expect(await links().loopOf(outside, 'parent', withinReach)).toBeNull();
    // ITEM_LINK_DEPTH_MAX + 1 steps: the walk stops before the end.
    expect(await links().loopOf(outside, 'parent', chain[0] as number)).toBe('too-deep');
  });

  it('counts each epic’s children and lists open blockers in number order', async () => {
    const { slug, ids } = await seedItems(5);
    const [epic, childA, childB, blockerA, blockerB] = ids as [number, number, number, number, number];
    await change(slug, childA, 'parent', epic);
    await change(slug, childA, 'blocked-by', blockerB);
    await change(slug, childA, 'blocked-by', blockerA);
    await change(slug, childB, 'parent', epic);
    await change(slug, childB, 'blocked-by', blockerA);
    await close(childB);
    await close(blockerA);

    const goal = await links().goalLinksOf(slug);
    expect(goal.children).toEqual(new Map([[1, { done: 1, total: 2 }]]));
    expect(goal.openBlockers).toEqual(new Map([[2, [{ number: 5, title: 'Item 5' }]]]));
  });

  it('names an item’s links in both directions, each side through an index', async () => {
    const { slug, ids } = await seedItems(5);
    const [item, epic, child, blocked, other] = ids as [number, number, number, number, number];
    const sql = `SELECT ${itemLinksTextSql('?1')} AS links`;
    const textOf = async (): Promise<unknown> =>
      JSON.parse((await env.DB.prepare(sql).bind(item).first<string>('links')) ?? 'null') as unknown;
    expect(await textOf()).toEqual([]);
    await change(slug, item, 'parent', epic);
    await change(slug, child, 'parent', item);
    await change(slug, blocked, 'blocked-by', item);
    await change(slug, other, 'blocked-by', blocked);
    expect(await textOf()).toEqual([
      `blocked-by<${String(blocked)}`,
      `parent<${String(child)}`,
      `parent>${String(epic)}`,
    ]);

    const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .bind(item)
      .all<{ detail: string }>();
    const plan = results.map((row) => row.detail).join('\n');
    expect(plan).toContain('item_links_target (project_slug=? AND kind=? AND target_id=?)');
    expect(plan).not.toMatch(/SCAN item_links/);
  });

  it('reads nothing for a project without links', async () => {
    const { slug } = await seedItems(1);
    const goal = await links().goalLinksOf(slug);
    expect(goal.children.size).toBe(0);
    expect(goal.openBlockers.size).toBe(0);
  });
});
