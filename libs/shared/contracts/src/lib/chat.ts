import { withoutInvisibles } from '@shared/plain-text';
import { isUlid } from './account';
import { isNullable, isString, isTimestamp } from './guards';
import { InputError, checked, isRecord, record, text, type InputCheck } from './tracker/inputs';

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
}

/** `GET …/chat`: newest first; `nextCursor` is the id to pass as `before` for older messages, `null` at the start. */
export interface ChatPageDto {
  readonly messages: readonly ChatMessageDto[];
  readonly nextCursor: string | null;
}

/**
 * `GET …/chat/unanswered`: the owner messages after the PM's last reply, oldest first (all of them when the PM never
 * replied). A reply answers everything before it.
 */
export interface ChatUnansweredDto {
  readonly messages: readonly ChatMessageDto[];
  readonly lastReplyId: string | null;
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
    isTimestamp(value['createdAt'])
  );
}

const isMessageList = (value: unknown): value is ChatMessageDto[] =>
  Array.isArray(value) && value.length <= CHAT_PAGE_MAX && value.every(isChatMessageDto);

export function isChatPageDto(value: unknown): value is ChatPageDto {
  return isRecord(value) && isMessageList(value['messages']) && isNullable(value['nextCursor'], isUlid);
}

export function isChatUnansweredDto(value: unknown): value is ChatUnansweredDto {
  return isRecord(value) && isMessageList(value['messages']) && isNullable(value['lastReplyId'], isUlid);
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
