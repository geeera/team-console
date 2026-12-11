import { Hono } from 'hono';
import {
  checkCreateDecisionInput,
  instantOf,
  isDecisionCommand,
  itemKeyOf,
  type CreateDecisionInput,
  type DecisionBinding,
  type DecisionListDto,
  type OwnerCategory,
  type OwnerQuestionDto,
  type ProjectDecisionListDto,
  type Section,
} from '@shared/contracts';
import {
  ANSWERS,
  NEEDS_REASON,
  categoryOf,
  isAnswerCommand,
  isTrustedCreator,
  itemSectionOf,
} from '@shared/owner-grammar';
import { problem, type ProblemInit, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import {
  AsksRepo,
  CommentsRepo,
  DecisionLogRepo,
  ItemLinksRepo,
  OwnerConnectionsRepo,
  isRevisionTaken,
  OwnerDecisionsRepo,
  type AskRecord,
  type DecisionFilter,
  type ItemRecord,
  type NewDecision,
  type TrackerActor,
  type TrackerProject,
} from '@worker/db';
import { ownerQuestionsDtoOf, trackerCategoriesOf } from '@worker/read-models';
import { decisionEffectOf } from '../../auth/policy';
import {
  alreadyAnswered,
  confirmationProblem,
  decidedQuestionsOf,
  isProblemInit,
  revisionProblem,
} from '../../owner/decision-binding';
import { trackerAccess } from '../../auth/tracker-access.middleware';
import type { ApiEnv } from '../../env';
import { invalid, itemOf, keyPrefixOf, trackerProjectOf } from '../../tracker/context';
import { decisionDtoOf, labelsOf } from '../../tracker/dto';
import { withOneRetry, writeWithItemEffect } from '../../tracker/effect-batch';
import { ASK_WRITE_MAX_BYTES, nextCursor, pageOf, writeLimit } from '../../tracker/http';
import { idempotent, type CompleteKey } from '../../tracker/idempotency';
import { planItemUpdate, type ItemUpdatePlan } from '../../tracker/item-change';
import { itemReadOf } from '../../tracker/item-reads';
import { trackerWriteContextOf } from '../../tracker/write-context';
import { wakeAfter } from '@worker/orchestration';
import { entryOfTrackerDecision } from '@worker/decision-log';

type Context = WorkerContext<ApiEnv>;

function commandRefusal(c: Context, detail: string): Response {
  return invalid(c, 'decision-command', 'command', detail);
}

/**
 * The item's inbox section as the read model classifies it (the plugin's grammar, and #1321's owner questions of a
 * team-written body), `null` when closed.
 */
function sectionOfItem(item: ItemRecord): Section | null {
  return item.closedAt === null
    ? itemSectionOf(labelsOf(item), item.kind, item.body, isTrustedCreator(item.createdByKind))
    : null;
}

interface Judged {
  readonly plan: ItemUpdatePlan | null;
  /** #1327: the categories the owner decided under, for the decision log. */
  readonly categories: readonly OwnerCategory[];
  /** #1323: a decision bound to an option card (an approve's choices, or a reject's revision); absent otherwise. */
  readonly choices?: NewDecision['choices'];
}

/** The option card the owner sees on the item as read now (#1321), or `null`: a team-written question's only. */
function liveQuestionsOf(item: ItemRecord, section: Section): OwnerQuestionDto[] | null {
  return section === 'question' && isTrustedCreator(item.createdByKind)
    ? ownerQuestionsDtoOf(item.body)
    : null;
}

/** The categories the owner decides under: the open console ask's, then the item's `owner:*` labels. */
function categoriesOfItem(item: ItemRecord, open: AskRecord | null): OwnerCategory[] {
  return trackerCategoriesOf(
    open !== null && open.source === 'console' ? open.category : null,
    labelsOf(item),
  );
}

/**
 * #1323: a decision on an option card, judged on the item as read now, in the answer route's order: no option card
 * or another revision of it (409 `question-changed`), this revision decided already (409 `already-answered`), choices
 * that do not fit (422 `answer-choices-invalid`), a sensitive category without the confirmation (422
 * `answer-confirmation-required`). An approve gets its questions and choices; a reject binds the revision alone, so
 * the revision is answered once whichever way.
 */
async function judgeBinding(
  c: Context,
  item: ItemRecord,
  section: Section,
  open: AskRecord | null,
  binding: DecisionBinding,
): Promise<NonNullable<NewDecision['choices']> | Response> {
  const live = liveQuestionsOf(item, section);
  const bound = await revisionProblem(live, binding.revision);
  if (isProblemInit(bound)) {
    return problem(c, bound);
  }
  const previous = await new OwnerDecisionsRepo(c.env.DB).findByRevision(item.id, bound.revision);
  if (previous !== null) {
    return problem(c, alreadyAnswered({ decisionId: previous.id }, previous.decidedAt));
  }
  const decided = binding.choices === undefined ? null : decidedQuestionsOf(live ?? [], binding.choices);
  if (isProblemInit(decided)) {
    return problem(c, decided);
  }
  const unconfirmed = confirmationProblem(categoriesOfItem(item, open), binding.confirmed);
  if (unconfirmed !== null) {
    return problem(c, unconfirmed);
  }
  const askCategory = open !== null && open.source === 'console' ? open.category : null;
  return {
    questions: decided,
    revision: bound.revision,
    category: askCategory ?? categoryOf(labelsOf(item)),
  };
}

/**
 * #1323: a plain approve (no `decision`) on an option card of a money, legal, access or release item. The
 * confirmation is a server rule, so only a bound, confirmed decision approves one; a plain approve on any other option
 * card keeps working until every client sends `decision`.
 */
function plainApproveProblem(item: ItemRecord, section: Section, open: AskRecord | null): ProblemInit | null {
  return liveQuestionsOf(item, section) === null
    ? null
    : confirmationProblem(categoriesOfItem(item, open), false);
}

/**
 * Steps 2–6 of the architect note on #434 §5 over the item as read now: the section, the commands it (or its open
 * console ask) accepts, the reason, the ask binding, the reversal, and the effect. A refusal is the problem.
 */
async function judge(
  c: Context,
  item: ItemRecord,
  input: CreateDecisionInput,
  at: string,
): Promise<Judged | Response> {
  const section = sectionOfItem(item);
  if (section === null) {
    return commandRefusal(c, 'This item is not waiting for the owner');
  }
  const open = await new AsksRepo(c.env.DB).findOpen(item.id);
  // #443: a decision names the console ask it answers. Without `askId` the owner may be answering an ask that was
  // replaced (new wording, new commands) between their read and the write, so an open console ask demands it.
  const isAskMissing = input.askId === null && open !== null && open.source === 'console';
  if (isAskMissing || (input.askId !== null && input.askId !== open?.id)) {
    return problem(c, {
      type: 'ask-not-open',
      title: 'The question changed',
      status: 409,
      detail: isAskMissing
        ? 'The item has an open question; send its askId'
        : 'The ask was answered or replaced since it was read; read the item again',
    });
  }
  const allowed = open !== null && open.source === 'console' ? open.commands : ANSWERS[section];
  // `resume` is Phase 4's (`team_state`): the CHECK admits it, the route does not yet.
  if (!isAnswerCommand(input.command) || !allowed.includes(input.command)) {
    return commandRefusal(c, `This item takes ${allowed.join(', ')}`);
  }
  if (input.decision === undefined && input.command === 'approve') {
    const unconfirmed = plainApproveProblem(item, section, open);
    if (unconfirmed !== null) {
      return problem(c, unconfirmed);
    }
  }
  const choices =
    input.decision === undefined ? undefined : await judgeBinding(c, item, section, open, input.decision);
  if (choices instanceof Response) {
    return choices;
  }
  if (NEEDS_REASON.has(input.command) && input.text.trim() === '') {
    return invalid(c, 'decision-invalid', 'text', `${input.command} needs the reason in text`);
  }
  if (open !== null && open.source === 'import') {
    // R7: an imported question is re-confirmed on the cutover screen, never answered as is.
    return problem(c, {
      type: 'ask-imported',
      title: 'An imported question',
      status: 409,
      detail: 'Re-confirm the imported question on the cutover screen first',
    });
  }
  if (input.reversesCommentId !== null) {
    const comment = await new CommentsRepo(c.env.DB).find(item.id, input.reversesCommentId);
    if (
      input.command !== 'reject' ||
      comment === null ||
      comment.kind !== 'decision' ||
      comment.reversedByDecisionId !== null
    ) {
      return invalid(
        c,
        'decision-invalid',
        'reversesCommentId',
        'Only a reject reverses a team decision of this item that is not reversed yet',
      );
    }
  }
  const effect = decisionEffectOf(section, input.command, item);
  const recorded = {
    categories: categoriesOfItem(item, open),
    ...(choices === undefined ? {} : { choices }),
  };
  if (effect === null) {
    return { plan: null, ...recorded };
  }
  const outcome = planItemUpdate(item, effect, undefined, at);
  if (outcome.kind === 'invalid') {
    // The table only names changes `planItemUpdate` accepts; anything else is a bug, never a partial write.
    throw new Error(`decision effect refused: ${outcome.field}`);
  }
  return { plan: outcome.kind === 'change' ? outcome.plan : null, ...recorded };
}

const OWNER: TrackerActor = { kind: 'owner', name: 'owner', jobId: null };

/**
 * #1327: the decision log's entry for this decision, for the decision's own batch, so the log and `owner_decisions`
 * (the authority here) never disagree. The item's parent is read now and is final; the owner is named by their user
 * id (provenance) and the connected login (display).
 */
async function decisionLogStatements(
  c: Context,
  project: TrackerProject,
  item: ItemRecord,
  input: CreateDecisionInput,
  judged: Judged,
  at: string,
): Promise<D1PreparedStatement[]> {
  if (!isAnswerCommand(input.command)) {
    return [];
  }
  const [links, owner] = await Promise.all([
    new ItemLinksRepo(c.env.DB).linksOf(item.id),
    new OwnerConnectionsRepo(c.env.DB).find(c.env.ENVIRONMENT),
  ]);
  const identity = c.get('identity');
  const entry = entryOfTrackerDecision(
    {
      command: input.command,
      text: input.text,
      questions: judged.choices?.questions ?? null,
      revision: judged.choices?.revision ?? null,
      decidedAt: at,
      via: input.via,
    },
    {
      accountId: project.accountId,
      projectSlug: project.slug,
      ownerDecision: { newestOfItem: item.id },
      item: { number: item.number, key: itemKeyOf(keyPrefixOf(project), item.number), title: item.title },
      epicNumber: links.parent?.number ?? null,
      categories: judged.categories,
      decidedBy: {
        kind: 'owner',
        login: owner?.login ?? 'owner',
        userId: identity.kind === 'user' ? identity.userId : null,
      },
    },
  );
  return new DecisionLogRepo(c.env.DB).appendStatements(entry, at);
}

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

/**
 * The decision's batch, or `'revision-taken'` when 0065's UNIQUE index refused it: a concurrent answer to the same
 * revision landed between this request's read and its write (#1323).
 */
async function writeUnlessRevisionTaken(
  db: D1Database,
  item: ItemRecord,
  plan: ItemUpdatePlan | null,
  at: string,
  statements: readonly D1PreparedStatement[],
): Promise<boolean | 'revision-taken'> {
  try {
    return await writeWithItemEffect(db, item, plan, OWNER, at, statements);
  } catch (error: unknown) {
    if (isRevisionTaken(error)) {
      return 'revision-taken';
    }
    throw error;
  }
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
  return withOneRetry(c, async (isRetry) => {
    const item = isRetry ? await itemOf(c, project) : found;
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
    const logged = await decisionLogStatements(c, project, item, input, judged, at);
    const written = await writeUnlessRevisionTaken(c.env.DB, item, judged.plan, at, [
      ...decisions.createStatements(
        project.slug,
        item.id,
        {
          command: input.command,
          text: input.text,
          askId,
          reversesCommentId: input.reversesCommentId,
          via: input.via,
          idempotencyKey,
          ...(judged.choices === undefined ? {} : { choices: judged.choices }),
        },
        OWNER,
        at,
      ),
      ...logged,
      complete(201, 'decision', { newestDecisionOf: item.id }),
    ]);
    if (written === 'revision-taken') {
      const revision = judged.choices?.revision ?? '';
      const taken = await decisions.findByRevision(item.id, revision);
      if (taken === null) {
        throw new Error('the revision index refused a decision, yet no decision holds that revision');
      }
      return problem(c, alreadyAnswered({ decisionId: taken.id }, taken.decidedAt));
    }
    if (!written) {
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
