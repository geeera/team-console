import { itemEventStatement, type TrackerActor } from './item-events.repo';

/** How far a cycle check walks: deeper chains than this are refused as if they looped. */
export const ITEM_LINK_DEPTH_MAX = 50;

export type ItemLinkKind = 'parent' | 'blocked-by';

/** A linked item: its row id (what a link stores) and its number (what an event and the API name). */
export interface ItemLinkTarget {
  readonly id: number;
  readonly number: number;
}

/** An item's own links; blockers in number order. */
export interface ItemLinksRecord {
  readonly parent: ItemLinkTarget | null;
  readonly blockedBy: readonly ItemLinkTarget[];
}

/** The links as an event records them: item numbers only. */
function numbersOf(links: ItemLinksRecord): { parent: number | null; blockedBy: number[] } {
  return { parent: links.parent?.number ?? null, blockedBy: links.blockedBy.map((target) => target.number) };
}

/** «До цели»'s link facts of a project (#1324), keyed by item number; the reads never recurse. */
export interface GoalLinksRecord {
  /** Per parent: its children and those of them closed (GitHub's sub-issue `completed`). */
  readonly children: ReadonlyMap<number, { readonly done: number; readonly total: number }>;
  /** Per blocked item: its open blockers in number order, with their titles. */
  readonly openBlockers: ReadonlyMap<number, readonly { readonly number: number; readonly title: string }[]>;
}

/**
 * The console tracker's item links (#1324 slice 3, migration 0064): an item's epic and what it waits for. The only
 * writer of `item_links`. A replace is one batch (the old links out, the new in, one `edited` event); a cycle is
 * refused before it (`createsCycle`). Two concurrent writes could still close a loop between them, which costs nothing:
 * no read follows links more than one step.
 */
export class ItemLinksRepo {
  constructor(private readonly db: D1Database) {}

  async linksOf(itemId: number): Promise<ItemLinksRecord> {
    const { results } = await this.db
      .prepare(
        `SELECT l.kind, t.id, t.number FROM item_links l JOIN items t ON t.id = l.target_id
         WHERE l.item_id = ?1 ORDER BY l.kind, t.number`,
      )
      .bind(itemId)
      .all<{ kind: ItemLinkKind; id: number; number: number }>();
    const target = (row: { id: number; number: number }): ItemLinkTarget => ({
      id: row.id,
      number: row.number,
    });
    const parent = results.find((row) => row.kind === 'parent');
    return {
      parent: parent === undefined ? null : target(parent),
      blockedBy: results.filter((row) => row.kind === 'blocked-by').map(target),
    };
  }

  /**
   * Whether linking `itemId` to `targetIds` by `kind` would close a loop: `itemId` is reachable from a target along
   * links of the same kind, within `ITEM_LINK_DEPTH_MAX` steps (a longer chain is treated as a loop).
   */
  async createsCycle(itemId: number, kind: ItemLinkKind, targetIds: readonly number[]): Promise<boolean> {
    if (targetIds.length === 0) {
      return false;
    }
    const row = await this.db
      .prepare(
        `WITH RECURSIVE reach(id, depth) AS (
           SELECT value, 0 FROM json_each(?1)
           UNION
           SELECT l.target_id, reach.depth + 1 FROM item_links l JOIN reach ON l.item_id = reach.id
           WHERE l.kind = ?2 AND reach.depth < ?4
         )
         SELECT EXISTS (SELECT 1 FROM reach WHERE id = ?3) AS loops,
                EXISTS (SELECT 1 FROM reach WHERE depth >= ?4) AS too_deep`,
      )
      .bind(JSON.stringify(targetIds), kind, itemId, ITEM_LINK_DEPTH_MAX)
      .first<{ loops: number; too_deep: number }>();
    return row !== null && (row.loops === 1 || row.too_deep === 1);
  }

  /**
   * Replaces the item's links (`before`, as read) with `after` in one batch with `extra` (the idempotency key's
   * completion), and records the change as an `edited` event with the links before and after, by item number.
   */
  async replace(
    slug: string,
    item: { readonly id: number },
    change: { readonly before: ItemLinksRecord; readonly after: ItemLinksRecord },
    actor: TrackerActor,
    at: string,
    extra: readonly D1PreparedStatement[],
  ): Promise<void> {
    const insert = (targetId: number, kind: ItemLinkKind): D1PreparedStatement =>
      this.db
        .prepare(
          `INSERT INTO item_links (project_slug, item_id, target_id, kind, created_at, created_by_kind)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
        )
        .bind(slug, item.id, targetId, kind, at, actor.kind);
    await this.db.batch([
      this.db.prepare('DELETE FROM item_links WHERE item_id = ?1').bind(item.id),
      ...(change.after.parent === null ? [] : [insert(change.after.parent.id, 'parent')]),
      ...change.after.blockedBy.map((target) => insert(target.id, 'blocked-by')),
      itemEventStatement(
        this.db,
        item,
        actor,
        {
          kind: 'edited',
          before: { links: numbersOf(change.before) },
          after: { links: numbersOf(change.after) },
        },
        at,
      ),
      ...extra,
    ]);
  }

  /** «До цели» (#1324): every epic's children counts and every open blocker of the project, in one batch. */
  async goalLinksOf(slug: string): Promise<GoalLinksRecord> {
    const [children, blockers] = await this.db.batch<{
      parent?: number;
      total?: number;
      done?: number;
      item?: number;
      number?: number;
      title?: string;
    }>([
      this.db
        .prepare(
          `SELECT p.number AS parent, COUNT(*) AS total, SUM(c.closed_at IS NOT NULL) AS done
           FROM item_links l JOIN items p ON p.id = l.target_id JOIN items c ON c.id = l.item_id
           WHERE l.project_slug = ?1 AND l.kind = 'parent' GROUP BY p.number`,
        )
        .bind(slug),
      this.db
        .prepare(
          `SELECT b.number AS item, t.number AS number, t.title AS title
           FROM item_links l JOIN items b ON b.id = l.item_id JOIN items t ON t.id = l.target_id
           WHERE l.project_slug = ?1 AND l.kind = 'blocked-by' AND t.closed_at IS NULL
           ORDER BY b.number, t.number`,
        )
        .bind(slug),
    ]);
    const openBlockers = new Map<number, { number: number; title: string }[]>();
    for (const row of blockers?.results ?? []) {
      if (row.item === undefined || row.number === undefined || row.title === undefined) {
        continue;
      }
      const list = openBlockers.get(row.item) ?? [];
      list.push({ number: row.number, title: row.title });
      openBlockers.set(row.item, list);
    }
    return {
      children: new Map(
        (children?.results ?? []).flatMap((row) =>
          row.parent === undefined
            ? []
            : [[row.parent, { done: row.done ?? 0, total: row.total ?? 0 }] as const],
        ),
      ),
      openBlockers,
    };
  }
}
