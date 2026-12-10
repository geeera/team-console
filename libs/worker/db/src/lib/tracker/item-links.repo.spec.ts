import { env } from 'cloudflare:test';
import { AT, OWNER_ACTOR, seedTrackerItem, seedTrackerProject } from '../../testing/tracker-kit';
import { ItemEventsRepo } from './item-events.repo';
import { ItemLinksRepo, type ItemLinksRecord } from './item-links.repo';

const links = (): ItemLinksRepo => new ItemLinksRepo(env.DB);
const NONE: ItemLinksRecord = { parent: null, blockedBy: [] };

async function seedItems(count: number): Promise<{ slug: string; ids: number[] }> {
  const { slug } = await seedTrackerProject();
  const ids: number[] = [];
  for (let number = 1; number <= count; number += 1) {
    ids.push(await seedTrackerItem(slug, number));
  }
  return { slug, ids };
}

async function link(
  slug: string,
  itemId: number,
  parentId: number | null,
  blockedByIds: readonly number[],
  after: ItemLinksRecord = NONE,
): Promise<void> {
  const before = await links().linksOf(itemId);
  await links().replace(
    slug,
    { id: itemId },
    { parentId, blockedByIds },
    { before, after },
    OWNER_ACTOR,
    AT,
    [],
  );
}

async function close(itemId: number): Promise<void> {
  await env.DB.prepare(
    `UPDATE items SET status = 'done', closed_at = ?2, closed_reason = 'done' WHERE id = ?1`,
  )
    .bind(itemId, AT)
    .run();
}

describe('ItemLinksRepo', () => {
  it('replaces an item’s links and records one edited event with the links before and after', async () => {
    const { slug, ids } = await seedItems(4);
    const [epic, task, blockerA, blockerB] = ids as [number, number, number, number];
    await link(slug, task, epic, [blockerB, blockerA], { parent: 1, blockedBy: [3, 4] });
    expect(await links().linksOf(task)).toEqual({ parent: 1, blockedBy: [3, 4] });

    await link(slug, task, null, [blockerA]);
    expect(await links().linksOf(task)).toEqual({ parent: null, blockedBy: [3] });

    const events = (await new ItemEventsRepo(env.DB).list(task, 0, 10)).filter(
      (event) => event.kind === 'edited',
    );
    expect(events.map((event) => event.before)).toEqual([
      { links: NONE },
      { links: { parent: 1, blockedBy: [3, 4] } },
    ]);
  });

  it('refuses a second parent row and a link to itself at the schema', async () => {
    const { slug, ids } = await seedItems(3);
    const [a, b, c] = ids as [number, number, number];
    await link(slug, c, a, []);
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
    await expect(link(first.slug, first.ids[0] as number, null, [second.ids[0] as number])).rejects.toThrow(
      /FOREIGN KEY/,
    );
  });

  it('finds a loop along links of the same kind only', async () => {
    const { slug, ids } = await seedItems(3);
    const [a, b, c] = ids as [number, number, number];
    // a waits for b, b waits for c.
    await link(slug, a, null, [b]);
    await link(slug, b, null, [c]);
    expect(await links().createsCycle(c, 'blocked-by', [a])).toBe(true);
    expect(await links().createsCycle(c, 'parent', [a])).toBe(false);
    expect(await links().createsCycle(a, 'blocked-by', [c])).toBe(false);
    expect(await links().createsCycle(a, 'blocked-by', [])).toBe(false);
  });

  it('counts each epic’s children and lists open blockers in number order', async () => {
    const { slug, ids } = await seedItems(5);
    const [epic, childA, childB, blockerA, blockerB] = ids as [number, number, number, number, number];
    await link(slug, childA, epic, [blockerB, blockerA]);
    await link(slug, childB, epic, [blockerA]);
    await close(childB);
    await close(blockerA);

    const goal = await links().goalLinksOf(slug);
    expect(goal.children).toEqual(new Map([[1, { done: 1, total: 2 }]]));
    expect(goal.openBlockers).toEqual(new Map([[2, [{ number: 5, title: 'Item 5' }]]]));
  });

  it('reads nothing for a project without links', async () => {
    const { slug } = await seedItems(1);
    const goal = await links().goalLinksOf(slug);
    expect(goal.children.size).toBe(0);
    expect(goal.openBlockers.size).toBe(0);
  });
});
