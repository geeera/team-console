import { looksBlank, withoutInvisibles } from '@shared/plain-text';
import { isUlid } from './account';
import { isNullable, isString, isTimestamp } from './guards';
import { isOneOf } from './one-of';
import { isItemKind, type ItemKind } from './tracker/item-kinds';
import {
  checkCreateItemInput,
  checkUpdateItemInput,
  checked,
  InputError,
  isRecord,
  record,
  text,
  type InputCheck,
} from './tracker/inputs';
import {
  COMMENT_BODY_MAX_LENGTH,
  isItemSeverity,
  isQueueMove,
  type ItemSeverity,
  type QueueMove,
} from './tracker/vocabulary';

/**
 * Actions from the PM chat (#1553, ADR 0011 "Amendment (#1553)", decisions 7–11; migration `chat_actions`). The `chat`
 * job's one write beside its replies is a `chat_actions` row that cites an owner message of the project; the Worker,
 * never the model, decides whether it runs at once (Tier A, the message asks for that kind), waits for the owner's
 * confirmation (a proposal) or is refused. Text here is data for the console and the tracker, never a prompt.
 */

/** The closed list of kinds this build knows. A kind nobody classified is console-confirm-only (`chatActionTierOf`). */
export const CHAT_ACTION_KINDS = ['item.create', 'item.edit', 'item.plan', 'comment.note'] as const;
export type ChatActionKind = (typeof CHAT_ACTION_KINDS)[number];
export const isChatActionKind = (value: unknown): value is ChatActionKind =>
  isOneOf(CHAT_ACTION_KINDS, value);

/**
 * How a kind may run (d.8, d.10): `tier-a` at once as the job actor when the cited message asks for it (else a
 * proposal), `owner` only after the owner's confirmation by word (with the card's id) or tap, `console` only through
 * the console's own confirm flow, never a word or a one-tap «Да». Mirrored by `chat_action_kinds.tier`.
 */
export const CHAT_ACTION_TIERS = ['tier-a', 'owner', 'console'] as const;
export type ChatActionTier = (typeof CHAT_ACTION_TIERS)[number];

const TIER_OF_KIND: Readonly<Record<ChatActionKind, ChatActionTier>> = {
  'item.create': 'tier-a',
  'item.edit': 'tier-a',
  'item.plan': 'tier-a',
  'comment.note': 'owner',
};

/** The tier of `kind`; any kind this build does not classify is `console` (fail closed, d.10). */
export function chatActionTierOf(kind: string): ChatActionTier {
  return isChatActionKind(kind) ? TIER_OF_KIND[kind] : 'console';
}

/** How the owner confirms a proposal of `kind`: a word or a tap, or the console's own dialog. */
export function chatActionConfirmPathOf(kind: string): 'word' | 'console' {
  return chatActionTierOf(kind) === 'console' ? 'console' : 'word';
}

/** Stored states; `expired` is derived at read (a proposal older than `CHAT_PROPOSAL_TTL_MINUTES`), never stored. */
export const CHAT_ACTION_STATES = ['proposed', 'confirmed', 'executed', 'stale', 'dismissed'] as const;
export type ChatActionState = (typeof CHAT_ACTION_STATES)[number];
export const CHAT_ACTION_VIEW_STATES = [...CHAT_ACTION_STATES, 'expired'] as const;
export type ChatActionViewState = (typeof CHAT_ACTION_VIEW_STATES)[number];
const isChatActionViewState = (value: unknown): value is ChatActionViewState =>
  isOneOf(CHAT_ACTION_VIEW_STATES, value);

/** An owner message authorises actions for this long, with no exception (after an outage the PM asks again). */
export const CHAT_ACTION_MESSAGE_MAX_AGE_MINUTES = 30;
/** Actions one owner message authorises, and one `chat` job writes; both counted inside the INSERT. */
export const CHAT_ACTIONS_PER_MESSAGE = 3;
export const CHAT_ACTIONS_PER_JOB = 5;
/** A proposal can be confirmed for this long; derived at read, no sweep. */
export const CHAT_PROPOSAL_TTL_MINUTES = 30;
/** One page of `GET …/chat/actions`. */
export const CHAT_ACTIONS_PAGE_MAX = 100;

