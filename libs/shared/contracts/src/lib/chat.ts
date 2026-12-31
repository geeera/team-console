import { isRunnerPlatform, type RunnerPlatform } from './repository-command';
import { withoutInvisibles } from '@shared/plain-text';
import { isUlid } from './account';
import { isAttachmentWithFramesDto, type AttachmentWithFramesDto } from './attachments';
import { isNullable, isString, isTimestamp } from './guards';
import {
  isJobKind,
  isJobState,
  isRunnerAvailability,
  type JobKind,
  type JobState,
  type RunnerAvailability,
} from './job';
import { RUNNER_LAUNCH_REFUSALS } from './runner';
import { CONSOLE_BLOCKED_REASON } from './job-door';
import {
  ATTACHMENT_ONLY_BODY,
  InputError,
  attachmentIdsOf,
  checked,
  isRecord,
  record,
  text,
  type InputCheck,
} from './tracker/inputs';
import {
  isChatActionDto,
  isChatCommandRefusedDto,
  type ChatActionDto,
  type ChatCommandRefusedDto,
  type ChatSendInput,
} from './chat-actions';
import {
  isChatNoticeList,
  isChatNoticeMode,
  type ChatNoticeMode,
  type UnknownChatNoticeDto,
} from './chat-notices';

/**
 * The PM chat (#17, ADR 0011; migration 0053). A message is a `chat_messages` row written by the identity that owns
 * it: an owner row by an owner, a `pm` row by the project's own live `chat` job. Text is data for the PM model and for
 * the console, never part of a prompt (threat model C1/C8).
 */

export const CHAT_AUTHOR_KINDS = ['owner', 'pm'] as const;
export type ChatAuthorKind = (typeof CHAT_AUTHOR_KINDS)[number];
export const isChatAuthorKind = (value: unknown): value is ChatAuthorKind =>
  (CHAT_AUTHOR_KINDS as readonly unknown[]).includes(value);

/** Code points of one message; migration 0053 CHECKs the same bound beside a byte bound. */
export const CHAT_BODY_MAX_CHARS = 4000;
/** UTF-8 bytes of one message: the schema's second bound, so an emoji-heavy body cannot outgrow the row budget. */
export const CHAT_BODY_MAX_BYTES = 16_384;
/** A `chat` job answers at most this many times (the route judges it inside the INSERT): a loop ends here. */
export const CHAT_REPLIES_PER_JOB = 5;
/** One page of the thread, and the most `…/chat/unanswered` hands a job. */
export const CHAT_PAGE_MAX = 100;
export const CHAT_PAGE_DEFAULT = 50;

/** The sender's idempotency key: the console's per-send ULID or a job's `<jobId>:<n>` (0053 CHECKs the same shape). */
const CLIENT_KEY = /^[0-9A-Za-z:_-]{8,64}$/;
export function isChatClientKey(value: unknown): value is string {
  return typeof value === 'string' && CLIENT_KEY.test(value);
}

/** One message as the console and a `chat` job read it. */
export interface ChatMessageDto {
  readonly id: string;
  readonly authorKind: ChatAuthorKind;
  /** The owner user who wrote an owner row; `null` for a `pm` row and for an owner before the identity link. */
  readonly authorUserId: string | null;
  /** The `chat` job that wrote a `pm` row; `null` on an owner row. */
  readonly jobId: string | null;
  readonly body: string;
  readonly createdAt: string;
  /**
   * The action card this message carries (#1553): on the PM reply written with a `chat_actions` row, or on the
   * owner's own command. Absent on every other message. Its state is read now, so a page shows the card as it is.
   */
  readonly action?: ChatActionDto;
  /**
   * The files of an owner's message (#1555), in the order they were attached, frames under their video, as the reader
   * may see them; absent when there are none. A deleted file stays, marked. A message of files alone has the body
   * `ATTACHMENT_ONLY_BODY`.
   */
  readonly attachments?: readonly AttachmentWithFramesDto[];
}

