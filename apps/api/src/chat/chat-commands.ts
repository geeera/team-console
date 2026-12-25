import type { ChatActionDto, ChatCommand, ChatCommandRefusal, ChatRunKind } from '@shared/contracts';
import { newUlid, type WorkerContext } from '@worker/core';
import {
  ChatActionsRepo,
  ChatMessagesRepo,
  auditEventStatement,
  type ChatMessageRecord,
  type NewAuditEvent,
  type NewOwnerMessage,
} from '@worker/db';
import { trackerProjectOfContext } from '../auth/tracker-access.middleware';
import type { ApiEnv } from '../env';
import type { ApiGitHub } from '../github';
import { projectOwnerRefusal } from '../projects/lookup';
import { confirmerOf } from '../routes/chat-actions';
import { jobAuditOf } from '../routes/jobs';
import { chatActionDtoOf } from './chat-actions';
import {
  chatRunBindingOf,
  chatRunRefusalOf,
  chatRunStateOf,
  runChatRunKind,
  type ChatRunState,
} from './chat-run-commands';

/**
 * The owner's command words (#1553 slice 3, ADR 0011 d.9): a send whose whole body is `запускай`, `стоп`, `пауза`,
 * `продолжай` or their English twins runs that kind inside the owner's own request, with no proposal and whatever card
 * is open (a command, not a confirmation; the card stays open). The message, the effect, its `chat_actions` row
 * (no job, carried and confirmed by the message itself) and the audit rows are one batch, so a replayed send runs
 * nothing twice. A command the team's state refuses still stores the message, an ordinary one for the PM, and answers
 * why, so the thread can say what to do next.
 */

type Context = WorkerContext<ApiEnv>;

export type ChatCommandOutcome =
  | { readonly kind: 'executed'; readonly message: ChatMessageRecord; readonly action: ChatActionDto }
  | { readonly kind: 'refused'; readonly message: ChatMessageRecord; readonly reason: ChatCommandRefusal }
  /** A concurrent send of the same key stored the message first: the caller answers the replay. */
  | { readonly kind: 'replay' }
  /** Not the account's owner (`projectOwnerRefusal`): nothing stored. */
  | { readonly kind: 'forbidden'; readonly response: Response };

/** When the state shows no reason after a refused batch (it moved twice), the kind's own "already so". */
const FALLBACK_REASON: Readonly<Record<ChatRunKind, ChatCommandRefusal>> = {
  'run.start': 'run-active',
  'run.stop': 'run-idle',
  'team.pause': 'team-already-paused',
  'team.resume': 'team-not-paused',
};

export async function sendChatCommand(
  c: Context,
  github: ApiGitHub,
  command: ChatCommand,
  message: NewOwnerMessage,
  messageAudit: NewAuditEvent,
): Promise<ChatCommandOutcome> {
  const row = trackerProjectOfContext(c);
  const forbidden = projectOwnerRefusal(c, row);
  if (forbidden !== null) {
    return { kind: 'forbidden', response: forbidden };
  }
  const now = new Date(message.at);
  const messages = new ChatMessagesRepo(c.env.DB);
  const refusedWith = async (reason: ChatCommandRefusal): Promise<ChatCommandOutcome> => {
    const stored = await messages.insertOwner(message, messageAudit);
    if (stored.kind !== 'inserted') {
      return { kind: 'replay' };
    }
    c.get('logger').info('chat command refused', { slug: row.slug, kind: command.kind, reason });
    return { kind: 'refused', message: stored.message, reason };
  };
  const state: ChatRunState = await chatRunStateOf(c.env.DB, row, now);
  const refusal = chatRunRefusalOf(command.kind, row, state);
  if (refusal !== null) {
    return refusedWith(refusal);
  }
  const actions = new ChatActionsRepo(c.env.DB);
  const id = newUlid(now.getTime());
  const executedAudit = jobAuditOf(c, row.account_id, message.at, 'chat.action-executed', id, {
    slug: row.slug,
    action: id,
    kind: command.kind,
    message: message.id,
    job: null,
    item: null,
    via: 'word',
    matchedWord: command.word,
  });
  const outcome = await runChatRunKind(c, github, row, command.kind, state, now, (proof, lifted) => ({
    before: [messages.ownerStatement(message), auditEventStatement(c.env.DB, messageAudit)],
    after: actions.commandStatements(
      {
        id,
        accountId: row.account_id,
        projectSlug: row.slug,
        messageId: message.id,
        kind: command.kind,
        binding: chatRunBindingOf(command.kind, state),
        matchedWord: command.word,
        confirmedByUserId: confirmerOf(c),
        at: message.at,
        proof,
        ...(lifted === undefined ? {} : { lifted }),
      },
      [executedAudit],
    ),
  }));
  switch (outcome.kind) {
    case 'refused':
      return refusedWith(outcome.reason);
    case 'not-taken': {
      if ((await messages.findByClientKey(row.slug, message.clientKey)) !== null) {
        return { kind: 'replay' };
      }
      const now2 = await chatRunStateOf(c.env.DB, row, new Date());
      const fresh = chatRunRefusalOf(command.kind, row, now2);
      // Still paused, but not by the pause judged: the owner saw another one, so nothing is lifted.
      const changed = command.kind === 'team.resume' && now2.pausedAt !== null ? 'pause-changed' : null;
      return refusedWith(fresh ?? changed ?? FALLBACK_REASON[command.kind]);
    }
    case 'done':
      break;
  }
  const [stored, action] = await Promise.all([
    messages.find(row.slug, message.id),
    actions.find(row.slug, id),
  ]);
  if (stored === null || action === null) {
    throw new Error('a chat command is missing right after its write');
  }
  c.get('logger').info('chat command run', { slug: row.slug, kind: command.kind, actionId: id });
  return {
    kind: 'executed',
    message: stored,
    action: chatActionDtoOf(action, row.key_prefix ?? '#', new Date()),
  };
}
