import { Hono } from 'hono';
import {
  CHAT_PAGE_DEFAULT,
  CHAT_PAGE_MAX,
  CHAT_SENDS_PER_HOUR,
  CHAT_SENDS_PER_MINUTE,
  chatCommandOf,
  chatDecisionWordOf,
  checkChatSendInput,
  checkChatWriteInput,
  type ChatActionDto,
  isUlid,
  type ChatMessageDto,
  type ChatMessageReadDto,
  type ChatPageDto,
  type ChatSendDto,
  type ChatUnansweredDto,
  type AttachmentWithFramesDto,
} from '@shared/contracts';
import { errorFieldsOf, newUlid, problem, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import {
  AttachmentsRepo,
  ChatMessagesRepo,
  ChatNoticesRepo,
  JobsRepo,
  OrchestrationRepo,
  RateLimitsRepo,
  isAttachmentLinkRefusal,
  rateWindowOf,
  retryAfterOf,
  type ChatMessageRecord,
  type ChatNoticeWindow,
  type ChatPage,
  type ChatWriteOutcome,
  type NewAuditEvent,
  type ProjectRow,
} from '@worker/db';
import { dispatchActionsJob } from '../actions/dispatch';
import { attachmentWithFramesDtoOf, linkerOf, viewerOf } from '../attachments/attachment-http';
import { linkRaceProblem, messageAttachmentsOf } from '../attachments/attachment-links';
import {
  policyActorOfContext,
  trackerAccess,
  trackerProjectOfContext,
} from '../auth/tracker-access.middleware';
import { sendChatCommand } from '../chat/chat-commands';
import { refreshPullRequestsForChat } from '../chat/chat-pr-refresh';
import { pushChatReply } from '../chat/chat-reply-push';
import { enqueueChatJob, readChatStatus, type ChatEnqueueOutcome } from '../chat/chat-wake';
import type { ApiEnv } from '../env';
import type { ApiGitHub } from '../github';
import { jsonBody } from '../json-body';
import { noticeDepsOf, type NoticePushOptions } from '../notices/notice-deps';
import { bodySecretRefusal } from '../tracker/body-secret';
import { takesTrackerWrites } from '../tracker/context';
import { SMALL_WRITE_MAX_BYTES, writeLimit } from '../tracker/http';
import { cardsOf, confirmBySend, confirmedActionOf } from './chat-actions';
import { jobAuditOf } from './jobs';

type Context = WorkerContext<ApiEnv>;

const P = '/api/v1/projects/:slug';
/** A message is ≤ 16 KB; JSON escaping can double it, and nothing else rides in the body. */
const CHAT_WRITE_MAX_BYTES = 48 * 1024;
const MINUTE = 60;
const HOUR = 3600;

type MessageFiles = ReadonlyMap<string, readonly AttachmentWithFramesDto[]>;

/**
 * The files of the owner's messages as the caller reads them (#1555): a person, or the project's `chat` job, which
 * alone reads a file sent only to the chat. Empty where files are switched off.
 */
async function filesOfMessages(c: Context, records: readonly ChatMessageRecord[]): Promise<MessageFiles> {
  const ids = records.filter((record) => record.authorKind === 'owner').map((record) => record.id);
  if (c.env.FILES === undefined || ids.length === 0) {
    return new Map();
  }
  const { byMessage, frames } = await new AttachmentsRepo(c.env.DB).listForChat(
    trackerProjectOfContext(c).slug,
    ids,
    viewerOf(c),
  );
  return new Map(
    [...byMessage].map(([id, files]) => [id, files.map((file) => attachmentWithFramesDtoOf(file, frames))]),
  );
}

/** The chat's actions follow the tracker's writes (`trackerWriteRefusal`): a GitHub project takes none. */
function takesChatActions(project: ProjectRow): boolean {
  return takesTrackerWrites({ tracker: project.tracker, keyPrefix: project.key_prefix });
}

function dtoOf(record: ChatMessageRecord, action?: ChatActionDto, files?: MessageFiles): ChatMessageDto {
  const attachments = files?.get(record.id);
  return {
    id: record.id,
    authorKind: record.authorKind,
    authorUserId: record.authorUserId,
    jobId: record.jobId,
    body: record.body,
    createdAt: record.createdAt,
    ...(action === undefined ? {} : { action }),
    ...(attachments === undefined ? {} : { attachments }),
  };
}

const chatInvalid = (c: Context, field: string, detail: string): Response =>
  problem(c, { type: 'chat-invalid', title: 'Invalid request', status: 422, detail, extensions: { field } });

const keyReused = (c: Context): Response =>
  problem(c, {
    type: 'chat-key-reused',
    title: 'Invalid request',
    status: 422,
    detail: 'This clientKey was used for another message',
  });

const replayed = (c: Context, body: unknown, status: 200 | 201 = 200): Response => {
  c.header('Idempotent-Replayed', 'true');
  return c.json(body, status);
};

/** One of `before` / `after` (a message id) and `limit` 1..100; anything else is 400 `query-invalid`. */
function pageQueryOf(c: Context): { before?: string; after?: string; limit?: number } | Response {
  const before = c.req.query('before');
  const after = c.req.query('after');
  const limit = c.req.query('limit');
  const isLimitValid =
    limit === undefined || (/^[1-9][0-9]{0,2}$/.test(limit) && Number(limit) <= CHAT_PAGE_MAX);
  if (
    (before !== undefined && after !== undefined) ||
    (before !== undefined && !isUlid(before)) ||
    (after !== undefined && !isUlid(after)) ||
    !isLimitValid
  ) {
    return problem(c, {
      type: 'query-invalid',
      title: 'Invalid request',
      status: 400,
      detail: `at most one of before and after (a message id), and limit 1 to ${String(CHAT_PAGE_MAX)}`,
    });
  }
  return {
    ...(before === undefined ? {} : { before }),
    ...(after === undefined ? {} : { after }),
    ...(limit === undefined ? {} : { limit: Number(limit) }),
  };
}

/**
 * The notices between a page's messages (#1553 slice 5a): above `after`, through the newest message of a full tail
 * page; else below `before`, down to the page's oldest message unless the page reaches the thread's start. So the
 * pages a client walks hold each notice once.
 */
function noticeWindowOf(
  query: { readonly before?: string; readonly after?: string; readonly limit?: number },
  page: ChatPage,
): ChatNoticeWindow {
  if (query.after !== undefined) {
    const isFull = page.messages.length >= (query.limit ?? CHAT_PAGE_DEFAULT);
    return { after: query.after, through: isFull ? (page.messages.at(-1)?.id ?? null) : null };
  }
  return {
    ...(query.before === undefined ? {} : { before: query.before }),
    from: page.nextCursor === null ? null : (page.messages.at(-1)?.id ?? null),
  };
}

/** The owner's sends per project: a minute's burst and an hour's total, both counted before anything is written. */
async function sendLimitRefusal(c: Context, slug: string, at: number): Promise<Response | null> {
  const limits = new RateLimitsRepo(c.env.DB);
  for (const [window, limit] of [
    [MINUTE, CHAT_SENDS_PER_MINUTE],
    [HOUR, CHAT_SENDS_PER_HOUR],
  ] as const) {
    const hit = await limits.hit(`chat-send:${String(window)}:${slug}`, rateWindowOf(at, window), limit);
    if (!hit.allowed) {
      if (hit.count === limit + 1) {
        c.get('logger').warn('chat sends rate limited', { slug, window });
      }
      return problem(c, {
        type: 'rate-limited',
        title: 'Too Many Requests',
        status: 429,
        detail: 'Too many messages; wait a moment',
        retryAfter: retryAfterOf(at, window),
      });
    }
  }
  return null;
}

/**
 * The PM chat (#17, ADR 0011), behind the route matrix:
 * - `GET …/chat` (the account and the project's `pm` job): the thread, newest first, or the tail after an id;
 * - `GET …/chat/status` (the account): the PM's turn, derived from rows;
 * - `GET …/chat/messages/:id` (as the thread): one message, for the job that opens its files (#1555);
 * - `GET …/chat/unanswered` (the owner and the `pm` job): what the PM has not answered yet;
 * - `POST …/chat` (owner): a message, then the `chat` job's wake;
 * - `POST …/chat/wake` (owner): the wake again, for Retry and a stale status;
 * - `POST …/chat/replies` (the project's live `chat` job): a reply, then the push.
 * Every write has an audit row with ids only; message text never reaches a log, an audit row or a job payload.
 */
export function createChatRoutes(
  github: ApiGitHub,
  pushOptions: NoticePushOptions,
): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>()
    .get('/:slug/chat', trackerAccess(`GET ${P}/chat`), async (c) => {
      const query = pageQueryOf(c);
      if (query instanceof Response) {
        return query;
      }
      const row = trackerProjectOfContext(c);
      const page = await new ChatMessagesRepo(c.env.DB).pageOf(row.slug, query);
      // #1553: a card is read with its message, as it is now; later changes reach the console through the status.
      const cards = await cardsOf(
        c.env.DB,
        row.slug,
        row.key_prefix ?? '#',
        page.messages.map((message) => message.id),
      );
      const files = await filesOfMessages(c, page.messages);
      const notices = await new ChatNoticesRepo(c.env.DB).pageOf(row.slug, noticeWindowOf(query, page));
      c.header('Cache-Control', 'no-store');
      return c.json({
        messages: page.messages.map((message) => dtoOf(message, cards.get(message.id), files)),
        nextCursor: page.nextCursor,
        notices,
      } satisfies ChatPageDto);
    })
    .get('/:slug/chat/status', trackerAccess(`GET ${P}/chat/status`), async (c) => {
      c.header('Cache-Control', 'no-store');
      return c.json(await readChatStatus(c.env.DB, trackerProjectOfContext(c), new Date()));
    })
    .get('/:slug/chat/unanswered', trackerAccess(`GET ${P}/chat/unanswered`), async (c) => {
      const project = trackerProjectOfContext(c);
      const unanswered = await new ChatMessagesRepo(c.env.DB).unansweredOf(project.slug);
      const files = await filesOfMessages(c, unanswered.messages);
      c.header('Cache-Control', 'no-store');
      return c.json({
        messages: unanswered.messages.map((message) => dtoOf(message, undefined, files)),
        lastReplyId: unanswered.lastReplyId,
        tracker: takesChatActions(project) ? 'console' : 'github',
      } satisfies ChatUnansweredDto);
    })
    .get('/:slug/chat/messages/:id', trackerAccess(`GET ${P}/chat/messages/:id`), async (c) => {
      const row = trackerProjectOfContext(c);
      const id = c.req.param('id');
      const message = isUlid(id) ? await new ChatMessagesRepo(c.env.DB).find(row.slug, id) : null;
      if (message === null) {
        return problem(c, { type: 'chat-message-not-found', title: 'Chat message not found', status: 404 });
      }
      const cards = await cardsOf(c.env.DB, row.slug, row.key_prefix ?? '#', [message.id]);
      const files = await filesOfMessages(c, [message]);
      c.header('Cache-Control', 'no-store');
      return c.json({
        message: dtoOf(message, cards.get(message.id), files),
      } satisfies ChatMessageReadDto);
    })
    .post('/:slug/chat', trackerAccess(`POST ${P}/chat`), writeLimit(CHAT_WRITE_MAX_BYTES), async (c) =>
      sendMessage(c, github),
    )
    .post(
      '/:slug/chat/wake',
      trackerAccess(`POST ${P}/chat/wake`),
      writeLimit(SMALL_WRITE_MAX_BYTES),
      async (c) => wake(c, github),
    )
    .post(
      '/:slug/chat/replies',
      trackerAccess(`POST ${P}/chat/replies`),
      writeLimit(CHAT_WRITE_MAX_BYTES),
      async (c) => reply(c, pushOptions),
    );
}