/** `GET …/chat`: newest first; `nextCursor` is the id to pass as `before` for older messages, `null` at the start. */
export interface ChatPageDto {
  readonly messages: readonly ChatMessageDto[];
  readonly nextCursor: string | null;
  /**
   * The team's notices (#1553 slice 5a) between this page's messages: with `after`, every one above it; else from the
   * page's oldest message (or the thread's start when `nextCursor` is `null`) up to `before` (or the newest). Newest
   * first like the messages, oldest first with `after`; at most `CHAT_NOTICES_PER_PAGE`. Absent from an older API. A
   * kind this console does not know passes as a generic line (`isAnyChatNoticeDto`).
   */
  readonly notices?: readonly UnknownChatNoticeDto[];
}

/**
 * `GET …/chat/unanswered`: the owner messages after the PM's last reply, oldest first (all of them when the PM never
 * replied). A reply answers everything before it.
 */
export interface ChatUnansweredDto {
  readonly messages: readonly ChatMessageDto[];
  readonly lastReplyId: string | null;
  /**
   * Where the project's tasks live (#1553): `console` exactly when it takes tracker writes (cut over or on the console),
   * `github` otherwise, so the PM does not answer a GitHub project as one without tasks. Absent from an older API.
   */
  readonly tracker?: ChatTrackerDto;
}

export const CHAT_TRACKERS = ['github', 'console'] as const;
export type ChatTrackerDto = (typeof CHAT_TRACKERS)[number];

/** `GET …/chat/messages/:id`: one message as the thread shows it, for the `chat` job that opens its files (#1555). */
export interface ChatMessageReadDto {
  readonly message: ChatMessageDto;
}

export function isChatMessageDto(value: unknown): value is ChatMessageDto {
  return (
    isRecord(value) &&
    isUlid(value['id']) &&
    isChatAuthorKind(value['authorKind']) &&
    isNullable(value['authorUserId'], isUlid) &&
    isNullable(value['jobId'], isString) &&
    // The pairing the schema CHECKs: a `pm` row names its job, an owner row never does.
    (value['authorKind'] === 'pm') === (value['jobId'] !== null) &&
    isString(value['body']) &&
    isTimestamp(value['createdAt']) &&
    (value['action'] === undefined || isChatActionDto(value['action'])) &&
    (value['attachments'] === undefined ||
      (Array.isArray(value['attachments']) && value['attachments'].every(isAttachmentWithFramesDto))) &&
    (value['commandRefused'] === undefined || isChatCommandRefusedDto(value['commandRefused']))
  );
}

const isMessageList = (value: unknown): value is ChatMessageDto[] =>
  Array.isArray(value) && value.length <= CHAT_PAGE_MAX && value.every(isChatMessageDto);

export function isChatPageDto(value: unknown): value is ChatPageDto {
  return (
    isRecord(value) &&
    isMessageList(value['messages']) &&
    isNullable(value['nextCursor'], isUlid) &&
    (value['notices'] === undefined || isChatNoticeList(value['notices']))
  );
}

export function isChatUnansweredDto(value: unknown): value is ChatUnansweredDto {
  return (
    isRecord(value) &&
    isMessageList(value['messages']) &&
    isNullable(value['lastReplyId'], isUlid) &&
    (value['tracker'] === undefined || CHAT_TRACKERS.some((tracker) => tracker === value['tracker']))
  );
}

/** `POST …/chat` (owner) and `POST …/chat/replies` (the `chat` job): the same two members. */
export interface ChatWriteInput {
  readonly body: string;
  readonly clientKey: string;
}

const UTF8 = new TextEncoder();

/**
 * The body loses invisible characters (#287) and surrounding whitespace, then must hold 1 to `CHAT_BODY_MAX_CHARS`
 * code points and at most `CHAT_BODY_MAX_BYTES` bytes. Author, job and time are the server's: naming one is refused.
 */
