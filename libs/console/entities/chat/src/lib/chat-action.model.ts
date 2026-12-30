import { withoutInvisibles } from '@shared/plain-text';
import {
  isChatDecisionKind,
  isChatRunKind,
  TEAM_FAILURE_STREAK_PAUSE,
  type ChatActionDto,
  type ChatActionViewState,
  type ChatDecisionCardDto,
  type ChatMessageDto,
  type ChatTeamPauser,
} from '@shared/contracts';

/**
 * The pure half of the chat action cards (#1553, ADR 0011 d.8–11): the state a card shows now, which card a
 * confirmation word may answer, how a changed card reaches its message, and the card's fields in the console's own
 * words. The PM's text is passed through as data only; every other line is copy keyed by kind, target and enums.
 */

/**
 * The state at `nowMs`: an open proposal past `expiresAt` is `expired` on screen without a read (the Worker derives
 * the same at read and sweeps nothing), and `expiredIds` holds the cards the Worker already answered as expired.
 */
export function chatActionStateAt(
  action: ChatActionDto,
  nowMs: number,
  expiredIds: ReadonlySet<string> = new Set(),
): ChatActionViewState {
  if (action.state !== 'proposed') {
    return action.state;
  }
  return expiredIds.has(action.id) || nowMs >= Date.parse(action.expiresAt) ? 'expired' : 'proposed';
}

/** The newest card on screen that is still an open proposal at `nowMs`, of any confirm path; `null` when none is. */
export function newestOpenProposalOf(
  messages: readonly ChatMessageDto[],
  nowMs: number,
  expiredIds: ReadonlySet<string> = new Set(),
): ChatActionDto | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const action = messages[index]?.action;
    if (action !== undefined && chatActionStateAt(action, nowMs, expiredIds) === 'proposed') {
      return action;
    }
  }
  return null;
}

/** The soonest `expiresAt` (ms) of a card still open at `nowMs`, for the one timer that turns it `expired`. */
export function nextChatActionExpiryOf(
  messages: readonly ChatMessageDto[],
  nowMs: number,
  expiredIds: ReadonlySet<string>,
): number | null {
  let soonest: number | null = null;
  for (const { action } of messages) {
    if (action !== undefined && chatActionStateAt(action, nowMs, expiredIds) === 'proposed') {
      const at = Date.parse(action.expiresAt);
      soonest = soonest === null || at < soonest ? at : soonest;
    }
  }
  return soonest;
}

/** The oldest `createdAt` among the cards held: no change of any of them can be older, so a first read starts there. */
export function earliestChatActionOf(messages: readonly ChatMessageDto[]): string | null {
  let earliest: string | null = null;
  for (const { action } of messages) {
    if (action !== undefined && (earliest === null || action.createdAt < earliest)) {
      earliest = action.createdAt;
    }
  }
  return earliest;
}

/**
 * `messages` with each changed card put on the message that carries it. A card read earlier than the one held (an
 * older `changedAt`) never replaces it; a card whose message is not on screen waits for that message, which carries
 * its card as it is when read.
 */
export function withChatActions(
  messages: readonly ChatMessageDto[],
  actions: readonly ChatActionDto[],
): readonly ChatMessageDto[] {
  if (actions.length === 0) {
    return messages;
  }
  const byMessage = new Map(actions.map((action) => [action.messageId, action]));
  let changed = false;
  const next = messages.map((message) => {
    const incoming = byMessage.get(message.id);
    if (
      incoming === undefined ||
      (message.action !== undefined && incoming.changedAt < message.action.changedAt)
    ) {
      return message;
    }
    changed = true;
    return { ...message, action: incoming };
  });
  return changed ? next : messages;
}

const ITEM_NUMBER_OF_KEY = /-([1-9][0-9]{0,8})$/;

/** The item a card names or made: its target, else the number at the end of the link's key (`TC-14`). */
export function chatActionItemNumberOf(action: ChatActionDto): number | null {
  if (action.target.item !== undefined) {
    return action.target.item;
  }
  const match = action.link === null ? null : ITEM_NUMBER_OF_KEY.exec(action.link.itemKey);
  return match?.[1] === undefined ? null : Number(match[1]);
}

/** The kinds this console words; a kind it does not know is shown by name, confirmed only in the console. */
export type ChatActionCopyKind =
  | 'create'
  | 'edit'
  | 'plan'
  | 'note'
  | 'start'
  | 'stop'
  | 'pause'
  | 'resume'
  | 'approve'
  | 'reject'
  | 'done'
  | 'unknown';

