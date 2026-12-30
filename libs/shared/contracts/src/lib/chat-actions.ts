import { looksBlank, withoutInvisibles } from '@shared/plain-text';
import { isUlid } from './account';
import type { AnswerCommand, Section } from './answer';
import { isNullable, isString, isTimestamp } from './guards';
import { isOneOf } from './one-of';
import { decisionChoicesOf, isDecisionRevision, type DecisionChoice } from './owner-decision';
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

/**
 * The run and team kinds (#1553 slice 3, ADR 0011 d.7): start a console run, stop it gracefully, pause and resume the
 * team. Each runs only inside the owner's own request, through the code the console's buttons use. A hard stop, a
 * waived month and lifting a budget stop are no chat kind at all: they stay with the console's own confirm (d.10).
 */
export const CHAT_RUN_KINDS = ['run.start', 'run.stop', 'team.pause', 'team.resume'] as const;
export type ChatRunKind = (typeof CHAT_RUN_KINDS)[number];
export const isChatRunKind = (value: unknown): value is ChatRunKind => isOneOf(CHAT_RUN_KINDS, value);

/**
 * The owner's decisions a chat card may carry (#1553 slice 4): approve, reject, done. Go, no-go and override, a design
 * and anything about money, access, legal or a release are no chat decision: the Worker refuses them
 * (`decision-console-only`) when the PM proposes and again when the owner confirms.
 */
export const CHAT_DECISION_KINDS = ['decision.approve', 'decision.reject', 'decision.done'] as const;
export type ChatDecisionKind = (typeof CHAT_DECISION_KINDS)[number];
export const isChatDecisionKind = (value: unknown): value is ChatDecisionKind =>
  isOneOf(CHAT_DECISION_KINDS, value);

/** The tracker command a decision kind gives. */
export const CHAT_DECISION_COMMANDS: Readonly<
  Record<ChatDecisionKind, Extract<AnswerCommand, 'approve' | 'reject' | 'done'>>
> = {
  'decision.approve': 'approve',
  'decision.reject': 'reject',
  'decision.done': 'done',
};

/** The closed list of kinds this build knows. A kind nobody classified is console-confirm-only (`chatActionTierOf`). */
export const CHAT_ACTION_KINDS = [
  'item.create',
  'item.edit',
  'item.plan',
  'comment.note',
  ...CHAT_RUN_KINDS,
  ...CHAT_DECISION_KINDS,
] as const;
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
  'run.start': 'owner',
  'run.stop': 'owner',
  'team.pause': 'owner',
  'team.resume': 'owner',
  'decision.approve': 'owner',
  'decision.reject': 'owner',
  'decision.done': 'owner',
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
export const CHAT_WORK_WORDS: Readonly<
  Record<Exclude<ChatActionKind, 'comment.note' | ChatRunKind | ChatDecisionKind>, readonly string[]>