/** Wakes the project's `chat` job; an Actions project's job is dispatched at once, as Run now's is (#670). */
async function wakeChat(
  c: Context,
  github: ApiGitHub,
  cause: 'message' | 'wake',
): Promise<ChatEnqueueOutcome> {
  const row = trackerProjectOfContext(c);
  const outcome = await enqueueChatJob(c.env.DB, {
    accountId: row.account_id,
    slug: row.slug,
    requestedBy: 'owner',
    now: new Date(),
    auditOf: (jobId, at) =>
      jobAuditOf(c, row.account_id, at, 'job.dispatched', jobId, {
        kind: 'chat',
        role: 'pm',
        slug: row.slug,
        cause,
      }),
  });
  if (outcome.kind === 'queued') {
    if (cause === 'message') {
      refreshPullRequestsForChat(c, github, row);
    }
    const job = await new JobsRepo(c.env.DB).findInProject(row.slug, outcome.jobId);
    if (job?.dispatch === 'actions') {
      await dispatchActionsJob({ env: c.env, github, logger: c.get('logger') }, job.id);
    }
  }
  c.get('logger').info('chat woken', { slug: row.slug, cause, outcome: outcome.kind });
  return outcome;
}

/** Whether a stored message has exactly these files: the same key with others is another message, not a repeat. */
async function carriesFiles(c: Context, messageId: string, ids: readonly string[]): Promise<boolean> {
  const linked = new Set(await new AttachmentsRepo(c.env.DB).linkedToChatMessage(messageId));
  return linked.size === ids.length && ids.every((id) => linked.has(id));
}