export function chatActionCopyKindOf(kind: string): ChatActionCopyKind {
  switch (kind) {
    case 'item.create':
      return 'create';
    case 'item.edit':
      return 'edit';
    case 'item.plan':
      return 'plan';
    case 'comment.note':
      return 'note';
    case 'run.start':
      return 'start';
    case 'run.stop':
      return 'stop';
    case 'team.pause':
      return 'pause';
    case 'team.resume':
      return 'resume';
    case 'decision.approve':
      return 'approve';
    case 'decision.reject':
      return 'reject';
    case 'decision.done':
      return 'done';
    default:
      return 'unknown';
  }
}

/** One translated line: a key and its parameters. */
export interface ChatCopy {
  readonly key: string;
  readonly params?: Readonly<Record<string, string | number>>;
}

/**
 * One field of a card: `copy` is a value the console words (a kind, a sprint, a queue move), `text` the words of the PM,
 * the task or the owner, shown as plain text only.
 */
export type ChatActionField = { readonly label: string; readonly labelParams?: ChatCopy['params'] } & (
  { readonly copy: ChatCopy } | { readonly text: string }
);

/**
 * What an open decision card decides, as the Worker read it: the task, what it asks, the option chosen for each
 * question, a reject's reason in the owner's words, and the whole task text an approve is about.
 */
function decisionFieldsOf(decision: ChatDecisionCardDto): readonly ChatActionField[] {
  const fields: ChatActionField[] = [{ label: 'chat.action.decision.field.task', text: decision.title }];
  if (decision.ask !== null && decision.ask !== '') {
    fields.push({ label: 'chat.action.decision.field.ask', text: decision.ask });
  }
  for (const question of decision.questions) {
    const labelParams = { n: question.number };
    fields.push({ label: 'chat.action.decision.field.question', labelParams, text: question.text });
    if (question.chosen !== null) {
      fields.push({
        label: 'chat.action.decision.field.answer',
        labelParams,
        text: `${question.chosen.letter}) ${question.chosen.text}`,
      });
    }
  }
  if (decision.reason !== null) {
    fields.push({ label: 'chat.action.decision.field.reason', text: decision.reason });
  }
  if (decision.itemBody !== null) {
    const label = 'chat.action.decision.field.body';
    fields.push(
      decision.itemBody.trim() === ''
        ? { label, copy: { key: 'chat.action.decision.noBody' } }
        : { label, text: decision.itemBody },
    );
  }
  return fields;
}

/** Every member the action would write, in the order the owner reads them. */
export function chatActionFieldsOf(action: ChatActionDto): readonly ChatActionField[] {
  if (isChatDecisionKind(action.kind)) {
    // A closed card carries no `decision`: the record is the task's history, one link away.
    return action.decision ? decisionFieldsOf(action.decision) : [];
  }
  const copyKind = chatActionCopyKindOf(action.kind);
  const fields: ChatActionField[] = [];
  const isEdit = copyKind === 'edit';
  const { change, text } = action;
  if (text?.title !== undefined) {
    fields.push({
      label: isEdit ? 'chat.action.field.newTitle' : 'chat.action.field.title',
      text: text.title,
    });
  }
  if (change.kind !== undefined) {
    fields.push({
      label: isEdit ? 'chat.action.field.newKind' : 'chat.action.field.kind',
      copy: { key: `board.kind.${change.kind}` },
    });
  }
  if (change.severity !== undefined) {
    fields.push({
      label: isEdit ? 'chat.action.field.newSeverity' : 'chat.action.field.severity',
      copy: {
        key:
          change.severity === null ? 'chat.action.severityNone' : `chat.action.severity.${change.severity}`,
      },
    });
  }
  if (change.sprint !== undefined) {
    fields.push({
      label: 'chat.action.field.sprint',
      copy:
        change.sprint === null
          ? { key: 'chat.action.sprintNone' }
          : { key: 'chat.action.sprintN', params: { n: change.sprint } },
    });
  }
  if (change.move !== undefined) {
    fields.push({ label: 'chat.action.field.queue', copy: { key: `chat.action.move.${change.move}` } });
  }
  if (text?.body !== undefined) {
    const label =
      copyKind === 'note'
        ? 'chat.action.field.note'
        : isEdit
          ? 'chat.action.field.newBody'
          : 'chat.action.field.body';
    fields.push({ label, text: text.body });
  }
  return fields;
}

/** A run or team card (#1553 slice 3) links to the project's run page, never to an item. */
export function isChatRunCard(action: ChatActionDto): boolean {
  return isChatRunKind(action.kind);
}