/**
 * The note a confirmed `comment.note` becomes (D-a): the PM job's note, marked as coming from the chat and naming the
 * owner message that authorised it, because the model wrote the text. The bound leaves room for the marker.
 */
export const CHAT_NOTE_MARKER_MAX_LENGTH = 96;
export const CHAT_NOTE_MAX_LENGTH = COMMENT_BODY_MAX_LENGTH - CHAT_NOTE_MARKER_MAX_LENGTH;
export function chatNoteBodyOf(messageId: string, text: string): string {
  return `[PM chat · owner message ${messageId}]\n\n${text}`;
}

/**
 * The verbs that can order a Tier-A kind at once (d.8). Deliberately short: «уточни», «добавь», `update`, `change`,
 * `add` or `plan` also start questions and orders of another kind, so a message with one of them gets a card instead.
 */
export const CHAT_WORK_WORDS: Readonly<Record<Exclude<ChatActionKind, 'comment.note'>, readonly string[]>> = {
  'item.create': ['заведи', 'заведите', 'создай', 'создайте', 'create'],
  'item.edit': [
    'исправь',
    'поправь',
    'измени',
    'переименуй',
    'отредактируй',
    'перепиши',
    'edit',
    'rename',
    'rewrite',
  ],
  'item.plan': [
    'перенеси',
    'запланируй',
    'поставь',
    'подними',
    'опусти',
    'move',
    'schedule',
    'prioritise',
    'prioritize',
  ],
};

/** Verbs that by themselves name the item's text; «исправь TC-12» may as well mean the defect in the product. */
const TEXT_EDIT_WORDS: readonly string[] = [
  'переименуй',
  'отредактируй',
  'перепиши',
  'edit',
  'rename',
  'rewrite',
];

/**
 * Text verbs that say nothing of which text or how: without a field they run only with how the text should change
 * («перепиши TC-12 короче»), never with what follows a comma, a colon or a dash ("rewrite TC-12: in Rust").
 */
const BARE_REWRITE_WORDS: readonly string[] = ['перепиши', 'rewrite'];

/** Verbs that rename: the new name follows the key with «в» or `to` («переименуй TC-12 в Экспорт»). */
const RENAME_WORDS: readonly string[] = ['переименуй', 'rename'];

/** What follows the verb of an order, on its first line: ` новую задачу`, ` описание задачи`, ` в спринт 2`. */
const NEW_ITEM =
  /^ (?:(?:новую|новые|новый|a|an|new|a new) )?(?:задачу|задачи|баг|фичу|task|tasks|bug|feature)(?=$|[ :.,])/u;
const ITEM_FIELD =
  /^ (?:the )?(?:заголовок|название|описание|текст|опечатку|title|name|description|text|typo)(?= )(?: (?:в|у|для|in|of|for))?/u;
const ITEM_NOUN = /^ (?:the )?(?:задачу|задачи|задаче|задача|баг|task|item|issue|bug)(?= )/u;

/**
 * What may follow the object of an order, so a longer phrase is not read as one: «задачу в Jira», "a task list" and
 * "TC-12 in Rust" order something else. The end of the line or a `:`/`,`/`.` always may; then, per kind, a few words
 * that start the order's own detail. Anything else is a card: a missed order costs a tap, a misread one runs.
 */
const ORDER_END = /^(?:$|[:.,]| [—–-] )/u;
/** A new item's order ends at the noun, or names the item after a colon: «заведи задачу: экспорт», never «— в Jira». */
const NEW_ITEM_END = /^(?:\.?$|:)/u;
/**
 * Words that take the order back or put it off («нет, не надо», «не сейчас», "never mind"), anywhere on the first
 * line: the owner did not order it after all, or not now.
 */
const RETRACTION =
  /(?:^|[^\p{L}])(?:нет|не надо|не нужно|не сейчас|потом|отмена|отбой|забудь|not now|never mind|nevermind|forget it|scratch that|cancel that)(?=$|[^\p{L}])/u;