async function sendMessage(c: Context, github: ApiGitHub): Promise<Response> {
  const row = trackerProjectOfContext(c);
  const input = checkChatSendInput(await jsonBody(c));
  if (!input.ok) {
    return chatInvalid(c, input.field, input.detail);
  }
  const identity = c.get('identity');
  const authorUserId = identity.kind === 'user' ? identity.userId : null;
  // A replay is answered before the rate limit: the owner's retry of a sent message is never refused as a new one.
  const repo = new ChatMessagesRepo(c.env.DB);
  const earlier = await repo.findByClientKey(row.slug, input.value.clientKey);
  if (earlier !== null) {
    if (
      earlier.authorKind !== 'owner' ||
      earlier.body !== input.value.body ||
      !(await carriesFiles(c, earlier.id, input.value.attachments ?? []))
    ) {
      return keyReused(c);
    }
    // A confirming send's or a command word's replay answers the action it ran; it never runs anything again.
    const confirmed = await confirmedActionOf(c, earlier.id);
    return replayed(c, {
      message: dtoOf(earlier, undefined, await filesOfMessages(c, [earlier])),
      status: await readChatStatus(c.env.DB, row, new Date()),
      ...(confirmed === null ? {} : { action: confirmed }),
    } satisfies ChatSendDto);
  }
  const now = new Date();
  const limited = await sendLimitRefusal(c, row.slug, now.getTime());
  if (limited !== null) {
    return limited;
  }
  const attachments = await messageAttachmentsOf(c, row.slug, input.value.attachments);
  if (attachments instanceof Response) {
    return attachments;
  }
  const id = newUlid(now.getTime());
  const at = now.toISOString();
  const audit: NewAuditEvent = jobAuditOf(c, row.account_id, at, 'chat.sent', id, {
    message: id,
    slug: row.slug,
    ...(attachments.length === 0 ? {} : { attachments: [...attachments] }),
  });
  const message = {
    id,
    accountId: row.account_id,
    projectSlug: row.slug,
    authorUserId,
    body: input.value.body,
    clientKey: input.value.clientKey,
    at,
  };
  const { confirms } = input.value;
  if (confirms !== undefined) {
    return sendConfirmation(c, github, { ...input.value, confirms }, message, audit);
  }
  // A word with files beside it is a message for the PM, never a command.
  const command = attachments.length === 0 ? chatCommandOf(input.value.body) : null;
  if (command !== null) {
    return sendCommand(c, github, command, message, audit);
  }
  // A decision word that names no card decides nothing (#1553 slice 4): the PM gets the message and answers with a card.
  // A project that takes no chat actions gets no card, so its word is an ordinary message there.
  const decisionWord =
    attachments.length === 0 && takesChatActions(row) ? chatDecisionWordOf(input.value.body) : null;
  const links = new AttachmentsRepo(c.env.DB).linkStatements(
    row.slug,
    attachments,
    { column: 'chat_message_id', sql: '?', params: [id] },
    linkerOf(c),
    at,
  );
  let outcome: ChatWriteOutcome;
  try {
    outcome = await repo.insertOwner(message, audit, links);
  } catch (error: unknown) {
    if (!isAttachmentLinkRefusal(error)) {
      throw error;
    }
    // Nothing was written: a concurrent send of the same key left the links no message, or a file stopped being linkable.
    const first = await repo.findByClientKey(row.slug, message.clientKey);
    if (first === null) {
      return linkRaceProblem(c);
    }
    outcome =
      first.authorKind === 'owner' && first.authorUserId === authorUserId && first.body === message.body
        ? { kind: 'replayed', message: first }
        : { kind: 'key-reused' };
  }
  if (
    outcome.kind === 'key-reused' ||
    (outcome.kind === 'replayed' && !(await carriesFiles(c, outcome.message.id, attachments)))
  ) {
    return keyReused(c);
  }
  const files = await filesOfMessages(c, [outcome.message]);
  if (outcome.kind === 'replayed') {
    // A concurrent send of the same key won the INSERT.
    return replayed(c, {
      message: dtoOf(outcome.message, undefined, files),
      status: await readChatStatus(c.env.DB, row, new Date()),
    } satisfies ChatSendDto);
  }
  c.get('logger').info('chat message sent', { slug: row.slug, messageId: id });
  // The row is stored whatever the wake answers: a switched-off PM or a refused dispatch shows in the status. A wake
  // that throws (#1263) is no different: the message stands, so the send is 201, and the console's Retry wakes again.
  try {
    await wakeChat(c, github, 'message');
  } catch (error: unknown) {
    c.get('logger').error('chat not woken', { slug: row.slug, messageId: id, error: errorFieldsOf(error) });
  }
  return c.json(
    {
      message: dtoOf(outcome.message, undefined, files),
      status: await readChatStatus(c.env.DB, row, new Date()),
      ...(decisionWord === null
        ? {}
        : { commandRefused: { kind: decisionWord.kind, reason: 'decision-needs-card' as const } }),
    } satisfies ChatSendDto,
    201,
  );
}

