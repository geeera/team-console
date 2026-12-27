import { ITEM_BLOCKED_BY_MAX } from '@shared/contracts';
import { itemEventStatement, type TrackerActor } from './item-events.repo';

/**
 * The item's links in both directions as one canonical JSON text, for a write that must see them unchanged (#1553
 * slice 4): its parent and blockers, its children and the items it blocks. The second half names the project and the
 * kinds so that it seeks `item_links_target`.
 */
export const itemLinksTextSql = (itemId: string): string =>
  `(SELECT json_group_array(link) FROM (
     SELECT link FROM (
       SELECT kind || '>' || target_id AS link FROM item_links WHERE item_id = ${itemId}
       UNION ALL
       SELECT kind || '<' || item_id AS link FROM item_links
       WHERE project_slug = (SELECT project_slug FROM items WHERE id = ${itemId})
         AND kind IN ('parent', 'blocked-by') AND target_id = ${itemId}
     ) ORDER BY link
   ))`;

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
 * writer of `item_links`. Each change touches its own row only (a new parent replaces the parent row, a blocker is
 * one row), so two concurrent changes of one item never overwrite each other. A loop is refused before the write
 * (`loopOf`); two concurrent writes could still close one between them, which costs nothing: no read follows links
 * more than one step.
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
   * Whether linking `itemId` to `targetId` by `kind` would close a loop: `itemId` is reachable from the target along
   * links of the same kind. `too-deep` when the chain from the target reaches `ITEM_LINK_DEPTH_MAX` steps, so
   * the walk stopped before it could tell.
   */
  async loopOf(itemId: number, kind: ItemLinkKind, targetId: number): Promise<'loop' | 'too-deep' | null> {
    const row = await this.db
      .prepare(
        `WITH RECURSIVE reach(id, depth) AS (
           SELECT ?1, 0
           UNION
           SELECT l.target_id, reach.depth + 1 FROM item_links l JOIN reach ON l.item_id = reach.id
           WHERE l.kind = ?2 AND reach.depth < ?4
         )
         SELECT EXISTS (SELECT 1 FROM reach WHERE id = ?3) AS loops,
                EXISTS (SELECT 1 FROM reach WHERE depth >= ?4) AS too_deep`,
      )
      .bind(targetId, kind, itemId, ITEM_LINK_DEPTH_MAX)
      .first<{ loops: number; too_deep: number }>();
    if (row?.loops === 1) {
      return 'loop';
    }
    return row?.too_deep === 1 ? 'too-deep' : null;
  }

  /**
   * Adds or removes one link of the item in one batch with `extra` (the idempotency key's completion), and records
   * the change as an `edited` event with the links before and after (as the caller read and computed them), by item
   * number. A blocker beyond `ITEM_BLOCKED_BY_MAX` or one already there is not inserted, so a race never exceeds the
   * cap or fails the batch.
   */
  async change(
    slug: string,
    item: { readonly id: number },
    link: { readonly kind: ItemLinkKind; readonly target: ItemLinkTarget; readonly isAdd: boolean },
    record: { readonly before: ItemLinksRecord; readonly after: ItemLinksRecord },
    actor: TrackerActor,
    at: string,
    extra: readonly D1PreparedStatement[],
  ): Promise<void> {
    await this.db.batch([
      ...this.linkStatements(slug, item.id, link, actor, at),
      itemEventStatement(
        this.db,
        item,
        actor,
        {
          kind: 'edited',
          before: { links: numbersOf(record.before) },
          after: { links: numbersOf(record.after) },
        },
        at,
      ),
      ...extra,
    ]);
  }

  private linkStatements(
    slug: string,
    itemId: number,
    link: { readonly kind: ItemLinkKind; readonly target: ItemLinkTarget; readonly isAdd: boolean },
    actor: TrackerActor,
    at: string,
  ): D1PreparedStatement[] {
    if (!link.isAdd) {
      return [
        this.db
          .prepare('DELETE FROM item_links WHERE item_id = ?1 AND kind = ?2 AND target_id = ?3')
          .bind(itemId, link.kind, link.target.id),
      ];
    }
    if (link.kind === 'parent') {
      return [
        this.db.prepare(`DELETE FROM item_links WHERE item_id = ?1 AND kind = 'parent'`).bind(itemId),
        this.db
          .prepare(
            `INSERT INTO item_links (project_slug, item_id, target_id, kind, created_at, created_by_kind)
             VALUES (?1, ?2, ?3, 'parent', ?4, ?5)`,
          )
          .bind(slug, itemId, link.target.id, at, actor.kind),
      ];
    }
    return [
      this.db
        .prepare(
          `INSERT INTO item_links (project_slug, item_id, target_id, kind, created_at, created_by_kind)
           SELECT ?1, ?2, ?3, 'blocked-by', ?4, ?5
           WHERE (SELECT COUNT(*) FROM item_links WHERE item_id = ?2 AND kind = 'blocked-by') < ?6
           ON CONFLICT DO NOTHING`,
        )
        .bind(slug, itemId, link.target.id, at, actor.kind, ITEM_BLOCKED_BY_MAX),
    ];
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