/** What starts a second order in a later clause («…, потом закрой», "…, then close it"): more than one order is a card. */
const SECOND_ORDER_WORDS: ReadonlySet<string> = new Set([
  'then',
  'and',
  'also',
  'plus',
  'after',
  'и',
  'а',
  'затем',
  'потом',
  'после',
  'ещё',
  'еще',
  'close',
  'delete',
  'remove',
  'cancel',
  'merge',
  'add',
  'закрой',
  'удали',
  'убери',
  'отмени',
  'добавь',
  'смёрджи',
  'смерджи',
]);
const AFTER_NEW_ITEM = /^ (?:про|о|об|на тему|чтобы|about|for|to)(?: |$)/u;
const AFTER_EDITED_FIELD = /^ (?:на|to)(?: |$)/u;
const AFTER_RENAMED_ITEM = /^ (?:в|to)(?: |$)/u;
/** How the text should change, for an edit that names no new value: «перепиши TC-12 короче», "rewrite TC-12 shorter". */
const AFTER_EDITED_TEXT =
  /^ (?:короче|понятнее|проще|яснее|подробнее|покороче|shorter|clearer|simpler|more clearly|in plain words)(?=$|[.,;:!])/u;
/**
 * The places an owner's plan order names exactly, in the action's own terms (PR #1590): a sprint by its number, out of
 * the sprint, or one queue move. «В конец»/"to the bottom" has no move in the contract and a relative sprint («в
 * следующий спринт», "current sprint", «в спринт» without a number) cannot be checked against the text, so neither is
 * listed here and both leave a card.
 */
const EXACT_PLAN_PLACES: readonly (readonly [RegExp, (match: RegExpExecArray) => ChatActionChange])[] = [
  [/^ (?:в спринт|(?:to|into|for) (?:the )?sprint) (\d+)$/u, (match) => ({ sprint: Number(match[1]) })],
  [
    /^ (?:из спринта|в бэклог|out of (?:the )?sprint|(?:to|into) (?:the )?backlog)$/u,
    () => ({ sprint: null }),
  ],
  [
    /^ (?:в начало(?: очереди)?|наверх|first|to the (?:top|front)(?: of the (?:queue|backlog))?)$/u,
    () => ({ move: 'first' }),
  ],
  [/^ (?:вверх|выше|up|higher)$/u, () => ({ move: 'up' })],
  [/^ (?:вниз|ниже|down|lower)$/u, () => ({ move: 'down' })],
];

/** The place a plan order names, from the tail after the key up to the end of its clause; `null` when not exact. */
function exactPlanPlaceOf(tail: string): ChatActionChange | null {
  const place = /^[^.,;:!]*/u.exec(tail)?.[0] ?? '';
  for (const [pattern, changeOf] of EXACT_PLAN_PLACES) {
    const match = pattern.exec(place);
    if (match !== null) {
      return changeOf(match);
    }
  }
  return null;
}

/** Whether the action's `change` is exactly `wanted`: the same members with the same values, nothing more. */
function isExactChange(change: ChatActionChange, wanted: ChatActionChange): boolean {
  const given = Object.entries(change).filter(([, value]) => value !== undefined);
  const named = Object.entries(wanted);
  return (
    given.length === named.length &&
    named.every(([key, value]) => given.some(([k, v]) => k === key && v === value))
  );
}

/** The text members an edit order may change, by the field it names (or its verb when it names none). */
function editableMembersOf(field: string, word: string): readonly (keyof ChatActionText)[] {
  if (
    / (?:заголовок|название|title|name)(?= |$)/u.test(field) ||
    (field === '' && RENAME_WORDS.includes(word))
  ) {
    return ['title'];
  }
  if (/ (?:описание|текст|description|text)(?= |$)/u.test(field)) {
    return ['body'];
  }
  // «Опечатку», "typo" and a bare text verb («перепиши», "edit"): either text, never anything else.
  return ['title', 'body'];
}

/**
 * Whether an immediate edit changes only what the order named: some of `members`, no `change` member (kind, severity)
 * and at least one text member, so «измени заголовок TC-12» never also rewrites the body or the severity.
 */
function isNamedEdit(action: ChatActionOrdered, members: readonly (keyof ChatActionText)[]): boolean {
  const changed = Object.entries(action.text ?? {}).filter(([, value]) => value !== undefined);
  return (
    isExactChange(action.change, {}) &&
    changed.length > 0 &&
    changed.every(([key]) => (members as readonly string[]).includes(key))
  );
}