/** The card's heading, the same in every state: what the action is about. */
export function chatActionTitleOf(action: ChatActionDto): ChatCopy {
  return copyOf('chat.action.title', action);
}

/** The confirm button's label, naming the action: «Да, создать задачу». */
export function chatActionYesOf(action: ChatActionDto): ChatCopy {
  return copyOf('chat.action.yes', action);
}

/** The chip's words after «Подтверждаю:», lower-case: «создать задачу». */
export function chatActionChipOf(action: ChatActionDto): ChatCopy {
  return copyOf('chat.chip.do', action);
}

function copyOf(prefix: string, action: ChatActionDto): ChatCopy {
  const copyKind = chatActionCopyKindOf(action.kind);
  const number = chatActionItemNumberOf(action);
  const key = action.link?.itemKey ?? (number === null ? '' : `#${String(number)}`);
  return copyKind === 'unknown'
    ? { key: `${prefix}.unknown`, params: { kind: action.kind } }
    : { key: `${prefix}.${copyKind}`, params: { key } };
}

/**
 * The word that confirms a decision card, in the reader's language and with the task's key, so it also holds while other
 * decisions are open; `null` for a card a plain «да» confirms.
 */
export function chatDecisionWordCopyOf(action: ChatActionDto): ChatCopy | null {
  return isChatDecisionKind(action.kind) ? copyOf('chat.action.decision.word', action) : null;
}

/** What follows from confirming a decision, said on the open card before the owner answers. */
export function chatDecisionEffectOf(action: ChatActionDto): ChatCopy | null {
  if (!isChatDecisionKind(action.kind) || !action.decision) {
    return null;
  }
  const effect = action.decision.isPlainApprove ? 'release' : chatActionCopyKindOf(action.kind);
  return { key: `chat.action.decision.effect.${effect}` };
}

/** How many characters of the PM's title the chip quotes before it cuts the rest to «…». */
export const CHAT_CHIP_SUBJECT_CHARS = 48;

/**
 * The PM's title as the chip quotes it, so two cards of one kind and item never read the same (PR #1590): invisible
 * characters out, whitespace folded to single spaces, cut at `CHAT_CHIP_SUBJECT_CHARS`. `null` without a title.
 */
export function chatActionChipSubjectOf(action: ChatActionDto): string | null {
  const title = withoutInvisibles(action.text?.title ?? action.decision?.title ?? '')
    .replace(/\s+/gu, ' ')
    .trim();
  if (title === '') {
    return null;
  }
  const chars = [...title];
  return chars.length > CHAT_CHIP_SUBJECT_CHARS
    ? `${chars.slice(0, CHAT_CHIP_SUBJECT_CHARS).join('').trimEnd()}…`
    : title;
}

/** A PM text longer than this, or with more lines, starts folded with a control that says how long it is. */
export const CHAT_ACTION_TEXT_FOLD_CHARS = 280;
export const CHAT_ACTION_TEXT_FOLD_LINES = 6;

export function isLongChatActionText(text: string): boolean {
  return (
    [...text].length > CHAT_ACTION_TEXT_FOLD_CHARS || text.split('\n').length > CHAT_ACTION_TEXT_FOLD_LINES
  );
}

/**
 * What a resume card says about the pause it lifts (#1553 slice 3): before the owner answers, the cause of the live
 * pause when the team stopped by itself; on the receipt, whose pause it really lifted (stored with the action), and,
 * on a stopped account, that the pause is lifted rather than that the team works again. The count is the console's
 * own constant, so the words follow the rule. Nothing for any other card.
 */
export function chatResumeLinesOf(
  action: ChatActionDto,
  state: ChatActionViewState,
  livePause: ChatTeamPauser | null,
): readonly ChatCopy[] {
  if (action.kind !== 'team.resume') {
    return [];
  }
  const n = TEAM_FAILURE_STREAK_PAUSE;
  if (state === 'proposed') {
    return livePause === 'system:failure-streak' ? [{ key: 'chat.action.lifted.before', params: { n } }] : [];
  }
  if (state !== 'executed' || action.liftedPause === undefined) {
    return [];
  }
  const isStopped = action.liftedWhileAccountStopped === true;
  const lead: ChatCopy = {
    key: isStopped ? 'chat.action.lifted.accountStopped' : 'chat.action.lifted.works',
  };
  if (action.liftedPause !== 'failure-streak') {
    return [lead];
  }
  // «она» reads as the team only after «Команда снова работает»; after the stopped lead the team is named.
  return [
    lead,
    { key: isStopped ? 'chat.action.lifted.streakTeam' : 'chat.action.lifted.streak', params: { n } },
  ];
}
