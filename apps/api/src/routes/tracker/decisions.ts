import { Hono } from 'hono';
import {
  checkCreateDecisionInput,
  instantOf,
  isDecisionCommand,
  itemKeyOf,
  type CreateDecisionInput,
  type DecisionListDto,
  type ProjectDecisionListDto,
} from '@shared/contracts';
import { problem, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import { OwnerDecisionsRepo, type DecisionFilter, type ItemRecord, type TrackerProject } from '@worker/db';
import { wakeAfter } from '@worker/orchestration';
import { trackerAccess } from '../../auth/tracker-access.middleware';
import type { ApiEnv } from '../../env';
import { alreadyAnswered } from '../../owner/decision-binding';
import { invalid, itemOf, keyPrefixOf, trackerProjectOf } from '../../tracker/context';
import { judge, writeDecision } from '../../tracker/decision-judge';
import { decisionDtoOf } from '../../tracker/dto';
import { withOneRetry } from '../../tracker/effect-batch';
import { ASK_WRITE_MAX_BYTES, nextCursor, pageOf, writeLimit } from '../../tracker/http';
import { idempotent, type CompleteKey } from '../../tracker/idempotency';
import { itemReadOf } from '../../tracker/item-reads';
import { trackerWriteContextOf } from '../../tracker/write-context';

type Context = WorkerContext<ApiEnv>;

/** `?since=<UTC instant>&command=<c>` of the decisions feed, each optional, or the 400 `query-invalid` naming it. */
function decisionFilterOf(c: Context): DecisionFilter | Response {
  const since = c.req.query('since');
  const command = c.req.query('command');
  const instant = since === undefined ? null : instantOf(since);
  if (since !== undefined && instant === null) {
    return invalid(c, 'query-invalid', 'since', 'since is an ISO 8601 UTC instant (2026-11-12T10:00:00Z)');
  }
  if (command !== undefined && !isDecisionCommand(command)) {
    return invalid(c, 'query-invalid', 'command', 'command is one of the decision commands');
  }
  return { since: instant, command: command ?? null };
}

async function decide(
  c: Context,
  project: TrackerProject,
  found: ItemRecord,
  input: CreateDecisionInput,
  idempotencyKey: string,
  complete: CompleteKey,
): Promise<Response> {
  const decisions = new OwnerDecisionsRepo(c.env.DB);
  return withOneRetry(c, async () => {
    // Read before the item, so a decision that lands after this read is one the write refuses to follow.
    const newestDecisionId = await decisions.newestIdOf(project.slug, found.id);
    const item = await itemOf(c, project);
    if (item instanceof Response) {
      return item;
    }
    const at = new Date().toISOString();
    const judged = await judge(c, item, input, at);
    if (judged instanceof Response) {
      return judged;
    }
    // `judge` has bound `input.askId` to the open console ask; an imported one never gets here (R7).
    const askId = input.askId;
    const written = await writeDecision(c, {
      project,
      item,
      input,
      judged,
      newestDecisionId,
      idempotencyKey,
      at,
      after: [complete(201, 'decision', { newestDecisionOf: item.id })],
    });
    if (written === 'revision-taken') {
      const revision = judged.choices?.revision ?? '';
      const taken = await decisions.findByRevision(item.id, revision);
      if (taken === null) {
        throw new Error('the revision index refused a decision, yet no decision holds that revision');
      }
      return problem(c, alreadyAnswered({ decisionId: taken.id }, taken.decidedAt));
    }
    if (written === 'overtaken') {
      // Another decision landed on the item meanwhile (the PM chat's card, a second tab): that one stands.
      const newestId = await decisions.newestIdOf(project.slug, item.id);
      const newest =
        newestId === null || newestId === newestDecisionId ? null : await decisions.find(item.id, newestId);
      return newest === null
        ? null
        : problem(c, alreadyAnswered({ decisionId: newest.id }, newest.decidedAt));
    }
    if (written === 'lost-race') {
      return null;
    }
    const recorded = await decisions.findByKey(item.id, idempotencyKey);
    c.get('logger').info('tracker decision recorded', {
      slug: project.slug,
      number: item.number,
      command: input.command,
      answered: askId !== null,
      effect: judged.plan?.events.map((event) => event.kind).join(',') ?? 'none',
    });
    if (recorded === null) {
      return problem(c, { type: 'decision-not-found', title: 'Decision not found', status: 404 });
    }
    // #1035: every owner decision (an `/approve` included) releases a console run waiting for the owner.
    await wakeAfter(c.env.DB, c.get('logger'), project.slug, 'answer', new Date());
    c.header('Cache-Control', 'no-store');
    return c.json(decisionDtoOf(recorded), 201);
  });
}

/**
 * The owner's decisions (#434, ADR 0006 decision 4 and Phase 1a′). Owner-only (the route matrix; a job gets 403);
 * the decision, the answer of its ask, the reversal of a team decision and the item's effects (R5's transition table,
 * `decisionEffectOf`) land in one batch. No `If-Match`: the decision is about the ask, not a version the owner
 * edited; a moved version re-reads once, then 409 `item-changed`. `GET …/decisions` (#445) is the project-wide
 * feed (`backlog reversals`, `demo-page decisions`), oldest first.
 */
export function createTrackerDecisionRoutes(): Hono<WorkerHonoEnv<ApiEnv>> {
  const guard = {
    feed: trackerAccess('GET /api/v1/projects/:slug/decisions'),
    list: trackerAccess('GET /api/v1/projects/:slug/items/:key/decisions'),
    create: trackerAccess('POST /api/v1/projects/:slug/items/:key/decisions'),
  };
  return new Hono<WorkerHonoEnv<ApiEnv>>()
    .get('/:slug/decisions', guard.feed, async (c) => {
      const project = await trackerProjectOf(c);
      if (project instanceof Response) {
        return project;
      }
      const page = pageOf(c);
      if (page instanceof Response) {
        return page;
      }
      const filter = decisionFilterOf(c);
      if (filter instanceof Response) {
        return filter;
      }
      const rows = await new OwnerDecisionsRepo(c.env.DB).listOfProject(
        project.slug,
        filter,
        page.after,
        page.limit + 1,
      );
      const prefix = keyPrefixOf(project);
      const body: ProjectDecisionListDto = {
        decisions: rows.slice(0, page.limit).map((row) => ({
          ...decisionDtoOf(row),
          item: { key: itemKeyOf(prefix, row.itemNumber), number: row.itemNumber },
        })),
        next: nextCursor(rows, page.limit),
      };
      c.header('Cache-Control', 'no-store');
      return c.json(body);
    })

    .get('/:slug/items/:key/decisions', guard.list, async (c) => {
      const read = await itemReadOf(c);
      if (read instanceof Response) {
        return read;
      }
      const rows = await new OwnerDecisionsRepo(c.env.DB).list(
        read.item.id,
        read.page.after,
        read.page.limit + 1,
      );
      const body: DecisionListDto = {
        decisions: rows.slice(0, read.page.limit).map(decisionDtoOf),
        next: nextCursor(rows, read.page.limit),
      };
      c.header('Cache-Control', 'no-store');
      return c.json(body);
    })

    .post('/:slug/items/:key/decisions', guard.create, writeLimit(ASK_WRITE_MAX_BYTES), async (c) => {
      const context = await trackerWriteContextOf(c);
      if (context instanceof Response) {
        return context;
      }
      const { project, write } = context;
      const found = await itemOf(c, project);
      if (found instanceof Response) {
        return found;
      }
      return idempotent(
        c,
        write,
        async (ref, status) => {
          const decision = await new OwnerDecisionsRepo(c.env.DB).find(found.id, Number(ref));
          if (decision === null) {
            return problem(c, { type: 'decision-not-found', title: 'Decision not found', status: 404 });
          }
          c.header('Cache-Control', 'no-store');
          return c.json(decisionDtoOf(decision), status === 201 ? 201 : 200);
        },
        async (complete) => {
          const input = checkCreateDecisionInput(write.body);
          if (!input.ok) {
            return invalid(c, 'decision-invalid', input.field, input.detail);
          }
          return decide(c, project, found, input.value, write.key, complete);
        },
      );
    });
}