export function checkChatWriteInput(body: unknown): InputCheck<ChatWriteInput> {
  return checked(() => {
    const input = record(body, ['body', 'clientKey'], { nameServerMembers: true });
    const value = withoutInvisibles(text('body', input['body'], Number.MAX_SAFE_INTEGER)).trim();
    if (value.length === 0) {
      throw new InputError('body', 'body must not be blank');
    }
    // `text` counts code points; the cleaned value is re-measured so the bound holds for what is stored.
    text('body', value, CHAT_BODY_MAX_CHARS, 1);
    if (UTF8.encode(value).byteLength > CHAT_BODY_MAX_BYTES) {
      throw new InputError('body', `body must be at most ${String(CHAT_BODY_MAX_BYTES)} bytes`);
    }
    const clientKey = input['clientKey'];
    if (!isChatClientKey(clientKey)) {
      throw new InputError('clientKey', 'clientKey must be 8 to 64 of [0-9A-Za-z:_-]');
    }
    return { body: value, clientKey };
  });
}

/**
 * `POST …/chat` (owner): the two members of a message and, when the send answers a proposal card, `confirms` — the
 * card's action id (ADR 0011 d.9). The judgement of `confirms` is the Worker's, in the same request. `attachments`
 * (#1555) are enough to send: such a message stores the constant body. They never ride with a confirmation, which is
 * one word and nothing else.
 */
export function checkChatSendInput(body: unknown): InputCheck<ChatSendInput> {
  return checked(() => {
    const input = record(body, ['body', 'clientKey', 'confirms', 'attachments'], { nameServerMembers: true });
    const confirms = input['confirms'];
    if (confirms !== undefined && !isUlid(confirms)) {
      throw new InputError('confirms', 'confirms is the id of a proposal card');
    }
    const attachments =
      input['attachments'] === undefined ? undefined : attachmentIdsOf(input['attachments']);
    if (attachments !== undefined && confirms !== undefined) {
      throw new InputError('attachments', 'a confirmation carries no files');
    }
    const typed = input['body'];
    const isFileOnly =
      attachments !== undefined &&
      (typed === undefined || (typeof typed === 'string' && withoutInvisibles(typed).trim() === ''));
    const message = checkChatWriteInput({
      body: isFileOnly ? ATTACHMENT_ONLY_BODY : typed,
      clientKey: input['clientKey'],
    });
    if (!message.ok) {
      throw new InputError(message.field, message.detail);
    }
    return {
      ...message.value,
      ...(confirms === undefined ? {} : { confirms }),
      ...(attachments === undefined ? {} : { attachments }),
    };
  });
}

/** The `chat` job's queue priority: ahead of a queued `orchestrate` step (1), because the owner is waiting (ADR 0011). */
export const CHAT_JOB_PRIORITY = 2;
/** A PM turn is short; the role's own `max_minutes` applies when it is lower. */
export const CHAT_JOB_MAX_MINUTES = 15;
/** A `chat` job queued this long while a runner is ready has not been taken: the status says `stalled`. */
export const CHAT_QUEUE_STALL_MINUTES = 10;
/** Owner sends per project: a minute's burst and an hour's total (`rate_limits` windows end at an hour). */
export const CHAT_SENDS_PER_MINUTE = 20;
export const CHAT_SENDS_PER_HOUR = 100;
/** Reply pushes per account per hour; past it the thread is the record and the push is dropped. */
export const CHAT_PUSHES_PER_HOUR = 30;

/**
 * Where the project's PM turn stands, derived from rows (ADR 0011 decision 4), never stored:
 * - `idle`: nothing waits for a reply;
 * - `queued`: a `chat` job waits for a runner (`runnerAvailability` and `team` say why it may wait long);
 * - `running`: the PM is answering;
 * - `stalled`: queued longer than `CHAT_QUEUE_STALL_MINUTES` while a runner is ready to take it (Retry replaces it);
 * - `failed`: the last `chat` job ended without finishing after the newest owner message (Retry wakes it again);
 * - `stale`: messages wait, nothing is live and the last job finished (the console asks for a wake once);
 * - `role-disabled`: the team configuration has the PM switched off.
 */