/** What of the action the owner's order is checked against: its own `change` and `text`, as stored. */
export interface ChatActionOrdered {
  readonly change: ChatActionChange;
  readonly text: ChatActionText | null;
}

/** The place of a plan, right after the key and ending its clause: «в спринт 2», «в начало очереди», "to the top". */
const PLAN_PLACE = new RegExp(
  [
    '^ (?:',
    'в (?:(?:следующий|текущий|этот|новый) )?спринт(?: \\d+)?|из спринта|в бэклог|',
    'в (?:начало|конец)(?: очереди)?|наверх|вверх|вниз|выше|ниже|',
    '(?:to|into|for) (?:the )?(?:(?:next|current|this|new) )?sprint(?: \\d+)?|out of (?:the )?sprint|',
    '(?:to|into) (?:the )?backlog|to the (?:top|bottom|front|end)(?: of the (?:queue|backlog))?|',
    'up|down|higher|lower|first',
    ')(?=$|[.,;:!])',
  ].join(''),
  'u',
);

/** The whole normalised body of a confirming send must be one of these (d.9); a decision needs its own word later. */
export const CHAT_CONFIRM_WORDS = ['да', 'ок', 'ok', 'yes', 'давай', 'подтверждаю', 'confirm'] as const;

/** Invisible characters out, compatibility forms folded, trimmed and lower-cased: the text the judges read. */
export function normalisedChatText(body: string): string {
  return withoutInvisibles(body).normalize('NFKC').trim().toLowerCase();
}

/** The leading run of letters, or `null` when the text starts with anything else (a quote, a dash, `>`, a digit). */
export function firstWordOf(body: string): string | null {
  return /^\p{L}+/u.exec(normalisedChatText(body))?.[0] ?? null;
}

/** `rest` after `key` when it starts with exactly that key (` tc-12: …`, never `tc-123`), else `null`. */
function afterItemKey(rest: string, key: string): string | null {
  const wanted = ` ${key.toLowerCase()}`;
  const tail = rest.slice(wanted.length);
  return rest.startsWith(wanted) && !/^[\p{L}\p{N}-]/u.test(tail) ? tail : null;
}

/**
 * The verb of `body` when the message orders exactly `kind`, or `null`, which means a card the owner confirms. The
 * order is the start of the first line, in one of these shapes, and a message with a question mark never is one:
 *
 * - `item.create`: verb + «задачу»|`task`…, then the end, a colon and the item, or «про»|`about`… (never «— в Jira»,
 *   «, но …», "list");
 * - `item.edit`: verb + the item's key, for a verb that is about text, or any edit verb + a field + the key; then the
 *   end, `:`/`,`/`.`/a dash, how the text should change («короче»), «на»|`to` after a field («заголовок TC-12 на …»)
 *   and «в»|`to` after a rename; a bare «перепиши»|`rewrite` only with how the text should change;
 * - `item.plan`: verb + the key + its place right after it («в спринт 2», «выше», "to the top"), ending the clause.
 *
 * The order must also name exactly what `action` does (PR #1590), or it is a card, never a refusal: a plan's place
 * equals `action.change` (`exactPlanPlaceOf`: a sprint number, out of the sprint, one queue move; a relative sprint or
 * «в конец» is never exact), and an edit changes only the text the order named (`editableMembersOf`) and no `change`
 * member at all.
 *
 * Never with a retraction or a delay on the first line («нет, не надо», «не сейчас», "never mind"), nor with a
 * second order in a later clause («…, потом закрой TC-3», "…, then close it").
 *
 * The key is therefore the order's own object, never one in quoted or pasted text. `comment.note` always gets a card.
 */