> = {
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

/** What follows the verb of an order: ` новую задачу`, ` описание задачи`, ` в спринт 2`. */
const NEW_ITEM =
  /^ (?:(?:новую|новые|новый|a|an|new|a new) )?(?:задачу|задачи|баг|фичу|task|tasks|bug|feature)(?=$|[ :.,])/u;
const ITEM_FIELD =
  /^ (?:the )?(?:заголовок|название|описание|текст|опечатку|title|name|description|text|typo)(?= )(?: (?:в|у|для|in|of|for))?/u;
const ITEM_NOUN = /^ (?:the )?(?:задачу|задачи|задаче|задача|баг|task|item|issue|bug)(?= )/u;

/**
 * What may follow the object of an order, so a longer phrase is not read as one: «задачу в Jira», "a task list" and
 * "TC-12 in Rust" order something else. The end of the message, a final `.` or a `:` always may (a comma or a dash
 * never reaches here, `CLAUSE_BREAK`); then, per kind, a few words that start the order's own detail. Anything else is
 * a card: a missed order costs a tap, a misread one runs.
 */
const ORDER_END = /^(?:\.?$|:)/u;
/** A new item's order ends at the noun, or names the item after a colon: «заведи задачу: экспорт», never «— в Jira». */
const NEW_ITEM_END = /^(?:\.?$|:)/u;
/**
 * Words that take the order back or put it off («не сейчас», «потом», "never mind"), anywhere in the order: the owner
 * did not order it after all, or not now. Most come after a comma and leave a card by `CLAUSE_BREAK` already.
 */
const RETRACTION =
  /(?:^|[^\p{L}])(?:нет|не надо|не нужно|не сейчас|потом|отмена|отбой|забудь|not now|never mind|nevermind|forget it|scratch that|cancel that)(?=$|[^\p{L}])/u;
/** What may end an order that runs at once: a full stop, an exclamation mark or an ellipsis, nothing after them. */
const CLOSING_PUNCTUATION = /[.!…]+$/u;
/**
 * What splits a message into more than one clause or sentence, once its closing punctuation is off: a line break, a
 * comma, a semicolon, an inner `.`/`!`/`…` or a spaced dash. An order that runs at once is one clause (SECURITY Low
 * residual 1 on PR #1590): a self-correction or an alternative after the order ("…, no, 3", "…, or not", "! Wait,
 * sprint 3", «…, точнее в 3») is a later clause, so it leaves a card whatever its words. Closed, unlike a word list.
 */
const CLAUSE_BREAK = /[\n\r\u2028\u2029,;.!…&]|\s[—–-]\s/u;

/**
 * A second order joined by «и»/«а»/"and"/"plus" inside the one clause («переименуй TC-12 в Экспорт и закрой», QA on
 * PR #1590). A joined word starts an order when it is a verb the chat knows to order with, or, in Russian, has an
 * imperative's ending (`-й`, `-ь`, `-йте`, `-ьте`, `-ите`, not an adjective's `-ый`/`-ий`), so «импорт и экспорт»
 * stays a title while «и сделай» does not. A noun with such an ending («и роль») is a card too: in doubt, a card.
 * «Затем», «также», "then" and "also" start a second order anywhere.
 */
const JOINED_WORD = /(?:^|\s)(?:и|а|and|plus)\s+(\p{L}+)/gu;
const SEQUENCE_WORD = /(?:^|[^\p{L}])(?:затем|также|then|also)(?=$|[^\p{L}])/u;
const RUSSIAN_IMPERATIVE = /^\p{Script=Cyrillic}{2,}(?:[^ыи]й|ь|йте|ьте|ите)$/u;
const ORDER_VERBS: ReadonlySet<string> = new Set([
  ...Object.values(CHAT_WORK_WORDS).flat(),
  ...['удали', 'перенеси', 'запусти', 'отмени', 'напиши', 'сохрани', 'опусти', 'подними', 'заведи', 'убери'],
  ...['верни', 'выкати', 'смёрджи', 'смерджи', 'слей', 'обнови', 'назначь', 'пометь', 'одобри', 'отклони'],
  ...['close', 'delete', 'remove', 'cancel', 'merge', 'add', 'move', 'create', 'rename', 'edit', 'rewrite'],
  ...['schedule', 'start', 'stop', 'pause', 'resume', 'approve', 'reject', 'assign', 'mark', 'set', 'put'],
  ...['make', 'open', 'reopen', 'ship', 'deploy', 'release', 'update', 'change', 'fix', 'label', 'drop'],
]);

/** Whether the order goes on to another one: a joined verb (`JOINED_WORD`) or a sequence word. */
function hasSecondOrder(rest: string): boolean {
  if (SEQUENCE_WORD.test(rest)) {
    return true;
  }
  return [...rest.matchAll(JOINED_WORD)].some(
    ([, word = '']) => ORDER_VERBS.has(word) || RUSSIAN_IMPERATIVE.test(word),
  );
}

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

/**
 * The place a plan order names, which must be the whole tail after the key but for closing punctuation; `null` when it
 * is not exact. Nothing may follow the place (SECURITY Low residual 1 on PR #1590): a self-correction («в спринт 2,
 * точнее в 3», "to sprint 2, no, 3", «в спринт 2.5») would otherwise run the first value.
 */
function exactPlanPlaceOf(tail: string): ChatActionChange | null {
  const place = tail.replace(CLOSING_PUNCTUATION, '');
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

/** The whole normalised body of a confirming send must be one of these (d.9); a decision has its own words below. */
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
 * whole message is the order: one line and one clause (`CLAUSE_BREAK`: no comma, semicolon, spaced dash or sentence
 * before a closing `.`/`!`/`…`), in one of these shapes, and a message with a question mark never is one:
 *
 * - `item.create`: verb + «задачу»|`task`…, then the end, a colon and the item, or «про»|`about`… (never «— в Jira»,
 *   «, но …», "list");
 * - `item.edit`: verb + the item's key, for a verb that is about text, or any edit verb + a field + the key; then the
 *   end, a `:`, how the text should change («короче»), «на»|`to` after a field («заголовок TC-12 на …»)
 *   and «в»|`to` after a rename; a bare «перепиши»|`rewrite` only with how the text should change;
 * - `item.plan`: verb + the key + its place right after it («в спринт 2», «выше», "to the top"), and nothing after the
 *   place but closing punctuation.
 *
 * The order must also name exactly what `action` does (PR #1590), or it is a card, never a refusal: a plan's place
 * equals `action.change` (`exactPlanPlaceOf`: a sprint number, out of the sprint, one queue move; a relative sprint or
 * «в конец» is never exact), and an edit changes only the text the order named (`editableMembersOf`) and no `change`
 * member at all.
 *
 * A later clause is never an order's detail: a self-correction («в спринт 2, точнее в 3», "Create a task about export,
 * no"), a retraction («нет, не надо»), a second order («…, потом закрой TC-3») and a later line all leave a card, and so
 * does a retraction or a delay inside the clause («не сейчас», "never mind").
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
  if (
    kind === 'comment.note' ||
    isChatRunKind(kind) ||
    isChatDecisionKind(kind) ||
    word === null ||
    !CHAT_WORK_WORDS[kind].includes(word)
  ) {
    return null;
  }
  const text = normalisedChatText(body);
  if (text.includes('?')) {
    return null;
  }
  if (CLAUSE_BREAK.test(text.replace(CLOSING_PUNCTUATION, ''))) {
    return null;
  }
  const rest = text.slice(word.length).replace(/\s+/gu, ' ');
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
    const place = exactPlanPlaceOf(tail);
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

/**
 * The owner's command words (ADR 0011 d.9, the architect's list): a target-less word that runs its own kind from the
 * owner's own send, with no proposal. Deliberately the list alone: «запусти команду», «поставь на паузу до завтра»
 * and every other sentence go to the PM, who may only propose.
 */
export const CHAT_COMMAND_WORDS: Readonly<Record<ChatRunKind, readonly string[]>> = {
  'run.start': ['запускай', 'старт', 'start'],
  'run.stop': ['стоп', 'stop'],
  // The board's own words count too («Возобновить», «Приостановить»), so a paused team's owner hits one at once.
  'team.pause': ['пауза', 'pause', 'приостанови', 'приостановить'],
  'team.resume': ['продолжай', 'продолжить', 'возобнови', 'возобновить', 'resume'],
};

export interface ChatCommand {
  readonly kind: ChatRunKind;
  readonly word: string;
}

/**
 * The command the owner's message is, or `null`: the WHOLE normalised body (invisible characters out, trimmed,
 * lower-cased, a closing run of `.`, `!` or `…` off) must be one command word. «не запускай», «стоп, паузу не надо»,
 * «старт?», a quote, a second line or a pasted text are messages for the PM.
 */
export function chatCommandOf(body: string): ChatCommand | null {
  const word = normalisedChatText(body).replace(/[\s.!…]+$/u, '');
  for (const kind of CHAT_RUN_KINDS) {
    if (CHAT_COMMAND_WORDS[kind].includes(word)) {
      return { kind, word };
    }
  }
  return null;
}

/**
 * Why a run or team command ran nothing, from the owner's word, a tap or a confirming send; the console words each one
 * with what to do next. `not-console-tracker`: only a project on the console's tracker takes them (the buttons of a
 * GitHub or cut-over project write the GitHub run log); `team-paused`, `run-active`, `run-stopping`, `run-idle`,
 * `team-already-paused`, `team-not-paused`: the state does not allow it; `no-runner`: no runner may serve the project;
 * `runner-offline`: one may, but none is online and unpaused now; `access-source-hosted`: a subscription project never
 * runs on GitHub Actions; `job-exists`: an orchestrator job is already queued or running; `budget-stop`: the month's
 * budget holds the team, which only the console's own «Resume this month» lifts (d.10).
 */
export const CHAT_COMMAND_REFUSALS = [
  // Starting from the chat is switched off on this console; the owner starts the team from the board.
  'start-off',
  'not-console-tracker',
  'team-paused',
  'run-active',
  'run-stopping',
  'run-idle',
  'team-already-paused',
  'team-not-paused',
  'no-runner',
  'runner-offline',
  'access-source-hosted',
  'job-exists',
  'budget-stop',
  // The pause changed between the judgement and the write: the one the owner saw is not the one in force.
  'pause-changed',
  // The account's work is stopped (#1559); only the console resumes it.
  'account-stopped',
  // A decision word alone (#1553 slice 4): it names no card, so it decides nothing; the PM answers with one.
  'decision-needs-card',
] as const;
export type ChatCommandRefusal = (typeof CHAT_COMMAND_REFUSALS)[number];
export const isChatCommandRefusal = (value: unknown): value is ChatCommandRefusal =>
  isOneOf(CHAT_COMMAND_REFUSALS, value);

/** A command or decision word that ran nothing: the kind and why, for the line under the owner's message. */
export interface ChatCommandRefusedDto {
  readonly kind: ChatRunKind | ChatDecisionKind;
  readonly reason: ChatCommandRefusal;
}

export function isChatCommandRefusedDto(value: unknown): value is ChatCommandRefusedDto {
  return (
    isRecord(value) &&
    (isChatRunKind(value['kind']) || isChatDecisionKind(value['kind'])) &&
    isChatCommandRefusal(value['reason'])
  );
}

/** The words that confirm a decision card, each kind's own; «да» and «ок» confirm none of them. */
export const CHAT_DECISION_WORDS: Readonly<Record<ChatDecisionKind, readonly string[]>> = {
  'decision.approve': ['одобряю', 'утверждаю', 'approve'],
  'decision.reject': ['отклоняю', 'reject'],
  'decision.done': ['готово', 'сделано', 'done'],
};

export interface ChatDecisionWord {
  readonly kind: ChatDecisionKind;
  readonly word: string;
  /** What follows the word when it is shaped like an item's key, normalised (`tc-12`); not checked to be one. */
  readonly key: string | null;
}

const DECISION_BODY = /^(\p{L}+)(?:\s+([\p{L}\p{N}]{1,16}-\d{1,9}))?$/u;

/**
 * The decision word the owner's message is, or `null`: the WHOLE normalised body, closing punctuation off, must be one
 * decision word, optionally followed by an item's key. «не одобряю», «одобряю, но…» and a second line are messages.
 */
export function chatDecisionWordOf(body: string): ChatDecisionWord | null {
  const match = DECISION_BODY.exec(normalisedChatText(body).replace(/[\s.!…]+$/u, ''));
  const word = match?.[1];
  if (word === undefined) {
    return null;
  }
  const kind = CHAT_DECISION_KINDS.find((candidate) => CHAT_DECISION_WORDS[candidate].includes(word));
  return kind === undefined ? null : { kind, word, key: match?.[2] ?? null };
}

/** Whether a decision word's key is exactly `itemKey`: letter for letter, so no look-alike and no longer number. */
export const isChatDecisionKeyOf = (key: string, itemKey: string): boolean =>
  key === itemKey.normalize('NFKC').toLowerCase();

// A key's shape: a project's prefix is 2-5 letters. Any letters and any dash, so a look-alike is a key too.
const LEADING_KEY = /^(\p{L}{2,5})[\p{Pd}−](\p{Nd}+)/u;

/**
 * The reason of a reject: the owner's whole message, invisible characters out, minus only a leading «отклоняю» (with
 * this item's key after it) and what separates it from the rest. The words stay the owner's, a «не» included; `''` when
 * the message gives no reason, `null` when the key after «отклоняю» is not this item's.
 */
export function chatRejectReasonOf(body: string, itemKey: string): string | null {
  const text = withoutInvisibles(body).trim();
  const words = CHAT_DECISION_WORDS['decision.reject'].join('|');
  const lead = new RegExp(`^(?:${words})(?![\\p{L}\\p{N}_-])`, 'iu').exec(text);
  if (lead === null) {
    return text;
  }
  const separators = /^[\s:,.;!…—–-]+/u;
  const rest = text.slice(lead[0].length).replace(separators, '');
  const key = LEADING_KEY.exec(rest);
  if (key === null) {
    return rest.trim();
  }
  const after = rest.slice(key[0].length);
  const isOwn =
    isChatDecisionKeyOf(`${key[1] ?? ''}-${key[2] ?? ''}`.normalize('NFKC').toLowerCase(), itemKey) &&
    !/^[\p{L}\p{N}_]/u.test(after);
  return isOwn ? after.replace(separators, '').trim() : null;
}

/** Whether the whole body, trailing punctuation off, is a confirmation word: «да», never «да, но потом». */
export function isChatConfirmBody(body: string): boolean {
  const word = normalisedChatText(body).replace(/[\s.!…]+$/u, '');
  return isOneOf(CHAT_CONFIRM_WORDS, word);
}

/**
 * Whether `body` is the word that confirms `action`: for a decision its kind's own word, alone or with this item's key
 * (never «да»), for any other card a confirmation word. The Worker judges the same again.
 */
export function confirmsChatAction(action: Pick<ChatActionDto, 'kind' | 'link'>, body: string): boolean {
  if (!isChatDecisionKind(action.kind)) {
    return isChatConfirmBody(body);
  }
  const word = chatDecisionWordOf(body);
  return (
    word?.kind === action.kind &&
    (word.key === null || (action.link !== null && isChatDecisionKeyOf(word.key, action.link.itemKey)))
  );
}

/** What the action names: nothing for a new item, else the item's number in the project. */
export interface ChatActionTarget {
  readonly item?: number;
}

/**
 * What the target looked like when the PM read it, re-judged at execution (d.11): the item's version; for a run kind
 * the run on (`run`, `null` when idle: `run.start` binds `null`, `run.stop` the run it stops); for a team kind when the
 * pause began (`pausedAt`, `null` when not paused: `team.pause` binds `null`, `team.resume` the pause it lifts).
 */
export interface ChatActionBinding {
  readonly version?: number;
  readonly run?: string | null;
  readonly pausedAt?: string | null;
  /** A decision's open question and its option card's revision, `null` when the item has none. */
  readonly askId?: number | null;
  readonly revision?: string | null;
  /** The Worker's own, never the PM's: a digest of what moves no version (files, links, the newest decision). */
  readonly extras?: string;
  /** The Worker's own: an approve that only releases a proposed item to the team and answers no question. */
  readonly plain?: true;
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
  /** An approve on an option card: every question once, in question order. */
  readonly choices?: readonly DecisionChoice[];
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

/**
 * A decision's binding, exactly `{version, askId, revision}`. `extras` and `plain` are the Worker's: a request with
 * either is refused.
 */
function decisionBinding(value: unknown): ChatActionBinding {
  const binding = record(value, ['version', 'askId', 'revision']);
  const { askId, revision } = binding;
  if (revision !== null && !isDecisionRevision(revision)) {
    throw new InputError('binding', 'binding.revision is the option card’s revision, or null');
  }
  return {
    version: positive('binding', binding['version']),
    askId: askId === null ? null : positive('binding', askId),
    revision,
  };
}

/** An approve on an option card chooses every question; nothing else carries choices. */
function decisionChange(kind: ChatDecisionKind, revision: string | null, value: unknown): ChatActionChange {
  if (kind !== 'decision.approve' || revision === null) {
    absent('change', value);
    return {};
  }
  const choices = decisionChoicesOf(record(value, ['choices'])['choices']);
  if ('field' in choices) {
    throw new InputError('change.choices', choices.detail);
  }
  return { choices: [...choices].sort((a, b) => a.number - b.number) };
}

const PAUSED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

/** A run kind's binding: exactly `{run}` or `{pausedAt}`, `null` for the idle or unpaused state the kind starts from. */
function runBinding(kind: ChatRunKind, value: unknown): ChatActionBinding {
  if (kind === 'run.start' || kind === 'run.stop') {
    const run = record(value, ['run'])['run'];
    if (kind === 'run.start' ? run !== null : !isUlid(run)) {
      throw new InputError(
        'binding',
        kind === 'run.start'
          ? 'binding.run is null: a start binds the idle team'
          : 'binding.run is the run it stops',
      );
    }
    return { run: run as string | null };
  }
  const pausedAt = record(value, ['pausedAt'])['pausedAt'];
  const isValid =
    kind === 'team.pause'
      ? pausedAt === null
      : typeof pausedAt === 'string' && PAUSED_AT.test(pausedAt) && Number.isFinite(Date.parse(pausedAt));
  if (!isValid) {
    throw new InputError(
      'binding',
      kind === 'team.pause'
        ? 'binding.pausedAt is null: a pause binds the running team'
        : 'binding.pausedAt is when the pause it lifts began',
    );
  }
  return { pausedAt: pausedAt as string | null };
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
      case 'run.start':
      case 'run.stop':
      case 'team.pause':
      case 'team.resume':
        empty('target', input['target']);
        absent('text', input['text']);
        absent('change', input['change']);
        return { ...common, target: {}, binding: runBinding(kind, input['binding']), text: null, change: {} };
      case 'decision.approve':
      case 'decision.reject':
      case 'decision.done': {
        absent('text', input['text']);
        const binding = decisionBinding(input['binding']);
        return {
          ...common,
          target: itemTarget(input['target']),
          binding,
          text: null,
          change: decisionChange(kind, binding.revision ?? null, input['change']),
        };
      }
    }
  });
}

/** `POST …/chat`, the owner's send: a message, and the proposal card it answers when it is a confirmation (d.9). */
export interface ChatSendInput {
  readonly body: string;
  readonly clientKey: string;
  readonly confirms?: string;
  /** #1555: the ids of the files the message carries; never beside `confirms`. */
  readonly attachments?: readonly string[];
}

/** A link built from ids alone: the item the action made or names. */
export interface ChatActionLinkDto {
  readonly itemKey: string;
}

/** One question of an option card, as the item asks it now, with the option the card would choose. */
export interface ChatDecisionQuestionDto {
  readonly number: number;
  readonly text: string;
  /** `null` on a reject, which chooses nothing. */
  readonly chosen: { readonly letter: string; readonly text: string } | null;
}

/**
 * What an open decision card decides, read by the Worker from the item and the owner's message, never from the PM. All
 * of it is plain text: `ask` and the questions are the team's words, `itemBody` the item's, `reason` the owner's own.
 */
export interface ChatDecisionCardDto {
  readonly itemKey: string;
  readonly title: string;
  /** The question's section; `null` for a plain approve. */
  readonly section: Section | null;
  /** An approve that answers no question: it lets the team take the item into work at its next run. */
  readonly isPlainApprove: boolean;
  readonly ask: string | null;
  readonly questions: readonly ChatDecisionQuestionDto[];
  /** A reject's reason: the owner's message as it will be recorded. */
  readonly reason: string | null;
  /** The whole body of an item an approve is about, `''` when it has none; `null` on any other decision. */
  readonly itemBody: string | null;
}

/**
 * Whose pause a resume from the chat lifted (#1553 slice 3), stored with its receipt: the owner's (or anyone's who is not
 * the system), the team's own after a failure streak, or another system pause. A budget pause is never lifted here.
 */
export const CHAT_LIFTED_PAUSES = ['owner', 'failure-streak', 'other'] as const;
export type ChatLiftedPause = (typeof CHAT_LIFTED_PAUSES)[number];
export const isChatLiftedPause = (value: unknown): value is ChatLiftedPause =>
  (CHAT_LIFTED_PAUSES as readonly unknown[]).includes(value);

/** One action as the console and the `chat` job read it. */
export interface ChatActionDto {
  readonly id: string;
  readonly kind: string;
  readonly target: ChatActionTarget;
  readonly change: ChatActionChange;
  /** The PM's words, plain text only; `[scrubbed]` once the owner masked them. */
  readonly text: ChatActionText | null;
  readonly state: ChatActionViewState;
  /**
   * How an open proposal is confirmed: `word` by a word or a tap, `tap` by the card's button alone, `console` never
   * from the chat; `null` once it is not open, or when its item moved so the card can no longer say what it decides.
   */
  readonly confirmWith: 'word' | 'tap' | 'console' | null;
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
  /** An executed `team.resume`: whose pause it lifted. Absent otherwise and from an older API. */
  readonly liftedPause?: ChatLiftedPause;
  /** An executed `team.resume` that lifted the pause while the account's work stayed stopped (#1559). */
  readonly liftedWhileAccountStopped?: true;
  /** The PM had attached files before it when it proposed this (#1555): its text may say what a file shows. */
  readonly fromFiles?: true;
  /** A `decision.*` card alone: what it decides while it is open, `null` once it is not or its item moved. */
  readonly decision?: ChatDecisionCardDto | null;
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
const CHANGE_MEMBERS: ReadonlySet<string> = new Set(['kind', 'severity', 'sprint', 'move', 'choices']);
const DECISION_MEMBERS: ReadonlySet<string> = new Set([
  'itemKey',
  'title',
  'section',
  'isPlainApprove',
  'ask',
  'questions',
  'reason',
  'itemBody',
]);
const QUESTION_MEMBERS: ReadonlySet<string> = new Set(['number', 'text', 'chosen']);
const CHOSEN_MEMBERS: ReadonlySet<string> = new Set(['letter', 'text']);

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
    (value['move'] === undefined || isQueueMove(value['move'])) &&
    (value['choices'] === undefined || !('field' in decisionChoicesOf(value['choices'])))
  );
}