export const CHAT_WAKE_STATES = [
  'idle',
  'queued',
  'running',
  'stalled',
  'failed',
  'stale',
  'role-disabled',
] as const;
export type ChatWakeState = (typeof CHAT_WAKE_STATES)[number];
export const isChatWakeState = (value: unknown): value is ChatWakeState =>
  (CHAT_WAKE_STATES as readonly unknown[]).includes(value);

export const CHAT_TEAM_PAUSERS = ['owner', 'system:budget', 'system:failure-streak', 'other'] as const;
export type ChatTeamPauser = (typeof CHAT_TEAM_PAUSERS)[number];
export const isChatTeamPauser = (value: unknown): value is ChatTeamPauser =>
  (CHAT_TEAM_PAUSERS as readonly unknown[]).includes(value);

/**
 * Why the PM's turn failed, where the console can say it (#1616). A closed list: the runner's own words never reach the
 * chat. `console-blocked`: the job's calls got a sign-in page instead of the console. The rest are the runner's launch
 * refusals (#1612), which another try cannot fix.
 */
export const CHAT_FAILURES = [CONSOLE_BLOCKED_REASON, ...RUNNER_LAUNCH_REFUSALS] as const;
export type ChatTurnFailure = (typeof CHAT_FAILURES)[number];
export const isChatTurnFailure = (value: unknown): value is ChatTurnFailure =>
  (CHAT_FAILURES as readonly unknown[]).includes(value);

/**
 * The reasons of a `chat` job's `{chatAct: 'withheld', reason}` notice that an update of the team's plugin cures
 * (#1553): the runner held `chat act` back because the project's vendored plugin is too old or names no version. The
 * other reasons (a changed clone, a link in the plugin tree, an unreadable copy) are not the owner's to fix this way.
 */
export const CHAT_ACT_PLUGIN_UPDATE_REASONS = [
  'manifest-missing',
  'version-below',
  'version-not-semver',
] as const;

/** The failure that stopped a team after three in a row (#1612). */
export interface ChatPauseCauseDto {
  readonly kind: JobKind;
  /** As `ChatStatusDto.failure`: one of `CHAT_FAILURES`, else `null`. */
  readonly failure: string | null;
  /** As `ChatStatusDto.refusedOn`. */
  readonly refusedOn?: RunnerPlatform | null;
}

const isRefusedOn = (value: unknown): boolean => value === undefined || isNullable(value, isRunnerPlatform);

const isChatPauseCause = (value: unknown): value is ChatPauseCauseDto =>
  isRecord(value) &&
  isJobKind(value['kind']) &&
  isNullable(value['failure'], isString) &&
  isRefusedOn(value['refusedOn']);

