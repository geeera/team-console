import {
  CHAT_DECISION_COMMANDS,
  DECISION_TEXT_MAX_LENGTH,
  chatRejectReasonOf,
  isChatDecisionKind,
  itemKeyOf,
  type ChatActionBinding,
  type ChatActionChange,
  type ChatActionDto,
  type ChatDecisionCardDto,
  type ChatDecisionConsoleOnlyReason,
  type ChatDecisionKind,
  type CreateDecisionInput,
  type OwnerQuestionDto,
  type Section,
} from '@shared/contracts';
import { ownerQuestionsRevisionOf, sensitiveCategoriesOf } from '@shared/owner-grammar';
import { withoutInvisibles } from '@shared/plain-text';
import { problem, sha256Hex, type WorkerContext } from '@worker/core';
import {
  AsksRepo,
  ChatActionsRepo,
  ChatMessagesRepo,
  ItemEventsRepo,
  ItemsRepo,
  OwnerDecisionsRepo,
  type AskRecord,
  type ChatActionRecord,
  type ItemRecord,
} from '@worker/db';
import type { ApiEnv } from '../env';
import { categoriesOfItem, liveQuestionsOf, sectionOfItem } from '../tracker/decision-judge';
import { labelsOf } from '../tracker/dto';
import { chatActionDtoOf } from './chat-actions';

/**
 * The owner's decisions on chat cards (#1553 slice 4, ADR 0011 "As built (slice 4)"): what a card is judged on, what it
 * binds and what it shows, all read by the Worker from the item and the owner's message. The decision itself is the
 * decisions route's own judge and batch (`tracker/decision-judge.ts`).
 */

type Context = WorkerContext<ApiEnv>;

/** The item as a decision card is judged on it. */
export interface ChatDecisionFacts {
  readonly item: ItemRecord;
  readonly open: AskRecord | null;
  readonly section: Section | null;
  readonly questions: readonly OwnerQuestionDto[] | null;
  readonly revision: string | null;
  readonly newestDecisionId: number | null;
  /** The item's files and links, as the batch compares them. */
  readonly extrasText: string;
  /** The digest a card binds: files, links and the newest decision, none of which moves the item's version. */
  readonly extras: string;
  /** All of its text is the owner's: neither made nor edited by a job, an import, or the chat on their word. */
  readonly isOwnerMade: boolean;
}

const EXTRAS_LENGTH = 32;

export async function chatDecisionFactsOf(
  db: D1Database,
  slug: string,
  number: number,
): Promise<ChatDecisionFacts | null> {
  const items = new ItemsRepo(db);
  const early = await items.findByNumber(slug, number);
  if (early === null) {
    return null;
  }
  const actions = new ChatActionsRepo(db);
  // The newest decision is read before the item it was made on, so one that lands in between fails the write.
  const newestDecisionId = await new OwnerDecisionsRepo(db).newestIdOf(slug, early.id);
  const [item, open, extrasText, isChatMade, hasTextByOthers] = await Promise.all([
    items.findByNumber(slug, number),
    new AsksRepo(db).findOpen(early.id),
    actions.itemExtrasOf(early.id),
    actions.isChatMadeItem(slug, number),
    new ItemEventsRepo(db).hasTextByOthers(early.id),
  ]);
  if (item === null) {
    return null;
  }
  const section = sectionOfItem(item);
  const questions = section === null ? null : liveQuestionsOf(item, section);
  return {
    item,
    open,
    section,
    questions,
    revision: questions === null ? null : await ownerQuestionsRevisionOf(questions),
    newestDecisionId,
    extrasText,
    extras: (await sha256Hex(`${extrasText}|${String(newestDecisionId ?? 0)}`)).slice(0, EXTRAS_LENGTH),
    isOwnerMade: item.createdByKind === 'owner' && !isChatMade && !hasTextByOthers,
  };
}

/** An approve of a proposed item that asks the owner nothing: it only releases the item to the team. */
const isPlainApprove = (kind: ChatDecisionKind, facts: ChatDecisionFacts): boolean =>
  kind === 'decision.approve' &&
  facts.item.closedAt === null &&
  facts.item.status === 'proposed' &&
  facts.section === null &&
  facts.open === null;