export function workWordOf(
  kind: ChatActionKind,
  body: string,
  itemKey: string | null,
  action: ChatActionOrdered,
): string | null {
  const word = firstWordOf(body);
  if (kind === 'comment.note' || word === null || !CHAT_WORK_WORDS[kind].includes(word)) {
    return null;
  }
  const text = normalisedChatText(body);
  if (text.includes('?')) {
    return null;
  }
  const firstLine = text.split(/[\n\r\u2028\u2029]/u, 1)[0] ?? '';
  const rest = firstLine.slice(word.length).replace(/\s+/gu, ' ');
  if (RETRACTION.test(rest) || hasSecondOrder(rest)) {
    return null;
  }
  if (kind === 'item.create') {
    const noun = NEW_ITEM.exec(rest);
    const after = noun === null ? null : rest.slice(noun[0].length);
    return after !== null && (NEW_ITEM_END.test(after) || AFTER_NEW_ITEM.test(after)) ? word : null;
  }
  if (itemKey === null) {
    return null;
  }
  const field = kind === 'item.edit' ? (ITEM_FIELD.exec(rest)?.[0] ?? '') : '';
  const afterField = rest.slice(field.length);
  const tail = afterItemKey(afterField.slice(ITEM_NOUN.exec(afterField)?.[0].length ?? 0), itemKey);
  if (tail === null) {
    return null;
  }
  if (kind === 'item.plan') {
    const place = PLAN_PLACE.test(tail) ? exactPlanPlaceOf(tail) : null;
    return place !== null && isExactChange(action.change, place) ? word : null;
  }
  if (field === '' && !TEXT_EDIT_WORDS.includes(word)) {
    return null;
  }
  const isOrderEnd =
    field === '' && BARE_REWRITE_WORDS.includes(word)
      ? AFTER_EDITED_TEXT.test(tail)
      : ORDER_END.test(tail) ||
        AFTER_EDITED_TEXT.test(tail) ||
        (field !== '' && AFTER_EDITED_FIELD.test(tail)) ||
        (RENAME_WORDS.includes(word) && AFTER_RENAMED_ITEM.test(tail));
  return isOrderEnd && isNamedEdit(action, editableMembersOf(field, word)) ? word : null;
}

/** Whether a clause after a comma, a semicolon or a spaced dash starts with a word that begins another order. */
function hasSecondOrder(rest: string): boolean {
  return rest
    .split(/[,;]| [—–-] /u)
    .slice(1)
    .some((clause) => {
      const first = /^\s*(\p{L}+)/u.exec(clause)?.[1];
      return first !== undefined && SECOND_ORDER_WORDS.has(first);
    });
}

/** Whether the whole body, trailing punctuation off, is a confirmation word: «да», never «да, но потом». */
export function isChatConfirmBody(body: string): boolean {
  const word = normalisedChatText(body).replace(/[\s.!…]+$/u, '');
  return isOneOf(CHAT_CONFIRM_WORDS, word);
}

/** What the action names: nothing for a new item, else the item's number in the project. */
export interface ChatActionTarget {
  readonly item?: number;
}

/** What the target looked like when the PM read it: the item's version. Re-judged at execution (d.11). */
export interface ChatActionBinding {
  readonly version?: number;
}

/** The text members (`title`, `body`): the PM's words, stored on the row, shown as plain text only. */
export interface ChatActionText {
  readonly title?: string;
  readonly body?: string;
}

/** Enums and numbers: the new item's kind and severity, an edit's, or a plan's sprint or queue move. */
export interface ChatActionChange {
  readonly kind?: ItemKind;
  readonly severity?: ItemSeverity | null;
  readonly sprint?: number | null;
  readonly move?: QueueMove;
}

/** `POST …/chat/actions`, the `chat` job's request. */
export interface ChatActionInput {
  readonly kind: ChatActionKind;
  readonly target: ChatActionTarget;
  readonly binding: ChatActionBinding;
  readonly text: ChatActionText | null;
  readonly change: ChatActionChange;
  /** An owner message of this project at most `CHAT_ACTION_MESSAGE_MAX_AGE_MINUTES` old. */
  readonly authorisedBy: string;
  /** The job's idempotency key (`<jobId>:a<n>`): a retry answers the first row. */
  readonly clientKey: string;
  /** The PM's reply that carries the receipt card, written in the same batch (it counts as one of the job's replies). */
  readonly reply: string;
}

const CLIENT_KEY = /^[0-9A-Za-z:_-]{8,64}$/;

function positive(field: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new InputError(field, `${field} must be a positive integer`);
  }
  return value;
}

function itemTarget(value: unknown): ChatActionTarget {
  const target = record(value, ['item']);
  return { item: positive('target', target['item']) };
}

function versionBinding(value: unknown): ChatActionBinding {
  const binding = record(value, ['version']);
  return { version: positive('binding', binding['version']) };
}