const SECTIONS: readonly Section[] = ['question', 'design', 'release', 'owner', 'local'];

function isDecisionQuestion(value: unknown): value is ChatDecisionQuestionDto {
  if (!isRecord(value)) return false;
  const chosen = value['chosen'];
  return (
    isPositive(value['number']) &&
    isString(value['text']) &&
    (chosen === null || (isRecord(chosen) && isString(chosen['letter']) && isString(chosen['text'])))
  );
}

function isDecisionCard(value: unknown): value is ChatDecisionCardDto {
  return (
    isRecord(value) &&
    isString(value['itemKey']) &&
    isString(value['title']) &&
    (value['section'] === null || isOneOf(SECTIONS, value['section'])) &&
    typeof value['isPlainApprove'] === 'boolean' &&
    isNullable(value['ask'], isString) &&
    Array.isArray(value['questions']) &&
    value['questions'].every(isDecisionQuestion) &&
    isNullable(value['reason'], isString) &&
    isNullable(value['itemBody'], isString)
  );
}

const hasOnly = (value: object, members: ReadonlySet<string>): boolean =>
  Object.keys(value).every((key) => members.has(key));

/**
 * Whether a decision card shows everything it decides: only members this contract knows, a reject with its reason, an
 * approve with the item's text, and exactly one drawn option for each choice it would record.
 */