export interface ChatStatusDto {
  readonly wake: ChatWakeState;
  /**
   * Beside `wake: 'failed'` only; `null` when the cause has no words of its own, absent from an older API. The API
   * sends `CHAT_FAILURES`; any string is admitted, so a cause a newer API adds costs an open tab only its words.
   */
  readonly failure?: string | null;
  /**
   * The system of the computer whose runner refused to start the job (#1612), so the console shows the one command that
   * fits it. Beside a launch refusal only; `null` when not known, absent from an older API.
   */
  readonly refusedOn?: RunnerPlatform | null;
  /** Owner messages after the PM's last reply. */
  readonly pending: number;
  /** The live `chat` job, else the newest one; `null` when the project never had one. */
  readonly job: { readonly id: string; readonly state: JobState } | null;
  readonly runnerAvailability: RunnerAvailability;
  /** Who paused the team, `null` while it runs: a budget stop and a failure streak read differently from the owner. */
  readonly pausedBy: ChatTeamPauser | null;
  /** What the streak ended with, beside `pausedBy: 'system:failure-streak'` only; absent from an older API. */
  readonly pauseCause?: ChatPauseCauseDto | null;
  /** The newest message of the thread: the client reads the tail only when this moved. */
  readonly latestMessageId: string | null;
  /**
   * The newest stored change of the project's chat actions (#1553): when it moved, the client reads
   * `GET …/chat/actions?changedSince=` and updates the cards it shows. Expiry is not a change: `expiresAt` says it.
   */
  readonly actionsChangedAt?: string | null;
  /**
   * The runner held the PM's actions back on the newest PM turn that judged them because the project's plugin is too
   * old (`CHAT_ACT_PLUGIN_UPDATE_REASONS`): the thread says an update of the team's plugin fixes it. Absent from an
   * older API.
   */
  readonly pluginUpdate?: boolean;
  /**
   * The account's work is stopped (#1559): a word in the chat cannot bring the team back, so the thread does not offer
   * one. Absent from an older API.
   */
  readonly accountStopped?: boolean;
  /** The newest notice of the thread (#1553 slice 5a): the client reads the tail when this moved. Absent from an older API. */
  readonly latestNoticeId?: string | null;
  /** The newest change of any notice: a group that grew in place is re-read when this moved. Absent from an older API. */
  readonly latestNoticeChangedAt?: string | null;
  /** The owner's switch for the team's notices in this chat. Absent from an older API. */
  readonly chatNotices?: ChatNoticeMode;
}

export function isChatStatusDto(value: unknown): value is ChatStatusDto {
  if (!isRecord(value)) return false;
  const job = value['job'];
  return (
    isChatWakeState(value['wake']) &&
    (value['failure'] === undefined || isNullable(value['failure'], isString)) &&
    isRefusedOn(value['refusedOn']) &&
    typeof value['pending'] === 'number' &&
    Number.isSafeInteger(value['pending']) &&
    value['pending'] >= 0 &&
    (job === null || (isRecord(job) && isUlid(job['id']) && isJobState(job['state']))) &&
    isRunnerAvailability(value['runnerAvailability']) &&
    isNullable(value['pausedBy'], isChatTeamPauser) &&
    (value['pauseCause'] === undefined || isNullable(value['pauseCause'], isChatPauseCause)) &&
    isNullable(value['latestMessageId'], isUlid) &&
    (value['actionsChangedAt'] === undefined || isNullable(value['actionsChangedAt'], isTimestamp)) &&
    (value['pluginUpdate'] === undefined || typeof value['pluginUpdate'] === 'boolean') &&
    (value['accountStopped'] === undefined || typeof value['accountStopped'] === 'boolean') &&
    (value['latestNoticeId'] === undefined || isNullable(value['latestNoticeId'], isUlid)) &&
    (value['latestNoticeChangedAt'] === undefined ||
      isNullable(value['latestNoticeChangedAt'], isTimestamp)) &&
    (value['chatNotices'] === undefined || isChatNoticeMode(value['chatNotices']))
  );
}

/** `POST …/chat`: the stored message (or the first one, on a replay) and the PM's turn after it. */
export interface ChatSendDto {
  readonly message: ChatMessageDto;
  readonly status: ChatStatusDto;
  /**
   * What the send ran, as it is now: the proposal it confirmed (`confirms`), or the owner's own command word's row
   * (#1553 slice 3), which the message itself carries.
   */
  readonly action?: ChatActionDto;
  /** A command word that ran nothing, and why (#1553 slice 3); the message is stored all the same. */
  readonly commandRefused?: ChatCommandRefusedDto;
}

export function isChatSendDto(value: unknown): value is ChatSendDto {
  return (
    isRecord(value) &&
    isChatMessageDto(value['message']) &&
    isChatStatusDto(value['status']) &&
    (value['action'] === undefined || isChatActionDto(value['action'])) &&
    (value['commandRefused'] === undefined || isChatCommandRefusedDto(value['commandRefused']))
  );
}