function empty(field: string, value: unknown): void {
  if (!isRecord(value) || Object.keys(value).length > 0) {
    throw new InputError(field, `${field} must be {} for this kind`);
  }
}

function absent(field: string, value: unknown): void {
  if (value !== undefined) {
    throw new InputError(field, `${field} is not a member of this kind`);
  }
}

function plainBody(value: string): string {
  return withoutInvisibles(value);
}

/** Re-labels a tracker check's field (`title` → `text.title`), so the 422 names the member of this request. */
function fieldOf(prefix: string, field: string): string {
  return field === 'body' && prefix === 'text' ? 'text.body' : `${prefix}.${field}`;
}

const REPLY_MAX_CHARS = 4000;

function reply(value: unknown): string {
  const cleaned = withoutInvisibles(text('reply', value, Number.MAX_SAFE_INTEGER)).trim();
  if (cleaned.length === 0 || looksBlank(cleaned)) {
    throw new InputError('reply', 'reply must not be blank');
  }
  text('reply', cleaned, REPLY_MAX_CHARS, 1);
  if (new TextEncoder().encode(cleaned).byteLength > 16_384) {
    throw new InputError('reply', 'reply must be at most 16384 bytes');
  }
  return cleaned;
}

function createParts(textValue: unknown, changeValue: unknown): Pick<ChatActionInput, 'text' | 'change'> {
  const textIn = record(textValue, ['title', 'body']);
  const changeIn = record(changeValue, ['kind', 'severity']);
  const checkedItem = checkCreateItemInput({
    title: textIn['title'],
    ...(textIn['body'] === undefined ? {} : { body: textIn['body'] }),
    kind: changeIn['kind'],
    ...(changeIn['severity'] === undefined ? {} : { severity: changeIn['severity'] }),
  });
  if (!checkedItem.ok) {
    const prefix = checkedItem.field === 'kind' || checkedItem.field === 'severity' ? 'change' : 'text';
    throw new InputError(fieldOf(prefix, checkedItem.field), checkedItem.detail);
  }
  const { value } = checkedItem;
  return {
    text: { title: value.title, ...(value.body === '' ? {} : { body: plainBody(value.body) }) },
    change: { kind: value.kind, ...(value.severity === null ? {} : { severity: value.severity }) },
  };
}

function editParts(textValue: unknown, changeValue: unknown): Pick<ChatActionInput, 'text' | 'change'> {
  const textIn = textValue === undefined ? {} : record(textValue, ['title', 'body']);
  const changeIn = changeValue === undefined ? {} : record(changeValue, ['kind', 'severity']);
  const asked = { ...textIn, ...changeIn };
  if (Object.keys(asked).length === 0) {
    throw new InputError('text', 'An edit names a title, body, kind or severity');
  }
  const checkedItem = checkUpdateItemInput(asked);
  if (!checkedItem.ok) {
    const prefix = checkedItem.field === 'kind' || checkedItem.field === 'severity' ? 'change' : 'text';
    throw new InputError(fieldOf(prefix, checkedItem.field), checkedItem.detail);
  }
  const { value } = checkedItem;
  const editedText: ChatActionText = {
    ...(value.title === undefined ? {} : { title: value.title }),
    ...(value.body === undefined ? {} : { body: plainBody(value.body) }),
  };
  return {
    text: Object.keys(editedText).length === 0 ? null : editedText,
    change: {
      ...(value.kind === undefined ? {} : { kind: value.kind }),
      ...(value.severity === undefined ? {} : { severity: value.severity }),
    },
  };
}

function planChange(value: unknown): ChatActionChange {
  const change = record(value, ['sprint', 'move']);
  const hasSprint = 'sprint' in change;
  const hasMove = 'move' in change;
  // One kind of move per action: a sprint and a queue place would be two writes, never one batch.
  if (hasSprint === hasMove) {
    throw new InputError('change', 'A plan names exactly one of sprint and move');
  }
  if (hasMove) {
    if (!isQueueMove(change['move'])) {
      throw new InputError('change.move', 'move is first, up or down');
    }
    return { move: change['move'] };
  }
  const sprint = change['sprint'];
  return { sprint: sprint === null ? null : positive('change.sprint', sprint) };
}

