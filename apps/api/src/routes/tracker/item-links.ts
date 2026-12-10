import { Hono } from 'hono';
import {
  ITEM_BLOCKED_BY_MAX,
  isItemLinkKind,
  itemKeyOf,
  itemNumberOfKey,
  type ItemLinkKindDto,
  type ItemLinksDto,
} from '@shared/contracts';
import { problem, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import {
  ITEM_LINK_DEPTH_MAX,
  ItemLinksRepo,
  ItemsRepo,
  type ItemLinksRecord,
  type ItemLinkTarget,
  type ItemRecord,
  type TrackerProject,
} from '@worker/db';
import { trackerAccess } from '../../auth/tracker-access.middleware';
import type { ApiEnv } from '../../env';
import { invalid, itemClosed, itemOf, keyPrefixOf, trackerProjectOf } from '../../tracker/context';
import { SMALL_WRITE_MAX_BYTES, writeLimit } from '../../tracker/http';
import { idempotent } from '../../tracker/idempotency';
import { trackerWriteContextOf } from '../../tracker/write-context';

type Context = WorkerContext<ApiEnv>;

const PATH = '/:slug/items/:key/links/:kind/:target';

function linksDtoOf(project: TrackerProject, links: ItemLinksRecord): ItemLinksDto {
  const key = (target: ItemLinkTarget): string => itemKeyOf(keyPrefixOf(project), target.number);
  return { parent: links.parent === null ? null : key(links.parent), blockedBy: links.blockedBy.map(key) };
}

async function linksResponse(c: Context, project: TrackerProject, itemId: number): Promise<Response> {
  c.header('Cache-Control', 'no-store');
  return c.json(linksDtoOf(project, await new ItemLinksRepo(c.env.DB).linksOf(itemId)), 200);
}

/** The `:kind` and `:target` of a link path: the target is an item of the same project other than `item`. */
async function linkOf(
  c: Context,
  project: TrackerProject,
  item: ItemRecord,
): Promise<{ readonly kind: ItemLinkKindDto; readonly target: ItemLinkTarget } | Response> {
  const kind = c.req.param('kind');
  if (!isItemLinkKind(kind)) {
    return invalid(c, 'item-link-invalid', 'kind', 'A link is parent or blocked-by');
  }
  const number = itemNumberOfKey(c.req.param('target') ?? '', project.keyPrefix ?? '');
  if (number === null || number === 'other-project') {
    return invalid(
      c,
      'item-link-invalid',
      'target',
      'target must name an item of this project (TC-12 or 12)',
    );
  }
  if (number === item.number) {
    return invalid(c, 'item-link-invalid', 'target', 'An item is never linked to itself');
  }
  const target = await new ItemsRepo(c.env.DB).findByNumber(project.slug, number);
  if (target === null) {
    return invalid(c, 'item-link-invalid', 'target', 'target is not an item of this project');
  }
  return { kind, target: { id: target.id, number: target.number } };
}

function loopDetail(kind: ItemLinkKindDto, loop: 'loop' | 'too-deep'): string {
  if (loop === 'too-deep') {
    return `The target's chain of links is ${String(ITEM_LINK_DEPTH_MAX)} steps or longer`;
  }
  return kind === 'parent'
    ? 'The target is already below this item'
    : 'The target already waits for this item';
}

/** The links after adding (`PUT`) or removing (`DELETE`) one; `null` when they would not change. */
function nextLinks(
  links: ItemLinksRecord,
  kind: ItemLinkKindDto,
  target: ItemLinkTarget,
  isAdd: boolean,
): ItemLinksRecord | null {
  if (kind === 'parent') {
    const isLinked = links.parent?.id === target.id;
    if (isAdd === isLinked) {
      return null;
    }
    return { ...links, parent: isAdd ? target : null };
  }
  const isLinked = links.blockedBy.some((blocker) => blocker.id === target.id);
  if (isAdd === isLinked) {
    return null;
  }
  const blockedBy = isAdd
    ? [...links.blockedBy, target].sort((a, b) => a.number - b.number)
    : links.blockedBy.filter((blocker) => blocker.id !== target.id);
  return { ...links, blockedBy };
}

/**
 * Item links on the console tracker (#1324): an item's epic (`parent`, one at most) and the items it waits for
 * (`blocked-by`, at most `ITEM_BLOCKED_BY_MAX`). «До цели» reads epics' progress and blockers from these, never from
 * free text. `PUT` adds a link (a new parent replaces the old one), `DELETE` removes it; both answer the item's links
 * after the change, and a change that changes nothing writes nothing. A link that closes a loop of its kind is 422
 * `item-link-cycle`. Writes follow the item-write row: the owner and the project's jobs, with an `Idempotency-Key`
 * and one `edited` event per change.
 */
export function createTrackerItemLinkRoutes(): Hono<WorkerHonoEnv<ApiEnv>> {
  const guard = {
    read: trackerAccess('GET /api/v1/projects/:slug/items/:key/links'),
    add: trackerAccess('PUT /api/v1/projects/:slug/items/:key/links/:kind/:target'),
    remove: trackerAccess('DELETE /api/v1/projects/:slug/items/:key/links/:kind/:target'),
  };

  const change = (isAdd: boolean) => async (c: Context) => {
    const context = await trackerWriteContextOf(c);
    if (context instanceof Response) {
      return context;
    }
    const { project, actor, write } = context;
    const repo = new ItemLinksRepo(c.env.DB);
    return idempotent(
      c,
      write,
      async (ref) => linksResponse(c, project, Number(ref)),
      async (complete) => {
        const item = await itemOf(c, project);
        if (item instanceof Response) {
          return item;
        }
        const link = await linkOf(c, project, item);
        if (link instanceof Response) {
          return link;
        }
        if (item.closedAt !== null) {
          return itemClosed(c);
        }
        const before = await repo.linksOf(item.id);
        const after = nextLinks(before, link.kind, link.target, isAdd);
        if (after === null) {
          await c.env.DB.batch([complete(200, 'item', { value: String(item.id) })]);
          return linksResponse(c, project, item.id);
        }
        if (after.blockedBy.length > ITEM_BLOCKED_BY_MAX) {
          return invalid(
            c,
            'item-link-invalid',
            'target',
            `An item waits for at most ${String(ITEM_BLOCKED_BY_MAX)} items`,
          );
        }
        const loop = isAdd ? await repo.loopOf(item.id, link.kind, link.target.id) : null;
        if (loop !== null) {
          return problem(c, {
            type: 'item-link-cycle',
            title: 'The link closes a loop',
            status: 422,
            detail: loopDetail(link.kind, loop),
          });
        }
        await repo.change(
          project.slug,
          item,
          { ...link, isAdd },
          { before, after },
          actor,
          new Date().toISOString(),
          [complete(200, 'item', { value: String(item.id) })],
        );
        c.get('logger').info('tracker item links changed', {
          slug: project.slug,
          number: item.number,
          kind: link.kind,
          target: link.target.number,
          added: isAdd,
        });
        return linksResponse(c, project, item.id);
      },
    );
  };

  return new Hono<WorkerHonoEnv<ApiEnv>>()
    .get('/:slug/items/:key/links', guard.read, async (c) => {
      const project = await trackerProjectOf(c);
      if (project instanceof Response) {
        return project;
      }
      const item = await itemOf(c, project);
      if (item instanceof Response) {
        return item;
      }
      return linksResponse(c, project, item.id);
    })
    .put(PATH, guard.add, writeLimit(SMALL_WRITE_MAX_BYTES), change(true))
    .delete(PATH, guard.remove, writeLimit(SMALL_WRITE_MAX_BYTES), change(false));
}
