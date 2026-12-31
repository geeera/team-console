import { isUlid } from './account';
import { isCount, isTimestamp } from './guards';
import { BUDGET_PAUSER } from './job';
import { isOrchestrationWaitReason, type OrchestrationWaitReason } from './orchestration';
import { InputError, checked, isRecord, record, type InputCheck } from './tracker/inputs';
import { isAskCategory, type AskCategory } from './tracker/vocabulary';

/**
 * The team's own lines in the PM chat (#1553 slice 5a, ADR 0011 "As built (slice 5a)", migration 0089): the console
 * writes a notice into the thread on a closed list of events, with no model turn. A notice holds item numbers, ask
 * ids, run and step ids, enums, instants and a job id (threat model N3); the console words it from the kind and the
 * enums, and looks titles up from its own reads. It is not a message: it never answers an owner message and can never
 * be cited as an action's `authorisedBy`.
 */

export const CHAT_NOTICE_KINDS = ['run.ended', 'run.waiting', 'team.paused', 'question.opened'] as const;
export type ChatNoticeKind = (typeof CHAT_NOTICE_KINDS)[number];
export const isChatNoticeKind = (value: unknown): value is ChatNoticeKind =>
  (CHAT_NOTICE_KINDS as readonly unknown[]).includes(value);

/** The owner's per-project switch: `quiet` keeps the notices and sends no push, `off` writes none. */
export const CHAT_NOTICE_MODES = ['on', 'quiet', 'off'] as const;
export type ChatNoticeMode = (typeof CHAT_NOTICE_MODES)[number];
export const isChatNoticeMode = (value: unknown): value is ChatNoticeMode =>
  (CHAT_NOTICE_MODES as readonly unknown[]).includes(value);

/** Questions asked within this many minutes of a group's first one join its notice. */
export const CHAT_NOTICE_GROUP_MINUTES = 10;
/** A notice lists at most this many items or events; its count goes on past it. */
export const CHAT_NOTICE_LIST_MAX = 20;
/** New `question.opened` notices per project per hour; past it the questions screen is the record (N5). */
export const CHAT_NOTICES_PER_HOUR = 12;
/** The most notices one page of the thread carries. */
export const CHAT_NOTICES_PER_PAGE = 50;

export const CHAT_NOTICE_PAUSERS = ['system:failure-streak', BUDGET_PAUSER] as const;
export type ChatNoticePauser = (typeof CHAT_NOTICE_PAUSERS)[number];

/** How a run ended that the owner did not end: a Stop of the owner's own writes no notice (S13). */
export const CHAT_NOTICE_END_REASONS = ['done', 'cap'] as const;
export type ChatNoticeEndReason = (typeof CHAT_NOTICE_END_REASONS)[number];

/** `run.ended`: the run, how it ended, its steps and the items of the tasks it finished. */
export interface RunEndedNoticePayload {
  readonly run: string;
  readonly reason: ChatNoticeEndReason;
  readonly steps: number;
  /** At most `CHAT_NOTICE_LIST_MAX`, ascending. */
  readonly items: readonly number[];
  readonly itemCount: number;
}

/** `run.waiting`: one wait of a run, named by its step; the items whose questions it waits on. */
export interface RunWaitingNoticePayload {
  readonly run: string;
  readonly step: number;
  readonly reason: OrchestrationWaitReason;
  /** Items with an open question when the wait began (owner and blocked waits only); at most `CHAT_NOTICE_LIST_MAX`. */
  readonly items: readonly number[];
  readonly itemCount: number;
}

/** `team.paused`: a pause the console made, never the owner's own. */
export interface TeamPausedNoticePayload {
  readonly pausedBy: ChatNoticePauser;
  readonly pausedAt: string;
  /** The finish that paused it; `null` when the lease sweep did. */
  readonly job: string | null;
}

export interface QuestionOpenedEvent {
  readonly at: string;
  readonly item: number;
  readonly ask: number;
  readonly category: AskCategory;
}

/** `question.opened` outside a run: the questions of one window (`CHAT_NOTICE_GROUP_MINUTES`), oldest first. */
export interface QuestionOpenedNoticePayload {
  /** At most `CHAT_NOTICE_LIST_MAX`. */
  readonly events: readonly QuestionOpenedEvent[];
  readonly count: number;
}

interface ChatNoticeBase {
  readonly id: string;
  readonly createdAt: string;
  /** Later than `createdAt` once another event joined the group. */
  readonly updatedAt: string;
}

export type ChatNoticeDto =
  | (ChatNoticeBase & { readonly kind: 'run.ended'; readonly payload: RunEndedNoticePayload })
  | (ChatNoticeBase & { readonly kind: 'run.waiting'; readonly payload: RunWaitingNoticePayload })
  | (ChatNoticeBase & { readonly kind: 'team.paused'; readonly payload: TeamPausedNoticePayload })
  | (ChatNoticeBase & { readonly kind: 'question.opened'; readonly payload: QuestionOpenedNoticePayload });

