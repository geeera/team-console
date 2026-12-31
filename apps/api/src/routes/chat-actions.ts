import { Hono } from 'hono';
import {
  CHAT_ACTIONS_PAGE_MAX,
  CHAT_ACTIONS_PER_JOB,
  CHAT_ACTIONS_PER_MESSAGE,
  CHAT_REPLIES_PER_JOB,
  OWNER_USER_ID,
  chatActionConfirmPathOf,
  chatActionTierOf,
  chatCommandOf,
  chatDecisionWordOf,
  checkChatActionInput,
  isChatConfirmBody,
  isChatDecisionKeyOf,
  isChatDecisionKind,
  isChatRunKind,
  workWordOf,
  type ChatActionChange,
  type ChatActionDto,
  type ChatActionBinding,
  type ChatActionInput,
  type ChatActionListDto,
  type ChatDecisionKind,
  type ChatSendInput,
} from '@shared/contracts';
import { newUlid, problem, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import {
  AttachmentsRepo,
  ChatActionsRepo,
  ChatMessagesRepo,
  JobsRepo,
  auditEventStatement,
  chatActionRefusalOf,
  chatDecisionKeyOf,
  type ChatActionRecord,
  type ChatMessageRecord,
  type NewAuditEvent,
  type NewOwnerMessage,
  type TrackerProject,
} from '@worker/db';
import {
  policyActorOfContext,
  trackerAccess,
  trackerProjectOfContext,
} from '../auth/tracker-access.middleware';
import {
  chatActionCap,
  chatActionConflict,
  chatActionConsoleOnly,
  chatActionEffectOf,
  chatActionEnded,
  chatActionExpired,
  chatActionInvalid,
  chatActionNotFound,
  chatActionStale,
  chatActionUnauthorised,
  chatJobActorsOf,
  expiryCutoffOf,
  isExpired,
  isMessageRecent,
  itemKeyOf,
  targetItemOf,
  type ChatActionShape,
} from '../chat/chat-actions';
import {
  chatActionDtosOf,
  chatDecisionBindingOf,
  chatDecisionConsoleOnly,
  chatDecisionConsoleOnlyOf,
  chatDecisionFactsOf,
  chatDecisionInputOf,
  chatDecisionReasonInvalid,
  chatRejectReason,
  isChatDecisionCurrent,
  isTapOnly,
  type ChatDecisionFacts,
} from '../chat/chat-decisions';
import { pushChatReply } from '../chat/chat-reply-push';
import { projectOwnerRefusal } from '../projects/lookup';
import {
  chatCommandRefused,
  chatRunRefusalOf,
  chatRunStateOf,
  isChatRunBindingCurrent,
  runChatRunKind,
  type ChatRunState,
} from '../chat/chat-run-commands';
import type { ApiEnv } from '../env';
import type { ApiGitHub } from '../github';
import { jsonBody } from '../json-body';
import { wakeAfter } from '@worker/orchestration';
import { noticeDepsOf, type NoticePushOptions } from '../notices/notice-deps';
import { bodySecretRefusal } from '../tracker/body-secret';
import { keyPrefixOf, trackerProjectOf, trackerWriteRefusal } from '../tracker/context';
import { writeWithItemEffect } from '../tracker/effect-batch';
import { OWNER, judge, writeDecision, type Judged } from '../tracker/decision-judge';
import { planItemUpdate } from '../tracker/item-change';
import { SMALL_WRITE_MAX_BYTES, TEXT_WRITE_MAX_BYTES, writeLimit } from '../tracker/http';
import { jobAuditOf } from './jobs';

type Context = WorkerContext<ApiEnv>;

const P = '/api/v1/projects/:slug';
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const isInstant = (value: string): boolean => INSTANT.test(value) && Number.isFinite(Date.parse(value));

const replayed = (c: Context, body: unknown): Response => {
  c.header('Idempotent-Replayed', 'true');
  return c.json(body, 200);
};

/** The project's tracker columns, or the 404/409 every action write starts with (a GitHub project has no actions). */
async function actionProjectOf(c: Context): Promise<TrackerProject | Response> {
  const project = await trackerProjectOf(c);
  if (project instanceof Response) {
    return project;
  }
  return trackerWriteRefusal(c, project) ?? project;
}

async function dtoOf(c: Context, project: TrackerProject, record: ChatActionRecord): Promise<ChatActionDto> {
  const [dto] = await chatActionDtosOf(c.env.DB, [record], keyPrefixOf(project), new Date());
  if (dto === undefined) {
    throw new Error('a chat action has no DTO');
  }
  return dto;
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The part of a binding the PM sends; `extras` and `plain` are the Worker's own (#1553 slice 4). */
const sentBindingOf = (binding: ChatActionBinding): Readonly<Record<string, unknown>> => ({
  ...binding,
  extras: undefined,
  plain: undefined,
});

/** Whether a stored row is the request again: same kind, target, binding, text, change and authorising message. */
function isSameAction(record: ChatActionRecord, input: ChatActionInput): boolean {
  return (
    record.kind === input.kind &&
    sameJson(record.target, input.target) &&
    sameJson(sentBindingOf(record.binding), input.binding) &&
    sameJson(record.text, input.text) &&
    sameJson(record.change, input.change)
  );
}

/** The fields an audit row of an action carries: ids, enums and numbers, never the PM's text. */
function auditDetailsOf(
  slug: string,
  action: { id: string; kind: string; authorisedBy: string; jobId: string | null; item: number | null },
  extra: Readonly<Record<string, string | number | null>> = {},
): Record<string, string | number | null> {
  return {
    slug,
    action: action.id,
    kind: action.kind,
    message: action.authorisedBy,
    job: action.jobId,
    item: action.item,
    ...extra,
  };
}

/**
 * Chat actions (#1553, ADR 0011 d.7–11), behind the route matrix:
 * - `GET …/chat/actions?changedSince=&limit=` (the account and the `pm` job): the cards whose state changed, oldest
 *   change first, so a console that polls the status sees a card move without the message being rewritten;
 * - `POST …/chat/actions` (the project's live `chat` job): an action citing an owner message — run at once as a Tier-A
 *   receipt when that message asks for the kind, else stored as a proposal — and the reply that carries its card;
 * - `POST …/chat/actions/:id/confirm` and `…/dismiss` (owner): a tap on the card.
 * A confirmation by word is the owner's send (`POST …/chat` with `confirms`, `confirmBySend`).
 */
export function createChatActionRoutes(
  github: ApiGitHub,
  pushOptions: NoticePushOptions,
): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>()
    .get('/:slug/chat/actions', trackerAccess(`GET ${P}/chat/actions`), async (c) => {
      const since = c.req.query('changedSince');
      const limit = c.req.query('limit');
      const isLimitValid =
        limit === undefined || (/^[1-9][0-9]{0,2}$/.test(limit) && Number(limit) <= CHAT_ACTIONS_PAGE_MAX);
      if ((since !== undefined && !isInstant(since)) || !isLimitValid) {
        return problem(c, {
          type: 'query-invalid',
          title: 'Invalid request',
          status: 400,
          detail: `changedSince is an ISO instant, limit 1 to ${String(CHAT_ACTIONS_PAGE_MAX)}`,
        });
      }
      const row = trackerProjectOfContext(c);
      const repo = new ChatActionsRepo(c.env.DB);
      const [records, latestChangeAt] = await Promise.all([
        repo.changedSince(
          row.slug,
          since ?? null,
          limit === undefined ? CHAT_ACTIONS_PAGE_MAX : Number(limit),
        ),
        repo.latestChangeOf(row.slug),
      ]);
      const prefix = row.key_prefix ?? '#';
      const now = new Date();
      c.header('Cache-Control', 'no-store');
      return c.json({
        actions: await chatActionDtosOf(c.env.DB, records, prefix, now),
        latestChangeAt,
      } satisfies ChatActionListDto);
    })
    .post(
      '/:slug/chat/actions',
      trackerAccess(`POST ${P}/chat/actions`),
      writeLimit(TEXT_WRITE_MAX_BYTES),
      async (c) => propose(c, github, pushOptions),
    )
    .post(
      '/:slug/chat/actions/:id/confirm',
      trackerAccess(`POST ${P}/chat/actions/:id/confirm`),
      writeLimit(SMALL_WRITE_MAX_BYTES),
      async (c) => confirmByTap(c, github),
    )
    .post(
      '/:slug/chat/actions/:id/dismiss',
      trackerAccess(`POST ${P}/chat/actions/:id/dismiss`),
      writeLimit(SMALL_WRITE_MAX_BYTES),
      async (c) => dismiss(c),
    );
}

/** Which message of the project authorises an action now, or why none does (another project's id is `not-found`). */
async function authorisingMessageOf(
  c: Context,
  slug: string,
  id: string,
  now: Date,
): Promise<ChatMessageRecord | Response> {
  const message = await new ChatMessagesRepo(c.env.DB).find(slug, id);
  if (message === null) {
    return chatActionUnauthorised(c, 'not-found');
  }
  if (message.authorKind !== 'owner') {
    return chatActionUnauthorised(c, 'not-owner');
  }
  return isMessageRecent(message.createdAt, now) ? message : chatActionUnauthorised(c, 'too-old');
}

/** Whether files stood before the PM: on the message it cites, or read by this job for any message (#1555). */
async function hasSeenFiles(c: Context, messageId: string, jobId: string): Promise<boolean> {
  const attachments = new AttachmentsRepo(c.env.DB);
  const [linked, hasRead] = await Promise.all([
    attachments.linkedToChatMessage(messageId),
    attachments.hasJobRead(jobId),
  ]);
  return linked.length > 0 || hasRead;
}

async function propose(c: Context, github: ApiGitHub, pushOptions: NoticePushOptions): Promise<Response> {
  const actor = policyActorOfContext(c);
  if (actor.kind !== 'job') {
    // The matrix row admits the `pm` job only; anything else reaching here is a bug, never an open door.
    throw new Error('a chat action reached the handler without a job actor');
  }
  const project = await actionProjectOf(c);
  if (project instanceof Response) {
    return project;
  }
  const job = await new JobsRepo(c.env.DB).findInProject(project.slug, actor.jobId);
  if (job === null || job.kind !== 'chat') {
    return problem(c, {
      type: 'chat-job-kind',
      title: 'Conflict',
      status: 409,
      detail: 'Only the project’s chat job writes chat actions',
    });
  }
  const checked = checkChatActionInput(await jsonBody(c));
  if (!checked.ok) {
    return chatActionInvalid(c, checked.field, checked.detail);
  }
  const input = checked.value;
  const secret = bodySecretRefusal(c, actor, {
    'text.title': input.text?.title,
    'text.body': input.text?.body,
    reply: input.reply,
  });
  if (secret !== null) {
    return secret;
  }
  const actions = new ChatActionsRepo(c.env.DB);
  const earlier = await actions.findByClientKey(project.slug, input.clientKey);
  if (earlier !== null) {
    return earlier.jobId === job.id &&
      earlier.authorisedByMessageId === input.authorisedBy &&
      isSameAction(earlier, input)
      ? replayed(c, await dtoOf(c, project, earlier))
      : problem(c, {
          type: 'chat-key-reused',
          title: 'Invalid request',
          status: 422,
          detail: 'This clientKey was used for another action',
        });
  }
  const now = new Date();
  const message = await authorisingMessageOf(c, project.slug, input.authorisedBy, now);
  if (message instanceof Response) {
    return message;
  }
  const counts = await actions.countsOf(message.id, job.id);
  if (counts.message >= CHAT_ACTIONS_PER_MESSAGE) return chatActionCap(c, 'message');
  if (counts.job >= CHAT_ACTIONS_PER_JOB) return chatActionCap(c, 'job');
  const messages = new ChatMessagesRepo(c.env.DB);
  if ((await messages.replyCountOf(job.id)) >= CHAT_REPLIES_PER_JOB) {
    return problem(c, {
      type: 'chat-reply-cap',
      title: 'Conflict',
      status: 409,
      detail: 'This job has written as many replies as one job may',
    });
  }
  const item = await targetItemOf(c, project, input.target);
  if (item === 'missing') {
    return problem(c, { type: 'item-not-found', title: 'Item not found', status: 404 });
  }
  if (item !== null && item.version !== input.binding.version) {
    return (await racedReplay(c, project, input, job.id)) ?? chatActionStale(c);
  }
  if (isChatRunKind(input.kind)) {
    // Slice 3: a run or team card binds the team as the PM saw it, and one that could not run now is refused at once.
    const state = await chatRunStateOf(c.env.DB, trackerProjectOfContext(c), now);
    const refusal = chatRunRefusalOf(input.kind, trackerProjectOfContext(c), state);
    // A start the console does not take from the chat is refused before anything else, so the PM relays exactly that.
    if (refusal === 'start-off') {
      return chatCommandRefused(c, refusal);
    }
    if (!isChatRunBindingCurrent(input.kind, input.binding, state)) {
      return (await racedReplay(c, project, input, job.id)) ?? chatActionStale(c);
    }
    if (refusal !== null) {
      return chatCommandRefused(c, refusal);
    }
  }
  const decided = isChatDecisionKind(input.kind)
    ? await decisionProposalOf(c, project, input, message, now)
    : null;
  if (decided instanceof Response) {
    return decided;
  }
  if (decided === 'stale') {
    return (await racedReplay(c, project, input, job.id)) ?? chatActionStale(c);
  }
  const binding = decided ?? input.binding;
  const isApproved = item !== null && item.approvedAt !== null;
  if (input.kind === 'item.edit' && isApproved && input.text !== null) {
    return problem(c, {
      type: 'transition-owner-only',
      title: 'Forbidden',
      status: 403,
      detail: 'The approved title and body are the owner’s to change; add a note comment instead',
      extensions: { reason: 'edit-after-approval' },
    });
  }
  // #1555: what the PM saw in a file may be in the action, and the owner's words order none of it: always a card.
  const fromFiles = await hasSeenFiles(c, message.id, job.id);
  const matchedWord =
    chatActionTierOf(input.kind) === 'tier-a' && !isApproved && !fromFiles
      ? workWordOf(input.kind, message.body, item === null ? null : itemKeyOf(project, item.number), input)
      : null;
  const execute = matchedWord !== null;
  const open = await actions.findOpen(project.slug, input.kind, input.target);
  // An open decision card also keeps what the Worker bound and the message it cites (a reject's reason).
  const isSameCard =
    open !== null &&
    isSameAction(open, input) &&
    (open.fromFiles || !fromFiles) &&
    (decided === null || (sameJson(open.binding, binding) && open.authorisedByMessageId === message.id));
  if (!execute && open !== null && !isExpired(open, now) && isSameCard) {
    // The same proposal again: the open card answers, nothing is written. A receipt is never swallowed by it.
    return c.json(await dtoOf(c, project, open), 200);
  }
  const at = now.toISOString();
  // A run, team or decision kind is the owner's alone (tier `owner`): its proposal plans no effect.
  const effect =
    isChatRunKind(input.kind) || isChatDecisionKind(input.kind)
      ? null
      : await chatActionEffectOf(c, {
          github,
          project,
          action: { ...input, kind: input.kind, authorisedByMessageId: message.id },
          item,
          actors: chatJobActorsOf(project.slug, job.id),
          at,
          execute,
        });
  if (effect instanceof Response) {
    return effect;
  }

  const id = newUlid(now.getTime());
  const replyId = newUlid(now.getTime());
  const itemNumber = input.target.item ?? effect?.resultItemNumber ?? null;
  const details = auditDetailsOf(project.slug, {
    id,
    kind: input.kind,
    authorisedBy: message.id,
    jobId: job.id,
    item: itemNumber,
  });
  const audit = (kind: NewAuditEvent['kind'], extra: Record<string, string | number | null> = {}) =>
    jobAuditOf(c, project.accountId, at, kind, id, { ...details, ...extra });
  const statements = [
    ...(open === null
      ? []
      : actions.replaceOpenStatements(
          project.slug,
          input.kind,
          input.target,
          at,
          jobAuditOf(c, project.accountId, at, 'chat.action-stale', open.id, {
            slug: project.slug,
            action: open.id,
            cause: 'replaced',
            replacedBy: id,
          }),
        )),
    messages.receiptStatement({
      id: replyId,
      accountId: project.accountId,
      projectSlug: project.slug,
      jobId: job.id,
      body: input.reply,
      at,
    }),
    auditEventStatement(
      c.env.DB,
      jobAuditOf(c, project.accountId, at, 'chat.replied', replyId, {
        message: replyId,
        slug: project.slug,
        job: job.id,
      }),
    ),
    ...actions.insertStatements(
      {
        id,
        accountId: project.accountId,
        projectSlug: project.slug,
        jobId: job.id,
        messageId: replyId,
        authorisedByMessageId: message.id,
        kind: input.kind,
        target: input.target,
        binding,
        change: input.change,
        text: input.text,
        matchedWord,
        state: execute ? 'executed' : 'proposed',
        resultItemNumber: effect?.resultItemNumber ?? null,
        clientKey: input.clientKey,
        fromFiles,
        at,
      },
      [
        execute
          ? audit('chat.action-executed', { via: 'tier-a', matchedWord })
          : audit('chat.action-proposed'),
      ],
    ),
  ];

  let outcome: 'ok' | 'stale' | 'lost-race';
  try {
    if (effect === null) {
      await c.env.DB.batch(statements);
      outcome = 'ok';
    } else {
      outcome = await effect.run(statements);
    }
  } catch (error: unknown) {
    const answer = await refusedProposal(c, project, input, job.id, error);
    if (answer === null) {
      throw error;
    }
    return answer;
  }
  if (outcome !== 'ok') {
    const winner = await racedReplay(c, project, input, job.id);
    return winner ?? (outcome === 'stale' ? chatActionStale(c) : chatActionConflict(c));
  }

  const stored = await actions.find(project.slug, id);
  if (stored === null) {
    throw new Error('a chat action is missing right after its write');
  }
  c.get('logger').info('chat action written', {
    slug: project.slug,
    actionId: id,
    kind: input.kind,
    state: stored.state,
    jobId: job.id,
  });
  const deps = noticeDepsOf(c, pushOptions);
  const row = trackerProjectOfContext(c);
  deps.waitUntil(
    pushChatReply(deps, {
      accountId: project.accountId,
      slug: project.slug,
      projectName: row.display_name,
      reply: input.reply,
    }),
  );
  return c.json(await dtoOf(c, project, stored), 201);
}

/**
 * What a decision proposal binds (#1553 slice 4), or why it is refused: judged now exactly as at the confirmation, so a
 * card that could never decide is never shown. `stale` when the PM read the item before it moved.
 */
async function decisionProposalOf(
  c: Context,
  project: TrackerProject,
  input: ChatActionInput,
  message: ChatMessageRecord,
  now: Date,
): Promise<ChatActionBinding | 'stale' | Response> {
  const { kind } = input;
  if (!isChatDecisionKind(kind)) {
    throw new Error('a decision proposal reached a kind that is not a decision');
  }
  const facts = await chatDecisionFactsOf(c.env.DB, project.slug, input.target.item ?? 0);
  if (facts === null) {
    return problem(c, { type: 'item-not-found', title: 'Item not found', status: 404 });
  }
  const binding = chatDecisionBindingOf(kind, facts);
  // Before the binding: a PM that read an item it may not decide about is told so, whatever it sent.
  const consoleOnly = chatDecisionConsoleOnlyOf(kind, facts);
  if (consoleOnly !== null) {
    return chatDecisionConsoleOnly(c, consoleOnly);
  }
  if (!sameJson(sentBindingOf(binding), input.binding)) {
    return 'stale';
  }
  const judged = await judgedDecisionOf(c, project, kind, facts, input.change, message.body, now);
  if (judged === 'scrubbed') {
    return chatActionUnauthorised(c, 'not-found');
  }
  return judged instanceof Response ? judged : binding;
}

interface JudgedDecision {
  readonly reason: string;
  readonly judged: Judged;
}

/** The decision judged by the decisions route's own judge; a plain approve by the item's PATCH plan. */
async function judgedDecisionOf(
  c: Context,
  project: TrackerProject,
  kind: ChatDecisionKind,
  facts: ChatDecisionFacts,
  change: ChatActionChange,
  messageBody: string,
  now: Date,
): Promise<JudgedDecision | 'scrubbed' | Response> {
  const found =
    kind === 'decision.reject'
      ? chatRejectReason(messageBody, itemKeyOf(project, facts.item.number))
      : ({ kind: 'reason', text: '' } as const);
  if (found.kind === 'scrubbed') {
    return 'scrubbed';
  }
  if (found.kind !== 'reason') {
    return chatDecisionReasonInvalid(c, found.kind);
  }
  const at = now.toISOString();
  if (chatDecisionBindingOf(kind, facts).plain === true) {
    const outcome = planItemUpdate(facts.item, { status: 'approved' }, undefined, at);
    if (outcome.kind !== 'change') {
      throw new Error(`a plain approve planned ${outcome.kind}`);
    }
    return { reason: '', judged: { plan: outcome.plan, categories: [] } };
  }
  const judged = await judge(c, facts.item, chatDecisionInputOf(kind, facts, change, found.text), at);
  return judged instanceof Response ? judged : { reason: found.text, judged };
}

/**
 * The stored action of a concurrent request with the same key, or `null`. A run bumps its item's version, so the loser
 * of such a race sees a moved item before it sees the key: the first receipt answers it, never «stale».
 */
async function racedReplay(
  c: Context,
  project: TrackerProject,
  input: ChatActionInput,
  jobId: string,
): Promise<Response | null> {
  const winner = await new ChatActionsRepo(c.env.DB).findByClientKey(project.slug, input.clientKey);
  return winner !== null &&
    winner.jobId === jobId &&
    winner.authorisedByMessageId === input.authorisedBy &&
    isSameAction(winner, input)
    ? replayed(c, await dtoOf(c, project, winner))
    : null;
}

/** What a refused action batch answers, read from the guard that refused it; `null` for any other failure. */
async function refusedProposal(
  c: Context,
  project: TrackerProject,
  input: ChatActionInput,
  jobId: string,
  error: unknown,
): Promise<Response | null> {
  switch (chatActionRefusalOf(error)) {
    case 'message-cap':
      return chatActionCap(c, 'message');
    case 'job-cap':
      return chatActionCap(c, 'job');
    case 'unauthorised':
      return chatActionUnauthorised(c, 'too-old');
    case 'job-not-live':
      return problem(c, {
        type: 'job-finished',
        title: 'Conflict',
        status: 409,
        detail: 'The chat job is no longer running',
      });
    case 'open-conflict':
      return chatActionConflict(c);
    case 'replaced':
      // A concurrent request with the same key won the INSERT: it answers, this one wrote nothing.
      return (await racedReplay(c, project, input, jobId)) ?? chatActionConflict(c);
    case 'state':
    case null:
      break;
  }
  // The receipt reply was not inserted: the job reached its reply cap meanwhile, or ended.
  if (
    error instanceof Error &&
    `${error.message} ${String(error.cause)}`.includes('carried by its own message')
  ) {
    return problem(c, {
      type: 'chat-reply-cap',
      title: 'Conflict',
      status: 409,
      detail: 'This job has written as many replies as one job may',
    });
  }
  if (error instanceof Error && `${error.message} ${String(error.cause)}`.includes('live chat job')) {
    return problem(c, {
      type: 'job-finished',
      title: 'Conflict',
      status: 409,
      detail: 'The chat job is no longer running',
    });
  }
  return null;
}

/**
 * How the owner confirmed (ADR 0011's audit `via`): `card` a confirming send naming the card (`confirms` and a
 * confirmation word), `tap` the card's button. The owner's own command word is `word` (`chat-commands.ts`).
 */
export type ConfirmVia = 'card' | 'tap';

interface Confirmation {
  readonly project: TrackerProject;
  readonly record: ChatActionRecord;
  readonly via: ConfirmVia;
  readonly confirmedByUserId: string;
  /** The confirming send, written in the same batch (`word` only). */
  readonly message: NewOwnerMessage | null;
  readonly messageAudit: NewAuditEvent | null;
  /** The decision word of a send that confirms a decision card, for the audit row. */
  readonly matchedWord?: string;
}

type ConfirmOutcome =
  | { readonly kind: 'executed'; readonly record: ChatActionRecord }
  /** The batch wrote nothing because the row or the message moved meanwhile; the caller re-reads. */
  | { readonly kind: 'lost' }
  | { readonly kind: 'refused'; readonly response: Response };

/** The owner's identity as a confirmer: the user row, or the environment owner's fixed user for the Access door. */
export function confirmerOf(c: Context): string {
  const identity = c.get('identity');
  return identity.kind === 'user' && identity.userId !== null ? identity.userId : OWNER_USER_ID;
}

/**
 * Ends an open proposal `stale` (the binding no longer holds) and answers 409, nothing else written (d.11). When the
 * row is not open any more, a concurrent confirmation or dismissal moved it (a run bumps the item's version): `lost`.
 */
async function staleOutcome(
  c: Context,
  project: TrackerProject,
  record: ChatActionRecord,
): Promise<ConfirmOutcome> {
  const at = new Date().toISOString();
  await c.env.DB.batch(
    new ChatActionsRepo(c.env.DB).endStatements(
      project.slug,
      record.id,
      'stale',
      at,
      jobAuditOf(c, project.accountId, at, 'chat.action-stale', record.id, {
        slug: project.slug,
        action: record.id,
        cause: 'binding',
      }),
    ),
  );
  const now = await new ChatActionsRepo(c.env.DB).find(project.slug, record.id);
  return now?.state === 'stale' ? { kind: 'refused', response: chatActionStale(c) } : { kind: 'lost' };
}

/**
 * Runs an open proposal for the owner (d.9, d.11): re-judges the binding against the item as it is now, then one
 * batch holds the confirming message (on a send), the compare-and-set `proposed → executed`, the effect as the job's
 * actor and the audit rows. The effect runs only for the request whose batch made that transition.
 */
async function runConfirmation(
  c: Context,
  github: ApiGitHub,
  confirmation: Confirmation,
): Promise<ConfirmOutcome> {
  const { project, record } = confirmation;
  const now = new Date();
  if (record.state !== 'proposed') {
    // Ended before, or by a concurrent request: the caller answers the replay or the state it holds.
    return { kind: 'lost' };
  }
  if (isExpired(record, now)) {
    return { kind: 'refused', response: chatActionExpired(c) };
  }
  if (chatActionConfirmPathOf(record.kind) === 'console' || record.jobId === null) {
    return { kind: 'refused', response: chatActionConsoleOnly(c) };
  }
  if (isChatRunKind(record.kind)) {
    return runRunConfirmation(c, github, confirmation, now);
  }
  const { kind } = record;
  if (isChatDecisionKind(kind)) {
    return runDecisionConfirmation(c, confirmation, kind, now);
  }
  const item = await targetItemOf(c, project, record.target);
  if (item === 'missing' || (item !== null && item.version !== record.binding.version)) {
    return staleOutcome(c, project, record);
  }
  const at = now.toISOString();
  const effect = await chatActionEffectOf(c, {
    github,
    project,
    action: { ...record, kind: kind as ChatActionShape['kind'] },
    item,
    actors: chatJobActorsOf(project.slug, record.jobId),
    at,
    execute: true,
  });
  if (effect instanceof Response) {
    return { kind: 'refused', response: effect };
  }
  if (effect === null) {
    throw new Error('an executed chat action planned no effect');
  }
  const actions = new ChatActionsRepo(c.env.DB);
  const messages = new ChatMessagesRepo(c.env.DB);
  const details = auditDetailsOf(project.slug, {
    id: record.id,
    kind: record.kind,
    authorisedBy: record.authorisedByMessageId,
    jobId: record.jobId,
    item: record.target.item ?? effect.resultItemNumber,
  });
  const confirmingMessage = confirmation.message?.id ?? null;
  const statements = [
    ...(confirmation.message === null ? [] : [messages.ownerStatement(confirmation.message)]),
    ...(confirmation.messageAudit === null ? [] : [auditEventStatement(c.env.DB, confirmation.messageAudit)]),
    actions.executeStatement({
      id: record.id,
      projectSlug: project.slug,
      at,
      expiredAtOrBefore: expiryCutoffOf(now),
      confirmedByMessageId: confirmingMessage,
      confirmedByUserId: confirmation.confirmedByUserId,
      resultItemNumber: effect.resultItemNumber,
      // A note bumps no version of its own, so the binding is re-judged here; every other effect checks it itself.
      itemVersion:
        record.kind === 'comment.note' && item !== null
          ? { projectSlug: project.slug, number: item.number, version: item.version }
          : null,
      requireMessageId: confirmingMessage,
    }),
    auditEventStatement(
      c.env.DB,
      jobAuditOf(c, project.accountId, at, 'chat.action-confirmed', record.id, {
        ...details,
        via: confirmation.via,
        confirmedBy: confirmingMessage,
      }),
    ),
    auditEventStatement(
      c.env.DB,
      jobAuditOf(c, project.accountId, at, 'chat.action-executed', record.id, {
        ...details,
        via: confirmation.via,
        confirmedBy: confirmingMessage,
      }),
    ),
  ];
  let outcome: 'ok' | 'stale' | 'lost-race';
  try {
    outcome = await effect.run(statements);
  } catch (error: unknown) {
    if (chatActionRefusalOf(error) === 'state' || chatActionRefusalOf(error) === 'replaced') {
      return { kind: 'lost' };
    }
    throw error;
  }
  if (outcome === 'stale') {
    return staleOutcome(c, project, record);
  }
  if (outcome === 'lost-race') {
    return { kind: 'refused', response: chatActionConflict(c) };
  }
  const stored = await actions.find(project.slug, record.id);
  if (stored === null) {
    throw new Error('a chat action is missing right after its confirmation');
  }
  c.get('logger').info('chat action confirmed', {
    slug: project.slug,
    actionId: record.id,
    kind: record.kind,
    via: confirmation.via,
  });
  return { kind: 'executed', record: stored };
}

/** The audit rows of a confirmation, ids and enums only, naming the authorising and the confirming message. */
function confirmationAudits(
  c: Context,
  confirmation: Confirmation,
  at: string,
  item: number | null,
): readonly NewAuditEvent[] {
  const { project, record } = confirmation;
  const details = {
    ...auditDetailsOf(project.slug, {
      id: record.id,
      kind: record.kind,
      authorisedBy: record.authorisedByMessageId,
      jobId: record.jobId,
      item,
    }),
    via: confirmation.via,
    confirmedBy: confirmation.message?.id ?? null,
    ...(confirmation.matchedWord === undefined ? {} : { matchedWord: confirmation.matchedWord }),
  };
  return [
    jobAuditOf(c, project.accountId, at, 'chat.action-confirmed', record.id, details),
    jobAuditOf(c, project.accountId, at, 'chat.action-executed', record.id, details),
  ];
}

/**
 * A run or team card confirmed (#1553 slice 3): the binding re-judged against the team as it is now (a different run
 * or pause ends the card `stale`), then the buttons' code with the confirming message, the compare-and-set and the
 * audit rows in its batch; the compare-and-set also requires this request's own effect, so the card runs once.
 */
async function runRunConfirmation(
  c: Context,
  github: ApiGitHub,
  confirmation: Confirmation,
  now: Date,
): Promise<ConfirmOutcome> {
  const { project, record } = confirmation;
  const kind = record.kind;
  if (!isChatRunKind(kind)) {
    throw new Error('a run confirmation reached a kind that is not a run kind');
  }
  const row = trackerProjectOfContext(c);
  // The buttons' own owner check (`projectOwnerRefusal`): an owner-grade write on the project.
  const forbidden = projectOwnerRefusal(c, row);
  if (forbidden !== null) {
    return { kind: 'refused', response: forbidden };
  }
  // One read of the team per judgement: the run takes the state that was judged, so a resume lifts the bound pause.
  const judged = async (): Promise<
    { readonly outcome: ConfirmOutcome } | { readonly state: ChatRunState }
  > => {
    const state = await chatRunStateOf(c.env.DB, row, now);
    const refusal = chatRunRefusalOf(kind, row, state);
    if (refusal === 'start-off') {
      return { outcome: { kind: 'refused', response: chatCommandRefused(c, refusal) } };
    }
    if (!isChatRunBindingCurrent(kind, record.binding, state)) {
      return { outcome: await staleOutcome(c, project, record) };
    }
    return refusal === null
      ? { state }
      : { outcome: { kind: 'refused', response: chatCommandRefused(c, refusal) } };
  };
  const early = await judged();
  if ('outcome' in early) {
    return early.outcome;
  }
  const { state } = early;
  const at = now.toISOString();
  const actions = new ChatActionsRepo(c.env.DB);
  const messages = new ChatMessagesRepo(c.env.DB);
  const confirmingMessage = confirmation.message?.id ?? null;
  const outcome = await runChatRunKind(c, github, row, kind, state, now, (proof, lifted) => ({
    before: [
      ...(confirmation.message === null ? [] : [messages.ownerStatement(confirmation.message)]),
      ...(confirmation.messageAudit === null
        ? []
        : [auditEventStatement(c.env.DB, confirmation.messageAudit)]),
    ],
    after: [
      actions.executeStatement({
        id: record.id,
        projectSlug: project.slug,
        at,
        expiredAtOrBefore: expiryCutoffOf(now),
        confirmedByMessageId: confirmingMessage,
        confirmedByUserId: confirmation.confirmedByUserId,
        resultItemNumber: null,
        itemVersion: null,
        requireMessageId: confirmingMessage,
        proof,
        ...(lifted === undefined ? {} : { lifted }),
      }),
      ...confirmationAudits(c, confirmation, at, null).map((audit) => auditEventStatement(c.env.DB, audit)),
    ],
  }));
  switch (outcome.kind) {
    case 'refused':
      return { kind: 'refused', response: chatCommandRefused(c, outcome.reason) };
    case 'not-taken': {
      const current = await actions.find(project.slug, record.id);
      if (current?.state !== 'proposed') {
        return { kind: 'lost' };
      }
      const again = await judged();
      return 'outcome' in again ? again.outcome : { kind: 'refused', response: chatActionConflict(c) };
    }
    case 'done':
      break;
  }
  const stored = await actions.find(project.slug, record.id);
  if (stored === null) {
    throw new Error('a chat action is missing right after its confirmation');
  }
  c.get('logger').info('chat action confirmed', {
    slug: project.slug,
    actionId: record.id,
    kind: record.kind,
    via: confirmation.via,
  });
  return { kind: 'executed', record: stored };
}

/**
 * A decision card confirmed (#1553 slice 4): only for an owner of the project's account, everything judged again on the
 * item as it is now, then one batch with the confirming message, the decision (its ask, effect and log entry), the
 * compare-and-set and the audit rows. The item moving at any point ends the card `stale` with nothing decided.
 */
async function runDecisionConfirmation(
  c: Context,
  confirmation: Confirmation,
  kind: ChatDecisionKind,
  now: Date,
): Promise<ConfirmOutcome> {
  const { project, record } = confirmation;
  const refused = (response: Response): ConfirmOutcome => ({ kind: 'refused', response });
  const forbidden = projectOwnerRefusal(c, trackerProjectOfContext(c));
  if (forbidden !== null) {
    return refused(forbidden);
  }
  if (policyActorOfContext(c).kind !== 'owner') {
    return refused(
      problem(c, {
        type: 'owner-only',
        title: 'Forbidden',
        status: 403,
        detail: 'A decision is the owner’s to confirm',
      }),
    );
  }
  const [facts, message] = await Promise.all([
    chatDecisionFactsOf(c.env.DB, project.slug, record.target.item ?? 0),
    new ChatMessagesRepo(c.env.DB).find(project.slug, record.authorisedByMessageId),
  ]);
  if (facts === null || message === null || !isChatDecisionCurrent(kind, record.binding, facts)) {
    return staleOutcome(c, project, record);
  }
  const consoleOnly = chatDecisionConsoleOnlyOf(kind, facts);
  if (consoleOnly !== null) {
    return refused(chatDecisionConsoleOnly(c, consoleOnly));
  }
  const decision = await judgedDecisionOf(c, project, kind, facts, record.change, message.body, now);
  if (decision === 'scrubbed') {
    // The reason the card shows is gone; the owner states it again.
    return staleOutcome(c, project, record);
  }
  if (decision instanceof Response) {
    return refused(decision);
  }
  const { judged } = decision;
  const at = now.toISOString();
  const actions = new ChatActionsRepo(c.env.DB);
  const messages = new ChatMessagesRepo(c.env.DB);
  const confirmingMessage = confirmation.message?.id ?? null;
  const before = [
    ...(confirmation.message === null ? [] : [messages.ownerStatement(confirmation.message)]),
    ...(confirmation.messageAudit === null ? [] : [auditEventStatement(c.env.DB, confirmation.messageAudit)]),
  ];
  const after = [
    actions.executeStatement({
      id: record.id,
      projectSlug: project.slug,
      at,
      expiredAtOrBefore: expiryCutoffOf(now),
      confirmedByMessageId: confirmingMessage,
      confirmedByUserId: confirmation.confirmedByUserId,
      resultItemNumber: null,
      // Judged after the effect, whose own UPDATE runs first in the batch and moves the version by one.
      itemVersion: {
        projectSlug: project.slug,
        number: facts.item.number,
        version: facts.item.version + (judged.plan === null ? 0 : 1),
      },
      requireMessageId: confirmingMessage,
      decision: { itemId: facts.item.id, extras: facts.extrasText },
    }),
    ...confirmationAudits(c, confirmation, at, facts.item.number).map((audit) =>
      auditEventStatement(c.env.DB, audit),
    ),
  ];
  let isWritten: boolean;
  try {
    isWritten =
      record.binding.plain === true
        ? await writeWithItemEffect(c.env.DB, facts.item, judged.plan, OWNER, at, [...before, ...after])
        : (await writeDecision(c, {
            project,
            item: facts.item,
            input: chatDecisionInputOf(kind, facts, record.change, decision.reason),
            judged,
            newestDecisionId: facts.newestDecisionId,
            idempotencyKey: chatDecisionKeyOf(record.id),
            at,
            before,
            after,
          })) === 'written';
  } catch (error: unknown) {
    const guard = chatActionRefusalOf(error);
    if (guard !== 'state' && guard !== 'replaced') {
      throw error;
    }
    isWritten = false;
  }
  if (!isWritten) {
    const isReplay =
      confirmation.message !== null &&
      (await messages.findByClientKey(project.slug, confirmation.message.clientKey)) !== null;
    // Nothing was written. A card another request ran or dismissed answers as it is; otherwise the item moved.
    return isReplay ? { kind: 'lost' } : staleOutcome(c, project, record);
  }
  const stored = await actions.find(project.slug, record.id);
  if (stored === null) {
    throw new Error('a chat action is missing right after its confirmation');
  }
  c.get('logger').info('chat action confirmed', {
    slug: project.slug,
    actionId: record.id,
    kind,
    via: confirmation.via,
  });
  // As after the console's own decision (#1035): it releases a run waiting for the owner, and never fails this write.
  await wakeAfter(c.env.DB, c.get('logger'), project.slug, 'answer', new Date());
  return { kind: 'executed', record: stored };
}

/** The answer for an action that is not open any more: expired, or ended in the state it holds. */
const notOpenAnswer = (c: Context, record: ChatActionRecord): Response =>
  isExpired(record, new Date()) ? chatActionExpired(c) : chatActionEnded(c, record.state);

const isTapConfirmed = (record: ChatActionRecord): boolean =>
  record.state === 'executed' && record.confirmedByMessageId === null && record.confirmedByUserId !== null;

async function confirmByTap(c: Context, github: ApiGitHub): Promise<Response> {
  const project = await actionProjectOf(c);
  if (project instanceof Response) {
    return project;
  }
  const actions = new ChatActionsRepo(c.env.DB);
  const record = await actions.find(project.slug, c.req.param('id') ?? '');
  if (record === null) {
    return chatActionNotFound(c);
  }
  if (isTapConfirmed(record)) {
    return replayed(c, await dtoOf(c, project, record));
  }
  const outcome = await runConfirmation(c, github, {
    project,
    record,
    via: 'tap',
    confirmedByUserId: confirmerOf(c),
    message: null,
    messageAudit: null,
  });
  switch (outcome.kind) {
    case 'executed':
      return c.json(await dtoOf(c, project, outcome.record), 200);
    case 'refused':
      return outcome.response;
    case 'lost': {
      // Another tap ran it first: that tap's effect is the one, and this one answers it.
      const now = await actions.find(project.slug, record.id);
      if (now !== null && isTapConfirmed(now)) {
        return replayed(c, await dtoOf(c, project, now));
      }
      return now === null ? chatActionNotFound(c) : notOpenAnswer(c, now);
    }
  }
}

async function dismiss(c: Context): Promise<Response> {
  const project = await actionProjectOf(c);
  if (project instanceof Response) {
    return project;
  }
  const actions = new ChatActionsRepo(c.env.DB);
  const record = await actions.find(project.slug, c.req.param('id') ?? '');
  if (record === null) {
    return chatActionNotFound(c);
  }
  if (record.state === 'dismissed') {
    return replayed(c, await dtoOf(c, project, record));
  }
  if (record.state !== 'proposed' || isExpired(record, new Date())) {
    return notOpenAnswer(c, record);
  }
  const at = new Date().toISOString();
  await c.env.DB.batch(
    actions.endStatements(
      project.slug,
      record.id,
      'dismissed',
      at,
      jobAuditOf(c, project.accountId, at, 'chat.action-dismissed', record.id, {
        slug: project.slug,
        action: record.id,
        kind: record.kind,
      }),
    ),
  );
  const now = await actions.find(project.slug, record.id);
  if (now === null) {
    return chatActionNotFound(c);
  }
  return now.state === 'dismissed' ? c.json(await dtoOf(c, project, now), 200) : notOpenAnswer(c, now);
}

/** What a confirming send answers: the stored message and the action it ran. */
export type ConfirmBySendOutcome =
  | { readonly kind: 'executed'; readonly message: ChatMessageRecord; readonly action: ChatActionDto }
  /** A concurrent send of the same key won: the caller answers the replay. */
  | { readonly kind: 'replay' }
  | { readonly kind: 'refused'; readonly response: Response };

/**
 * `POST …/chat` with `confirms` (d.9): the card's id names an open, unexpired proposal of this project older than the
 * message, the whole normalised body is a confirmation word, and the kind is not console-confirm-only. A refusal
 * writes nothing, the message included, so a retry is judged again and never runs anything. On success the message,
 * the transition, the effect and the audit rows are one batch.
 */
export async function confirmBySend(
  c: Context,
  github: ApiGitHub,
  input: ChatSendInput & { readonly confirms: string },
  message: NewOwnerMessage,
  messageAudit: NewAuditEvent,
): Promise<ConfirmBySendOutcome> {
  const refused = (response: Response): ConfirmBySendOutcome => ({ kind: 'refused', response });
  const project = await actionProjectOf(c);
  if (project instanceof Response) {
    return refused(project);
  }
  const actions = new ChatActionsRepo(c.env.DB);
  const record = await actions.find(project.slug, input.confirms);
  if (record === null) {
    return refused(chatActionNotFound(c));
  }
  const { kind } = record;
  const decisionWord = isChatDecisionKind(kind) ? chatDecisionWordOf(input.body) : null;
  if (isChatDecisionKind(kind)) {
    const refusal = await decisionWordRefusal(c, project, record, kind, input.body);
    if (refusal !== null) {
      return refused(refusal);
    }
    // A run or team card is also confirmed by its own command word («пауза» naming a pause card), never another kind's.
  } else if (!isChatConfirmBody(input.body) && chatCommandOf(input.body)?.kind !== kind) {
    return refused(
      problem(c, {
        type: 'chat-confirm-word',
        title: 'Invalid request',
        status: 422,
        detail:
          'A confirmation is the confirmation word, or the card’s own command word, alone; send other text without the card',
      }),
    );
  }
  if (record.createdAt >= message.at) {
    return refused(chatActionEnded(c, record.state));
  }
  if (record.fromFiles && record.state === 'proposed') {
    return refused(
      problem(c, {
        type: 'chat-confirm-word',
        title: 'Invalid request',
        status: 422,
        detail: 'This card was made with attached files in view: it is confirmed by its button only',
        extensions: { confirm: 'tap' },
      }),
    );
  }
  const outcome = await runConfirmation(c, github, {
    project,
    record,
    via: 'card',
    confirmedByUserId: confirmerOf(c),
    message,
    messageAudit,
    ...(decisionWord === null ? {} : { matchedWord: decisionWord.word }),
  });
  switch (outcome.kind) {
    case 'executed': {
      const stored = await new ChatMessagesRepo(c.env.DB).find(project.slug, message.id);
      if (stored === null) {
        throw new Error('a confirming message is missing right after its write');
      }
      return { kind: 'executed', message: stored, action: await dtoOf(c, project, outcome.record) };
    }
    case 'refused':
      return outcome;
    case 'lost': {
      if ((await new ChatMessagesRepo(c.env.DB).findByClientKey(project.slug, message.clientKey)) !== null) {
        return { kind: 'replay' };
      }
      const now = await actions.find(project.slug, record.id);
      return refused(now === null ? chatActionNotFound(c) : notOpenAnswer(c, now));
    }
  }
}

/**
 * Why a send does not confirm a decision card, or `null` (#1553 slice 4). The body is the card's own word alone, with the
 * item's key after it when another decision card is open; a card with options, or about an item the owner did not write
 * themself, takes a tap only. A wrong word never decides, so «да» or «готово» on an approve is refused, not guessed.
 */
async function decisionWordRefusal(
  c: Context,
  project: TrackerProject,
  record: ChatActionRecord,
  kind: ChatDecisionKind,
  body: string,
): Promise<Response | null> {
  const refusal = (confirm: 'word' | 'key' | 'tap', detail: string): Response =>
    problem(c, {
      type: 'chat-confirm-word',
      title: 'Invalid request',
      status: 422,
      detail,
      extensions: { confirm },
    });
  const word = chatDecisionWordOf(body);
  if (word?.kind !== kind) {
    return refusal('word', 'A decision is confirmed by its own word alone, or by the card’s button');
  }
  if (word.key !== null && !isChatDecisionKeyOf(word.key, itemKeyOf(project, record.target.item ?? 0))) {
    return refusal('key', 'The key after the word names another item than the card');
  }
  if (record.state !== 'proposed') {
    return null;
  }
  const now = new Date();
  const open = await new ChatActionsRepo(c.env.DB).openDecisionCount(project.slug, expiryCutoffOf(now));
  if (word.key === null && open > 1) {
    return refusal('key', 'Several decisions are open; add the item’s key after the word');
  }
  const facts = await chatDecisionFactsOf(c.env.DB, project.slug, record.target.item ?? 0);
  // A card whose item moved is judged, and ended, by the confirmation itself.
  return facts !== null && isChatDecisionCurrent(kind, record.binding, facts) && isTapOnly(kind, facts)
    ? refusal('tap', 'This decision is confirmed by the card’s button only')
    : null;
}

/** The action a stored send confirmed, for its replay. */
export async function confirmedActionOf(c: Context, messageId: string): Promise<ChatActionDto | null> {
  const project = await trackerProjectOf(c);
  if (project instanceof Response) {
    return null;
  }
  const record = await new ChatActionsRepo(c.env.DB).findConfirmedBy(project.slug, messageId);
  return record === null ? null : await dtoOf(c, project, record);
}

/** The cards one page of the thread carries, by message id. */
export async function cardsOf(
  db: D1Database,
  slug: string,
  keyPrefix: string,
  messageIds: readonly string[],
): Promise<ReadonlyMap<string, ChatActionDto>> {
  const now = new Date();
  const records = await new ChatActionsRepo(db).carriedBy(slug, messageIds);
  const dtos = await chatActionDtosOf(db, records, keyPrefix, now);
  return new Map(dtos.map((dto) => [dto.messageId, dto]));
}