/** A send that answers a proposal card (#1553 d.9): stored with what it runs in one batch, or refused with nothing stored. */
async function sendConfirmation(
  c: Context,
  github: ApiGitHub,
  input: Parameters<typeof confirmBySend>[2],
  message: Parameters<typeof confirmBySend>[3],
  audit: NewAuditEvent,
): Promise<Response> {
  const row = trackerProjectOfContext(c);
  const outcome = await confirmBySend(c, github, input, message, audit);
  if (outcome.kind === 'refused') {
    return outcome.response;
  }
  if (outcome.kind === 'replay') {
    const earlier = await new ChatMessagesRepo(c.env.DB).findByClientKey(row.slug, message.clientKey);
    if (earlier === null || earlier.body !== message.body || earlier.authorKind !== 'owner') {
      return keyReused(c);
    }
    const confirmed = await confirmedActionOf(c, earlier.id);
    return replayed(c, {
      message: dtoOf(earlier),
      status: await readChatStatus(c.env.DB, row, new Date()),
      ...(confirmed === null ? {} : { action: confirmed }),
    } satisfies ChatSendDto);
  }
  c.get('logger').info('chat message sent', {
    slug: row.slug,
    messageId: message.id,
    confirms: input.confirms,
  });
  // The PM still answers the message (it may say what ran); a wake that throws never fails the send (#1263).
  try {
    await wakeChat(c, github, 'message');
  } catch (error: unknown) {
    c.get('logger').error('chat not woken', {
      slug: row.slug,
      messageId: message.id,
      error: errorFieldsOf(error),
    });
  }
  return c.json(
    {
      message: dtoOf(outcome.message),
      status: await readChatStatus(c.env.DB, row, new Date()),
      action: outcome.action,
    } satisfies ChatSendDto,
    201,
  );
}