/** A notice of a kind this console does not know: drawn as a generic line, never a failed page. */
export interface UnknownChatNoticeDto extends ChatNoticeBase {
  readonly kind: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

const isPositive = (value: unknown): value is number => isCount(value) && value > 0;

const isItemList = (items: unknown, count: unknown): boolean =>
  Array.isArray(items) &&
  items.length <= CHAT_NOTICE_LIST_MAX &&
  items.every(isPositive) &&
  isCount(count) &&
  count >= items.length;

export function isRunEndedNoticePayload(value: unknown): value is RunEndedNoticePayload {
  return (
    isRecord(value) &&
    isUlid(value['run']) &&
    (CHAT_NOTICE_END_REASONS as readonly unknown[]).includes(value['reason']) &&
    isCount(value['steps']) &&
    isItemList(value['items'], value['itemCount'])
  );
}

export function isRunWaitingNoticePayload(value: unknown): value is RunWaitingNoticePayload {
  return (
    isRecord(value) &&
    isUlid(value['run']) &&
    isPositive(value['step']) &&
    isOrchestrationWaitReason(value['reason']) &&
    isItemList(value['items'], value['itemCount'])
  );
}

export function isTeamPausedNoticePayload(value: unknown): value is TeamPausedNoticePayload {
  return (
    isRecord(value) &&
    (CHAT_NOTICE_PAUSERS as readonly unknown[]).includes(value['pausedBy']) &&
    isTimestamp(value['pausedAt']) &&
    (value['job'] === null || isUlid(value['job']))
  );
}

const isQuestionOpenedEvent = (value: unknown): value is QuestionOpenedEvent =>
  isRecord(value) &&
  isTimestamp(value['at']) &&
  isPositive(value['item']) &&
  isPositive(value['ask']) &&
  isAskCategory(value['category']);

export function isQuestionOpenedNoticePayload(value: unknown): value is QuestionOpenedNoticePayload {
  if (!isRecord(value)) return false;
  const events = value['events'];
  return (
    Array.isArray(events) &&
    events.length >= 1 &&
    events.length <= CHAT_NOTICE_LIST_MAX &&
    events.every(isQuestionOpenedEvent) &&
    isCount(value['count']) &&
    value['count'] >= events.length
  );
}

const PAYLOAD_GUARDS: Readonly<Record<ChatNoticeKind, (payload: unknown) => boolean>> = {
  'run.ended': isRunEndedNoticePayload,
  'run.waiting': isRunWaitingNoticePayload,
  'team.paused': isTeamPausedNoticePayload,
  'question.opened': isQuestionOpenedNoticePayload,
};

/** A notice of a known kind with that kind's payload. */
export function isChatNoticeDto(value: unknown): value is ChatNoticeDto {
  return (
    isAnyChatNoticeDto(value) && isChatNoticeKind(value.kind) && PAYLOAD_GUARDS[value.kind](value.payload)
  );
}

/**
 * Any well-formed notice, a kind a newer API adds included: the console keeps it as a generic line. A known kind
 * with a payload that does not fit is refused, so its words are never drawn from a wrong shape.
 */
export function isAnyChatNoticeDto(value: unknown): value is UnknownChatNoticeDto {
  return (
    isRecord(value) &&
    isUlid(value['id']) &&
    typeof value['kind'] === 'string' &&
    /^[a-z.-]{1,32}$/.test(value['kind']) &&
    isRecord(value['payload']) &&
    isTimestamp(value['createdAt']) &&
    isTimestamp(value['updatedAt']) &&
    (!isChatNoticeKind(value['kind']) || PAYLOAD_GUARDS[value['kind']](value['payload']))
  );
}

/** `ChatPageDto.notices`: absent from an older API; at most `CHAT_NOTICES_PER_PAGE`. */
export function isChatNoticeList(value: unknown): value is readonly UnknownChatNoticeDto[] {
  return Array.isArray(value) && value.length <= CHAT_NOTICES_PER_PAGE && value.every(isAnyChatNoticeDto);
}

/** `PUT …/notifications/chat-notices` and its answer. */
export interface ChatNoticesModeDto {
  readonly mode: ChatNoticeMode;
}

export const isChatNoticesModeDto = (value: unknown): value is ChatNoticesModeDto =>
  isRecord(value) && Object.keys(value).length === 1 && isChatNoticeMode(value['mode']);

/** Exactly `{mode}` (S9): any other member is refused. */
export function checkChatNoticesModeInput(body: unknown): InputCheck<ChatNoticesModeDto> {
  return checked(() => {
    const input = record(body, ['mode']);
    const mode = input['mode'];
    if (!isChatNoticeMode(mode)) {
      throw new InputError('mode', `mode must be one of ${CHAT_NOTICE_MODES.join(', ')}`);
    }
    return { mode };
  });
}