/** The whole binding of a card made on the item as it is now. */
export const chatDecisionBindingOf = (
  kind: ChatDecisionKind,
  facts: ChatDecisionFacts,
): ChatActionBinding => ({
  version: facts.item.version,
  askId: facts.open?.id ?? null,
  revision: facts.revision,
  extras: facts.extras,
  ...(isPlainApprove(kind, facts) ? { plain: true as const } : {}),
});

/** Whether the item is still what the card was made on. */
export function isChatDecisionCurrent(
  kind: ChatDecisionKind,
  bound: ChatActionBinding,
  facts: ChatDecisionFacts,
): boolean {
  const live = chatDecisionBindingOf(kind, facts);
  return (
    bound.version === live.version &&
    bound.askId === live.askId &&
    bound.revision === live.revision &&
    bound.extras === live.extras &&
    bound.plain === live.plain
  );
}

const PROTECTED_LABELS: readonly string[] = ['security', 'release-blocker'];

function isProtected(item: ItemRecord): boolean {
  const labels = labelsOf(item);
  return PROTECTED_LABELS.some((label) => labels.includes(label));
}

/** Why the decision is the console's alone, judged at the proposal and again at the confirmation; `null` when it is not. */
export function chatDecisionConsoleOnlyOf(
  kind: ChatDecisionKind,
  facts: ChatDecisionFacts,
): ChatDecisionConsoleOnlyReason | null {
  const { item, open, section } = facts;
  if (section === 'release' || section === 'design') {
    return section;
  }
  const categories = [
    ...categoriesOfItem(item, open),
    // An imported ask's category counts too, though such an ask is answered on the cutover screen.
    ...(open === null ? [] : [open.category]),
  ];
  if (categories.includes('design')) {
    return 'design';
  }
  if (sensitiveCategoriesOf(categories).length > 0) {
    return 'sensitive';
  }
  if (kind === 'decision.approve' && facts.questions !== null && !facts.isOwnerMade) {
    return 'untrusted-options';
  }
  return isPlainApprove(kind, facts) && isProtected(item) ? 'protected' : null;
}

export const chatDecisionConsoleOnly = (c: Context, reason: ChatDecisionConsoleOnlyReason): Response =>
  problem(c, {
    type: 'decision-console-only',
    title: 'Conflict',
    status: 409,
    detail: 'The owner decides this in the console, not from the chat; nothing was written',
    extensions: { reason },
  });

/**
 * Cards only a tap confirms: one with options, one about an item whose text is not all the owner's, and an approve on a
 * protected item (a plain one of those is the console's alone).
 */
export const isTapOnly = (kind: ChatDecisionKind, facts: ChatDecisionFacts): boolean =>
  facts.revision !== null || !facts.isOwnerMade || (kind === 'decision.approve' && isProtected(facts.item));

const SCRUBBED = '[scrubbed]';

export type ChatRejectReason =
  | { readonly kind: 'reason'; readonly text: string }
  | { readonly kind: 'missing' | 'too-long' | 'other-item' | 'scrubbed' };

/** The reason a reject records, from the owner message that authorised it: whole, never cut, never the PM's. */
export function chatRejectReason(messageBody: string, itemKey: string): ChatRejectReason {
  if (messageBody === SCRUBBED) {
    return { kind: 'scrubbed' };
  }
  const text = chatRejectReasonOf(messageBody, itemKey);
  if (text === null) {
    return { kind: 'other-item' };
  }
  if (text === '') {
    return { kind: 'missing' };
  }
  return [...text].length > DECISION_TEXT_MAX_LENGTH ? { kind: 'too-long' } : { kind: 'reason', text };
}

const REASON_REFUSALS = {
  missing: 'The owner’s message gives no reason for the reject; ask the owner for one',
  'too-long': `A reason is at most ${String(DECISION_TEXT_MAX_LENGTH)} characters; it is never cut`,
  'other-item': 'The owner’s message rejects another item than this one',
} as const;