/** A send whose whole body is a command word (#1553 slice 3): run through the buttons' code, or stored with why not. */
async function sendCommand(
  c: Context,
  github: ApiGitHub,
  command: Parameters<typeof sendChatCommand>[2],
  message: Parameters<typeof sendChatCommand>[3],
  audit: NewAuditEvent,
): Promise<Response> {
  const row = trackerProjectOfContext(c);
  const outcome = await sendChatCommand(c, github, command, message, audit);
  if (outcome.kind === 'forbidden') {
    return outcome.response;
  }
  if (outcome.kind === 'replay') {
    const earlier = await new ChatMessagesRepo(c.env.DB).findByClientKey(row.slug, message.clientKey);
    if (earlier === null || earlier.body !== message.body || earlier.authorKind !== 'owner') {
      return keyReused(c);
    }
    const ran = await confirmedActionOf(c, earlier.id);
    return replayed(c, {
      message: dtoOf(earlier),
      status: await readChatStatus(c.env.DB, row, new Date()),
      ...(ran === null ? {} : { action: ran }),
    } satisfies ChatSendDto);
  }
  c.get('logger').info('chat message sent', { slug: row.slug, messageId: message.id, command: command.kind });
  // The PM still answers the message; a wake that throws never fails the send (#1263).
  try {
    await wakeChat(c, github, 'message');
  } catch (error: unknown) {
    c.get('logger').error('chat not woken', {
      slug: row.slug,
      messageId: message.id,
      error: errorFieldsOf(error),
    });
  }
  const status = await readChatStatus(c.env.DB, row, new Date());
  return c.json(
    outcome.kind === 'executed'
      ? ({
          message: dtoOf(outcome.message, outcome.action),
          status,
          action: outcome.action,
        } satisfies ChatSendDto)
      : ({
          message: dtoOf(outcome.message),
          status,
          commandRefused: { kind: command.kind, reason: outcome.reason },
        } satisfies ChatSendDto),
    201,
  );
}

