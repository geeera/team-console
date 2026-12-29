import {
  itemKeyOf,
  type CreateDecisionInput,
  type DecisionBinding,
  type OwnerCategory,
  type OwnerQuestionDto,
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
import { problem, type ProblemInit, type WorkerContext } from '@worker/core';
import {
  AsksRepo,
  CommentsRepo,
  DecisionLogRepo,
  ItemLinksRepo,
  OwnerConnectionsRepo,
  OwnerDecisionsRepo,
  isDecisionOvertaken,
  isRevisionTaken,
  type AskRecord,
  type ItemRecord,
  type NewDecision,
  type TrackerActor,
  type TrackerProject,
} from '@worker/db';
import { entryOfTrackerDecision } from '@worker/decision-log';
import { ownerQuestionsDtoOf, trackerCategoriesOf } from '@worker/read-models';
import { decisionEffectOf } from '../auth/policy';
import type { ApiEnv } from '../env';
import {
  alreadyAnswered,
  confirmationProblem,
  decidedQuestionsOf,
  isProblemInit,
  revisionProblem,
} from '../owner/decision-binding';
import { invalid, keyPrefixOf } from './context';
import { labelsOf } from './dto';
import { writeWithItemEffect } from './effect-batch';
import { planItemUpdate, type ItemUpdatePlan } from './item-change';

type Context = WorkerContext<ApiEnv>;

function commandRefusal(c: Context, detail: string): Response {
  return invalid(c, 'decision-command', 'command', detail);
}

/**
 * The item's inbox section as the read model classifies it (the plugin's grammar, and #1321's owner questions of a
 * team-written body), `null` when closed.
 */
export function sectionOfItem(item: ItemRecord): Section | null {
  return item.closedAt === null
    ? itemSectionOf(labelsOf(item), item.kind, item.body, isTrustedCreator(item.createdByKind))
    : null;
}

export interface Judged {
  readonly plan: ItemUpdatePlan | null;
  /** #1327: the categories the owner decided under, for the decision log. */
  readonly categories: readonly OwnerCategory[];
  /** #1323: a decision bound to an option card (an approve's choices, or a reject's revision); absent otherwise. */
  readonly choices?: NewDecision['choices'];
}

/** The option card the owner sees on the item as read now (#1321), or `null`: a team-written question's only. */
export function liveQuestionsOf(item: ItemRecord, section: Section): OwnerQuestionDto[] | null {
  return section === 'question' && isTrustedCreator(item.createdByKind)
    ? ownerQuestionsDtoOf(item.body)
    : null;
}

/** The categories the owner decides under: the open console ask's, then the item's `owner:*` labels. */
export function categoriesOfItem(item: ItemRecord, open: AskRecord | null): OwnerCategory[] {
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
 * One judge for the decisions route and the PM chat's decision cards (#1553 slice 4): both decide on the same rules.
 * Steps 2–6 of the architect note on #434 §5 over the item as read now: the section, the commands it (or its open
 * console ask) accepts, the reason, the ask binding, the reversal, and the effect. A refusal is the problem.
 */
export async function judge(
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

export const OWNER: TrackerActor = { kind: 'owner', name: 'owner', jobId: null };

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

export interface DecisionWrite {
  readonly project: TrackerProject;
  /** The item as judged. */
  readonly item: ItemRecord;
  readonly input: CreateDecisionInput;
  readonly judged: Judged;
  /** The item's newest decision, read before the item was judged. */
  readonly newestDecisionId: number | null;
  readonly idempotencyKey: string;
  readonly at: string;
  /** The caller's own rows, in the decision's batch: before it and after it. */
  readonly before?: readonly D1PreparedStatement[];
  readonly after: readonly D1PreparedStatement[];
}

/**
 * `written`; otherwise nothing at all was: `revision-taken` (0065's UNIQUE index: a concurrent answer to the same
 * revision, #1323), `overtaken` (the item moved or was decided since it was judged) or `lost-race` (its version or an
 * append-only row).
 */
export type DecisionWriteOutcome = 'written' | 'revision-taken' | 'overtaken' | 'lost-race';

/**
 * The one batch of an owner decision (#434, #1553 slice 4): the item's effect, the decision with its ask answered, the
 * decision log's entry and the caller's rows. The decision is written only while the item still has the version and
 * the newest decision it was judged with, so two decisions at once are one even when neither changes the item.
 */
export async function writeDecision(c: Context, write: DecisionWrite): Promise<DecisionWriteOutcome> {
  const { project, item, input, judged, at } = write;
  const logged = await decisionLogStatements(c, project, item, input, judged, at);
  try {
    const written = await writeWithItemEffect(c.env.DB, item, judged.plan, OWNER, at, [
      ...(write.before ?? []),
      ...new OwnerDecisionsRepo(c.env.DB).createStatements(
        project.slug,
        item.id,
        {
          command: input.command,
          text: input.text,
          askId: input.askId,
          reversesCommentId: input.reversesCommentId,
          via: input.via,
          idempotencyKey: write.idempotencyKey,
          ...(judged.choices === undefined ? {} : { choices: judged.choices }),
          expects: {
            // The effect's own UPDATE runs first in the batch and moves the version by one.
            itemVersion: item.version + (judged.plan === null ? 0 : 1),
            newestDecisionId: write.newestDecisionId,
          },
        },
        OWNER,
        at,
      ),
      ...logged,
      ...write.after,
    ]);
    return written ? 'written' : 'lost-race';
  } catch (error: unknown) {
    if (isRevisionTaken(error)) {
      return 'revision-taken';
    }
    if (isDecisionOvertaken(error)) {
      return 'overtaken';
    }
    throw error;
  }
}