function noteText(value: unknown): ChatActionText {
  const textIn = record(value, ['body']);
  const body = plainBody(text('text.body', textIn['body'], CHAT_NOTE_MAX_LENGTH, 1));
  if (body.trim().length === 0 || looksBlank(body)) {
    throw new InputError('text.body', 'text.body must not be blank');
  }
  return { body };
}

/**
 * The job's request, member by member: a closed kind, the target and binding its kind takes, the text and change
 * members of that kind only, and the tracker's own caps (`checkCreateItemInput`/`checkUpdateItemInput`) with
 * invisible characters removed. Unknown members, and labels, tier or agent of any kind, are refused.
 */
export function checkChatActionInput(body: unknown): InputCheck<ChatActionInput> {
  return checked(() => {
    const input = record(
      body,
      ['kind', 'target', 'binding', 'text', 'change', 'authorisedBy', 'clientKey', 'reply'],
      { nameServerMembers: true },
    );
    const kind = input['kind'];
    if (!isChatActionKind(kind)) {
      throw new InputError('kind', `kind is one of ${CHAT_ACTION_KINDS.join(', ')}`);
    }
    if (!isUlid(input['authorisedBy'])) {
      throw new InputError('authorisedBy', 'authorisedBy is the id of an owner message');
    }
    const clientKey = input['clientKey'];
    if (typeof clientKey !== 'string' || !CLIENT_KEY.test(clientKey)) {
      throw new InputError('clientKey', 'clientKey must be 8 to 64 of [0-9A-Za-z:_-]');
    }
    const common = { kind, authorisedBy: input['authorisedBy'], clientKey, reply: reply(input['reply']) };
    switch (kind) {
      case 'item.create':
        empty('target', input['target']);
        empty('binding', input['binding']);
        return { ...common, target: {}, binding: {}, ...createParts(input['text'], input['change']) };
      case 'item.edit':
        return {
          ...common,
          target: itemTarget(input['target']),
          binding: versionBinding(input['binding']),
          ...editParts(input['text'], input['change']),
        };
      case 'item.plan':
        absent('text', input['text']);
        return {
          ...common,
          target: itemTarget(input['target']),
          binding: versionBinding(input['binding']),
          text: null,
          change: planChange(input['change']),
        };
      case 'comment.note':
        absent('change', input['change']);
        return {
          ...common,
          target: itemTarget(input['target']),
          binding: versionBinding(input['binding']),
          text: noteText(input['text']),
          change: {},
        };
    }
  });
}

/** `POST …/chat`, the owner's send: a message, and the proposal card it answers when it is a confirmation (d.9). */
export interface ChatSendInput {
  readonly body: string;
  readonly clientKey: string;
  readonly confirms?: string;
}

/** A link built from ids alone: the item the action made or names. */
export interface ChatActionLinkDto {
  readonly itemKey: string;
}

/** One action as the console and the `chat` job read it. */
export interface ChatActionDto {
  readonly id: string;
  readonly kind: string;
  readonly target: ChatActionTarget;
  readonly change: ChatActionChange;
  /** The PM's words, plain text only; `[scrubbed]` once the owner masked them. */
  readonly text: ChatActionText | null;
  readonly state: ChatActionViewState;
  /** How an open proposal is confirmed; `null` once it is not open. A `console` card never offers the quick reply. */
  readonly confirmWith: 'word' | 'console' | null;
  readonly link: ChatActionLinkDto | null;
  readonly authorisedBy: string;
  /** The message that carries the receipt: the PM's reply, or the owner's own command. */
  readonly messageId: string;
  readonly jobId: string | null;
  /** The work word the Worker matched for a Tier-A run, `null` for a proposal. */
  readonly matchedWord: string | null;
  readonly confirmedByMessageId: string | null;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly endedAt: string | null;
  /** Moves on every stored transition: what `GET …/chat/actions?changedSince=` pages by. */
  readonly changedAt: string;
}

/** `GET …/chat/actions`: oldest change first; `latestChangeAt` is the newest change of the project. */
export interface ChatActionListDto {
  readonly actions: readonly ChatActionDto[];
  readonly latestChangeAt: string | null;
}

const isPositive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