async function wake(c: Context, github: ApiGitHub): Promise<Response> {
  const row = trackerProjectOfContext(c);
  const status = await readChatStatus(c.env.DB, row, new Date());
  if (status.pending === 0) {
    return problem(c, {
      type: 'chat-nothing-pending',
      title: 'Conflict',
      status: 409,
      detail: 'Every message has a reply',
    });
  }
  // A live job answers already; the status says so and nothing is written.
  if (status.wake === 'queued' || status.wake === 'running') {
    return c.json(status);
  }
  // A stalled job is replaced: it is cancelled (token cleared, audited) and a fresh one queued in its place.
  if (status.wake === 'stalled' && status.job !== null) {
    const at = new Date().toISOString();
    await new OrchestrationRepo(c.env.DB).cancel(
      row.slug,
      status.job.id,
      at,
      jobAuditOf(c, row.account_id, at, 'job.cancelled', status.job.id, {
        kind: 'chat',
        slug: row.slug,
        cause: 'stalled',
      }),
    );
  }
  const outcome = await wakeChat(c, github, 'wake');
  if (outcome.kind === 'role-disabled') {
    return problem(c, {
      type: 'role-disabled',
      title: 'Conflict',
      status: 409,
      detail: 'The team configuration has this role switched off',
      extensions: { role: 'pm' },
    });
  }
  return c.json(await readChatStatus(c.env.DB, row, new Date()));
}

async function reply(c: Context, pushOptions: NoticePushOptions): Promise<Response> {
  const actor = policyActorOfContext(c);
  if (actor.kind !== 'job') {
    // The matrix row admits the `pm` job only; anything else reaching here is a bug, never an open door.
    throw new Error('a chat reply reached the handler without a job actor');
  }
  const row = trackerProjectOfContext(c);
  const job = await new JobsRepo(c.env.DB).findInProject(row.slug, actor.jobId);
  if (job === null || job.kind !== 'chat') {
    return problem(c, {
      type: 'chat-job-kind',
      title: 'Conflict',
      status: 409,
      detail: 'Only the project’s chat job writes PM replies',
    });
  }
  const input = checkChatWriteInput(await jsonBody(c));
  if (!input.ok) {
    return chatInvalid(c, input.field, input.detail);
  }
  const secret = bodySecretRefusal(c, actor, { body: input.value.body });
  if (secret !== null) {
    return secret;
  }
  const now = new Date();
  const id = newUlid(now.getTime());
  const at = now.toISOString();
  const outcome = await new ChatMessagesRepo(c.env.DB).insertReply(
    { id, accountId: row.account_id, projectSlug: row.slug, jobId: job.id, ...input.value, at },
    jobAuditOf(c, row.account_id, at, 'chat.replied', id, { message: id, slug: row.slug, job: job.id }),
  );
  switch (outcome.kind) {
    case 'key-reused':
      return keyReused(c);
    case 'replayed':
      return replayed(c, dtoOf(outcome.message));
    case 'reply-cap':
      return problem(c, {
        type: 'chat-reply-cap',
        title: 'Conflict',
        status: 409,
        detail: 'This job has written as many replies as one job may',
      });
    case 'job-not-live':
      return problem(c, {
        type: 'job-finished',
        title: 'Conflict',
        status: 409,
        detail: 'The chat job is no longer running',
      });
    case 'inserted':
      break;
  }
  c.get('logger').info('chat reply written', { slug: row.slug, messageId: id, jobId: job.id });
  const deps = noticeDepsOf(c, pushOptions);
  deps.waitUntil(
    pushChatReply(deps, {
      accountId: row.account_id,
      slug: row.slug,
      projectName: row.display_name,
      reply: outcome.message.body,
    }),
  );
  return c.json(dtoOf(outcome.message), 201);
}