function isDecisionShown(action: ChatActionDto): boolean {
  const { decision, change } = action;
  if (decision === null || decision === undefined || !hasOnly(decision, DECISION_MEMBERS)) {
    return false;
  }
  const isWhole = decision.questions.every(
    (question) =>
      hasOnly(question, QUESTION_MEMBERS) &&
      (question.chosen === null || hasOnly(question.chosen, CHOSEN_MEMBERS)),
  );
  const choices = change.choices ?? [];
  const areChoicesShown = choices.every((choice) =>
    decision.questions.some(
      (question) => question.number === choice.number && question.chosen?.letter === choice.letter,
    ),
  );
  const isApprove = action.kind === 'decision.approve';
  return (
    isWhole &&
    areChoicesShown &&
    (!isApprove ||
      (decision.itemBody !== null && decision.questions.every((question) => question.chosen !== null))) &&
    (action.kind !== 'decision.reject' || decision.reason !== null)
  );
}

/**
 * Whether this contract knows everything the card says: its kind, every member of `target`, `text` and `change`, and
 * for a decision all it decides. A card that says more (a newer Worker, an older cached console) may still be
 * dismissed, never confirmed here: the owner would confirm a change they cannot see.
 */
export function isChatActionUnderstood(action: ChatActionDto): boolean {
  return (
    isOneOf(CHAT_ACTION_KINDS, action.kind) &&
    hasOnly(action.target, TARGET_MEMBERS) &&
    hasOnly(action.change, CHANGE_MEMBERS) &&
    (action.text === null || hasOnly(action.text, TEXT_MEMBERS)) &&
    (!isChatDecisionKind(action.kind) || isDecisionShown(action))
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
      value['confirmWith'] === 'tap' ||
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
    isTimestamp(value['changedAt']) &&
    (value['liftedPause'] === undefined || isChatLiftedPause(value['liftedPause'])) &&
    (value['liftedWhileAccountStopped'] === undefined || value['liftedWhileAccountStopped'] === true) &&
    (value['fromFiles'] === undefined || value['fromFiles'] === true) &&
    (value['decision'] === undefined || isNullable(value['decision'], isDecisionCard))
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
  'chat-command-refused',
  // A decision the chat never takes (`reason`: `CHAT_DECISION_CONSOLE_ONLY_REASONS`); the owner decides in the console.
  'decision-console-only',
  // The owner's message gives a reject no reason (`missing`) or more than a decision keeps (`too-long`).
  'decision-reason-invalid',
] as const;
export type ChatActionProblem = (typeof CHAT_ACTION_PROBLEMS)[number];

/** Why a cited message authorises nothing; another project's message is `not-found`, the same as a missing one. */
export const CHAT_ACTION_UNAUTHORISED_REASONS = ['not-found', 'not-owner', 'too-old'] as const;
export type ChatActionUnauthorisedReason = (typeof CHAT_ACTION_UNAUTHORISED_REASONS)[number];

/**
 * Why a decision is the console's alone: a release (go, no-go, override), a design, a category about money, legal
 * exposure, access or a release, options written in an item the owner did not create, or a protected label.
 */
export const CHAT_DECISION_CONSOLE_ONLY_REASONS = [
  'release',
  'design',
  'sensitive',
  'untrusted-options',
  'protected',
] as const;
export type ChatDecisionConsoleOnlyReason = (typeof CHAT_DECISION_CONSOLE_ONLY_REASONS)[number];