export const chatDecisionReasonInvalid = (c: Context, reason: keyof typeof REASON_REFUSALS): Response =>
  problem(c, {
    type: 'decision-reason-invalid',
    title: 'Invalid request',
    status: 422,
    detail: REASON_REFUSALS[reason],
    extensions: { reason },
  });

/** The decision as the decisions route would receive it from the console. */
export function chatDecisionInputOf(
  kind: ChatDecisionKind,
  facts: ChatDecisionFacts,
  change: ChatActionChange,
  reason: string,
): CreateDecisionInput {
  return {
    command: CHAT_DECISION_COMMANDS[kind],
    text: reason,
    askId: facts.open?.id ?? null,
    reversesCommentId: null,
    via: 'web',
    ...(facts.revision === null
      ? {}
      : {
          decision: {
            revision: facts.revision,
            ...(change.choices === undefined ? {} : { choices: change.choices }),
            confirmed: false,
          },
        }),
  };
}

function cardOf(
  kind: ChatDecisionKind,
  record: ChatActionRecord,
  facts: ChatDecisionFacts,
  itemKey: string,
  messageBody: string,
): ChatDecisionCardDto | null {
  const reason = kind === 'decision.reject' ? chatRejectReason(messageBody, itemKey) : null;
  if (reason !== null && reason.kind !== 'reason') {
    return null;
  }
  const { item, open } = facts;
  return {
    itemKey,
    title: withoutInvisibles(item.title),
    section: facts.section,
    isPlainApprove: record.binding.plain === true,
    ask: open === null ? null : withoutInvisibles(open.ask),
    // Options written by anyone but the owner are not drawn in the chat (C9).
    questions: (facts.isOwnerMade ? (facts.questions ?? []) : []).map((question) => {
      const letter = record.change.choices?.find((choice) => choice.number === question.number)?.letter;
      const option = question.options.find((candidate) => candidate.letter === letter);
      return {
        number: question.number,
        text: question.text,
        chosen: option === undefined ? null : { letter: option.letter, text: option.text },
      };
    }),
    reason: reason === null ? null : reason.text,
    itemBody: kind === 'decision.approve' ? withoutInvisibles(item.body) : null,
  };
}

/** What an open decision card decides now; `null` when its item moved, so it cannot say. */
async function openCardOf(
  db: D1Database,
  kind: ChatDecisionKind,
  record: ChatActionRecord,
  keyPrefix: string,
): Promise<Pick<ChatActionDto, 'decision' | 'confirmWith'>> {
  const number = record.target.item ?? 0;
  const [facts, message] = await Promise.all([
    chatDecisionFactsOf(db, record.projectSlug, number),
    new ChatMessagesRepo(db).find(record.projectSlug, record.authorisedByMessageId),
  ]);
  if (facts === null || message === null || !isChatDecisionCurrent(kind, record.binding, facts)) {
    return { decision: null, confirmWith: null };
  }
  const decision = cardOf(kind, record, facts, itemKeyOf(keyPrefix, number), message.body);
  if (decision === null) {
    return { decision, confirmWith: null };
  }
  if (chatDecisionConsoleOnlyOf(kind, facts) !== null) {
    return { decision, confirmWith: 'console' };
  }
  return { decision, confirmWith: record.fromFiles || isTapOnly(kind, facts) ? 'tap' : 'word' };
}

/** The DTOs of `records` in order, each open decision card with what it decides, read now. */
export async function chatActionDtosOf(
  db: D1Database,
  records: readonly ChatActionRecord[],
  keyPrefix: string,
  now: Date,
): Promise<ChatActionDto[]> {
  return Promise.all(
    records.map(async (record) => {
      const dto = chatActionDtoOf(record, keyPrefix, now);
      return isChatDecisionKind(record.kind) && dto.state === 'proposed'
        ? { ...dto, ...(await openCardOf(db, record.kind, record, keyPrefix)) }
        : dto;
    }),
  );
}