/** The members of a card this contract knows; a newer Worker may send more (see `isChatActionUnderstood`). */
const TARGET_MEMBERS: ReadonlySet<string> = new Set(['item']);
const TEXT_MEMBERS: ReadonlySet<string> = new Set(['title', 'body']);
const CHANGE_MEMBERS: ReadonlySet<string> = new Set(['kind', 'severity', 'sprint', 'move']);

/*
 * The card guards check the members they know and let others through, so one card from a newer Worker cannot fail
 * the message list it rides on; the console then offers no confirmation for it.
 */
function isTarget(value: unknown): value is ChatActionTarget {
  return isRecord(value) && (value['item'] === undefined || isPositive(value['item']));
}

function isText(value: unknown): value is ChatActionText {
  return (
    isRecord(value) &&
    (value['title'] === undefined || isString(value['title'])) &&
    (value['body'] === undefined || isString(value['body']))
  );
}

function isChange(value: unknown): value is ChatActionChange {
  return (
    isRecord(value) &&
    (value['kind'] === undefined || isItemKind(value['kind'])) &&
    (value['severity'] === undefined || isNullable(value['severity'], isItemSeverity)) &&
    (value['sprint'] === undefined || isNullable(value['sprint'], isPositive)) &&
    (value['move'] === undefined || isQueueMove(value['move']))
  );
}

const hasOnly = (value: object, members: ReadonlySet<string>): boolean =>
  Object.keys(value).every((key) => members.has(key));

/**
 * Whether this contract knows everything the card says: its kind and every member of `target`, `text` and `change`.
 * A card that says more (a newer Worker, an older cached console) may still be dismissed, never confirmed here: the
 * owner would confirm a change they cannot see.
 */
export function isChatActionUnderstood(action: ChatActionDto): boolean {
  return (
    isOneOf(CHAT_ACTION_KINDS, action.kind) &&
    hasOnly(action.target, TARGET_MEMBERS) &&
    hasOnly(action.change, CHANGE_MEMBERS) &&
    (action.text === null || hasOnly(action.text, TEXT_MEMBERS))
  );
}

export function isChatActionDto(value: unknown): value is ChatActionDto {
  if (!isRecord(value)) return false;
  const link = value['link'];
  return (
    isUlid(value['id']) &&
    isString(value['kind']) &&
    isTarget(value['target']) &&
    isChange(value['change']) &&
    isNullable(value['text'], isText) &&
    isChatActionViewState(value['state']) &&
    (value['confirmWith'] === null ||
      value['confirmWith'] === 'word' ||
      value['confirmWith'] === 'console') &&
    (link === null || (isRecord(link) && isString(link['itemKey']))) &&
    isUlid(value['authorisedBy']) &&
    isUlid(value['messageId']) &&
    isNullable(value['jobId'], isUlid) &&
    isNullable(value['matchedWord'], isString) &&
    isNullable(value['confirmedByMessageId'], isUlid) &&
    isTimestamp(value['createdAt']) &&
    isTimestamp(value['expiresAt']) &&
    isNullable(value['endedAt'], isTimestamp) &&
    isTimestamp(value['changedAt'])
  );
}

export function isChatActionListDto(value: unknown): value is ChatActionListDto {
  return (
    isRecord(value) &&
    Array.isArray(value['actions']) &&
    value['actions'].length <= CHAT_ACTIONS_PAGE_MAX &&
    value['actions'].every(isChatActionDto) &&
    isNullable(value['latestChangeAt'], isTimestamp)
  );
}

/** The problem slugs of the action routes and of a confirming send; a client branches on these alone. */
export const CHAT_ACTION_PROBLEMS = [
  'chat-action-invalid',
  'chat-action-unauthorised',
  'chat-action-cap',
  'chat-action-not-found',
  'chat-action-stale',
  'chat-action-expired',
  'chat-action-ended',
  'chat-action-console-only',
  'chat-action-conflict',
  'chat-confirm-word',
] as const;
export type ChatActionProblem = (typeof CHAT_ACTION_PROBLEMS)[number];

/** Why a cited message authorises nothing; another project's message is `not-found`, the same as a missing one. */
export const CHAT_ACTION_UNAUTHORISED_REASONS = ['not-found', 'not-owner', 'too-old'] as const;
export type ChatActionUnauthorisedReason = (typeof CHAT_ACTION_UNAUTHORISED_REASONS)[number];
