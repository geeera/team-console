import {
  CHAT_ACTION_MESSAGE_MAX_AGE_MINUTES,
  CHAT_PROPOSAL_TTL_MINUTES,
  chatActionConfirmPathOf,
  chatNoteBodyOf,
  isChatDecisionKind,
  type ChatActionChange,
  type ChatActionDto,
  type ChatActionKind,
  type ChatActionTarget,
  type ChatActionText,
  type ChatActionUnauthorisedReason,
  type ChatDecisionKind,
} from '@shared/contracts';
import { withoutInvisibles } from '@shared/plain-text';
import { problem, type WorkerContext } from '@worker/core';
import {
  ChatActionsRepo,
  CommentsRepo,
  ItemsRepo,
  TrackerProjectsRepo,
  planQueueMove,
  type ChatActionRecord,
  type ItemRecord,
  type TrackerActor,
  type TrackerProject,
} from '@worker/db';
import { commentKindRefusal, transitionRefusal, type PolicyActor } from '../auth/policy';
import type { ApiEnv } from '../env';
import type { ApiGitHub } from '../github';
import { itemClosed, keyPrefixOf, trackerNotCutOver, transitionProblem } from '../tracker/context';
import { planItemUpdate, queueMoveTransition } from '../tracker/item-change';
import { frozenSprintRefusal } from '../tracker/sprint-freeze';
import { sprintOf } from '../tracker/sprint-of';

/**
 * The shared half of the chat action routes (#1553, ADR 0011 d.8–11): the DTO, the problems, and the effect of each
 * kind through the same planning and transition code the item routes use (`planItemUpdate`, `transitionRefusal`,
 * `queueMoveTransition`, `commentKindRefusal`), run as the `chat` job's actor whether it runs at once (Tier A) or on
 * the owner's confirmation. An effect takes the caller's statements into its own batch, so the action's transition,
 * its effect and its audit rows commit together or not at all.
 */

type Context = WorkerContext<ApiEnv>;

const MINUTE_MS = 60_000;

/** The instant at or before which an action created then has expired. */
export const expiryCutoffOf = (now: Date): string =>
  new Date(now.getTime() - CHAT_PROPOSAL_TTL_MINUTES * MINUTE_MS).toISOString();

export const isExpired = (record: ChatActionRecord, now: Date): boolean =>
  record.state === 'proposed' && record.createdAt <= expiryCutoffOf(now);

/** Whether an owner message written at `createdAt` still authorises actions at `now`; 30 minutes, no exception. */
export const isMessageRecent = (createdAt: string, now: Date): boolean =>
  now.getTime() - Date.parse(createdAt) <= CHAT_ACTION_MESSAGE_MAX_AGE_MINUTES * MINUTE_MS;

/** How an open proposal is confirmed: one from a turn that saw files by its button alone, never by a word (#1555). */
function confirmPathOf(record: ChatActionRecord): 'word' | 'tap' | 'console' {
  const path = chatActionConfirmPathOf(record.kind);
  return path === 'word' && record.fromFiles ? 'tap' : path;
}

/**
 * The DTO of a row alone. An open decision card needs its item to say what it decides (`chatActionDtosOf`): from here it
 * says nothing and offers no confirmation.
 */
export function chatActionDtoOf(record: ChatActionRecord, keyPrefix: string, now: Date): ChatActionDto {
  const expired = isExpired(record, now);
  const itemNumber = record.target.item ?? record.resultItemNumber;
  return {
    id: record.id,
    kind: record.kind,
    target: record.target,
    change: record.change,
    text: record.text,
    state: expired ? 'expired' : record.state,
    confirmWith:
      record.state === 'proposed' && !expired && !isChatDecisionKind(record.kind)
        ? confirmPathOf(record)
        : null,
    link:
      itemNumber === null || itemNumber === undefined
        ? null
        : { itemKey: `${keyPrefix}-${String(itemNumber)}` },
    authorisedBy: record.authorisedByMessageId,
    messageId: record.messageId,
    jobId: record.jobId,
    matchedWord: record.matchedWord,
    confirmedByMessageId: record.confirmedByMessageId,
    createdAt: record.createdAt,
    expiresAt: new Date(Date.parse(record.createdAt) + CHAT_PROPOSAL_TTL_MINUTES * MINUTE_MS).toISOString(),
    endedAt: record.endedAt,
    changedAt: record.changedAt,
    ...(record.liftedPause === null ? {} : { liftedPause: record.liftedPause }),
    ...(record.liftedWhileAccountStopped ? { liftedWhileAccountStopped: true as const } : {}),
    ...(record.fromFiles ? { fromFiles: true as const } : {}),
    ...(isChatDecisionKind(record.kind) ? { decision: null } : {}),
  };
}

export const chatActionInvalid = (c: Context, field: string, detail: string): Response =>
  problem(c, {
    type: 'chat-action-invalid',
    title: 'Invalid request',
    status: 422,
    detail,
    extensions: { field },
  });

export const chatActionNotFound = (c: Context): Response =>
  problem(c, { type: 'chat-action-not-found', title: 'Chat action not found', status: 404 });

export const chatActionStale = (c: Context): Response =>
  problem(c, {
    type: 'chat-action-stale',
    title: 'Conflict',
    status: 409,
    detail: 'The item changed since the PM proposed this; nothing was written',
  });

export const chatActionExpired = (c: Context): Response =>
  problem(c, {
    type: 'chat-action-expired',
    title: 'Conflict',
    status: 409,
    detail: `A proposal can be confirmed for ${String(CHAT_PROPOSAL_TTL_MINUTES)} minutes; ask the PM again`,
  });

export const chatActionEnded = (c: Context, state: string): Response =>
  problem(c, {
    type: 'chat-action-ended',
    title: 'Conflict',
    status: 409,
    detail: 'This card is no longer open; nothing was written',
    extensions: { state },
  });

export const chatActionConsoleOnly = (c: Context): Response =>
  problem(c, {
    type: 'chat-action-console-only',
    title: 'Conflict',
    status: 409,
    detail: 'This kind is confirmed only through the console’s own dialog; nothing was written',
  });

export const chatActionConflict = (c: Context): Response =>
  problem(c, {
    type: 'chat-action-conflict',
    title: 'Conflict',
    status: 409,
    detail: 'Another write changed the same target at once; read it again and retry',
  });

export const chatActionUnauthorised = (c: Context, reason: ChatActionUnauthorisedReason): Response =>
  problem(c, {
    type: 'chat-action-unauthorised',
    title: 'Conflict',
    status: 409,
    detail: 'Only an owner message of this project, at most 30 minutes old, authorises a chat action',
    extensions: { reason },
  });

export const chatActionCap = (c: Context, cap: 'message' | 'job'): Response =>
  problem(c, {
    type: 'chat-action-cap',
    title: 'Conflict',
    status: 409,
    detail:
      cap === 'message'
        ? 'This owner message has authorised as many actions as one message may'
        : 'This job has written as many actions as one job may',
    extensions: { cap },
  });

/** What a kind needs from its row or request to plan the effect. */
export interface ChatActionShape {
  /** A decision's effect is the tracker's own (`tracker/decision-judge.ts`), never the job's. */
  readonly kind: Exclude<ChatActionKind, ChatDecisionKind>;
  readonly target: ChatActionTarget;
  readonly change: ChatActionChange;
  readonly text: ChatActionText | null;
  readonly authorisedByMessageId: string;
}

/** The `chat` job's two faces: how the transition table judges it and how its rows record it. */
export interface ChatJobActors {
  readonly policy: Extract<PolicyActor, { kind: 'job' }>;
  readonly tracker: TrackerActor;
}

/** The job actor of a stored action: the `pm` role of the job that wrote it, holding no item. */
export function chatJobActorsOf(projectSlug: string, jobId: string): ChatJobActors {
  return {
    policy: { kind: 'job', role: 'pm', projectSlug, jobId, items: [] },
    tracker: { kind: 'job', name: 'pm', jobId },
  };
}

export type EffectOutcome = 'ok' | 'stale' | 'lost-race';

export interface ChatActionEffect {
  /** Writes the effect with `extra` in the same batch; throws when one of `extra` refused the batch. */
  readonly run: (extra: readonly D1PreparedStatement[]) => Promise<EffectOutcome>;
  /** The item an `item.create` makes. */
  readonly resultItemNumber: number | null;
}

export interface EffectRequest {
  readonly github: ApiGitHub;
  readonly project: TrackerProject;
  readonly action: ChatActionShape;
  /** The target item as read now; `null` for `item.create`. */
  readonly item: ItemRecord | null;
  readonly actors: ChatJobActors;
  readonly at: string;
  /** `false`: judge only (a proposal); nothing is allocated or read beyond the judgement. */
  readonly execute: boolean;
}

const nothingToChange = (c: Context): Response => chatActionInvalid(c, 'change', 'Nothing to change');

/**
 * The effect of an action, judged by the transition table as the job actor, or the problem that refuses it. With
 * `execute: false` it only judges, so a proposal that could never run is refused when the PM makes it.
 */
export async function chatActionEffectOf(
  c: Context,
  request: EffectRequest,
): Promise<ChatActionEffect | Response | null> {
  const { project, action, item, actors, at, execute } = request;
  const items = new ItemsRepo(c.env.DB);
  const judged = (
    transition: Parameters<typeof transitionRefusal>[1],
    number: number | null,
  ): Response | null => {
    const refusal = transitionRefusal(actors.policy, transition, number);
    return refusal === null ? null : transitionProblem(c, refusal);
  };

  if (action.kind === 'item.create') {
    const denied = judged(
      {
        before: null,
        after: { status: 'proposed', flags: [], closed: false, approved: false },
        changesText: true,
        changesPlanning: true,
        changesUnclassified: false,
      },
      null,
    );
    if (denied !== null) return denied;
    if (!execute) return null;
    const number = await new TrackerProjectsRepo(c.env.DB).allocateItemNumber(project.slug);
    if (number === null) {
      return trackerNotCutOver(c);
    }
    return {
      resultItemNumber: number,
      run: async (extra) => {
        await items.create(
          project.slug,
          {
            number,
            kind: action.change.kind ?? 'feature',
            status: 'proposed',
            severity: action.change.severity ?? null,
            tier: null,
            sprint: null,
            title: withoutInvisibles(action.text?.title ?? ''),
            body: action.text?.body ?? '',
            flags: [],
          },
          actors.tracker,
          at,
          extra,
        );
        return 'ok';
      },
    };
  }

  if (item === null) {
    throw new Error('a chat action on an item reached the effect without its item');
  }

  if (action.kind === 'comment.note') {
    const refusal = commentKindRefusal(actors.policy, 'note');
    if (refusal !== null) {
      return problem(c, {
        type: 'comment-kind',
        title: 'Forbidden',
        status: 403,
        extensions: { reason: 'note' },
      });
    }
    if (!execute) return null;
    return {
      resultItemNumber: null,
      run: async (extra) => {
        await new CommentsRepo(c.env.DB).create(
          item.id,
          // D-a: the PM job's note, marked as the chat's and naming the owner message, never an owner comment.
          { kind: 'note', body: chatNoteBodyOf(action.authorisedByMessageId, action.text?.body ?? '') },
          actors.tracker,
          at,
          extra,
        );
        return 'ok';
      },
    };
  }

  if (action.kind === 'item.plan' && action.change.move !== undefined) {
    if (item.closedAt !== null) {
      return itemClosed(c);
    }
    const denied = judged(queueMoveTransition(item), item.number);
    if (denied !== null) return denied;
    if (!execute) return null;
    const lane = await items.laneOf(item.id);
    const plan = planQueueMove(lane, item.id, action.change.move);
    if (plan === null) {
      return chatActionConflict(c);
    }
    if (plan.kind === 'noop') {
      return nothingToChange(c);
    }
    const rankBefore = lane.find((row) => row.id === item.id)?.rank ?? 0;
    return {
      resultItemNumber: null,
      run: async (extra) => {
        const outcome = await items.reorder(
          item.id,
          item.version,
          rankBefore,
          plan,
          actors.tracker,
          at,
          extra,
        );
        return outcome === 'ok' ? 'ok' : outcome;
      },
    };
  }

  // `item.edit`, and `item.plan` of a sprint: one PATCH-shaped plan.
  let sprint: { id: number; number: number; dueOn: string | null } | null | undefined;
  if (action.kind === 'item.plan') {
    const resolved = await sprintOf(c, project, action.change.sprint ?? null);
    if (resolved instanceof Response) {
      return resolved;
    }
    if (resolved !== null && resolved.number !== item.sprintNumber) {
      const frozen = await frozenSprintRefusal(c, request.github, resolved);
      if (frozen !== null) return frozen;
    }
    sprint = resolved;
  }
  const outcome = planItemUpdate(
    item,
    action.kind === 'item.edit'
      ? {
          ...(action.text?.title === undefined ? {} : { title: action.text.title }),
          ...(action.text?.body === undefined ? {} : { body: action.text.body }),
          ...(action.change.kind === undefined ? {} : { kind: action.change.kind }),
          ...(action.change.severity === undefined ? {} : { severity: action.change.severity }),
        }
      : {},
    sprint,
    at,
  );
  if (outcome.kind === 'invalid') {
    return chatActionInvalid(c, outcome.field, outcome.detail);
  }
  if (outcome.kind === 'unchanged') {
    return nothingToChange(c);
  }
  const denied = judged(outcome.plan.transition, item.number);
  if (denied !== null) return denied;
  if (!execute) return null;
  const { patch, flags, events } = outcome.plan;
  return {
    resultItemNumber: null,
    run: async (extra) =>
      (await items.update(item.id, item.version, patch, flags, actors.tracker, events, at, extra))
        ? 'ok'
        : 'stale',
  };
}

/** The key the console and the judges name an item by. */
export const itemKeyOf = (project: TrackerProject, number: number): string =>
  `${keyPrefixOf(project)}-${String(number)}`;

/** Reads a stored action's target item; `null` when the action names none. */
export async function targetItemOf(
  c: Context,
  project: TrackerProject,
  target: ChatActionTarget,
): Promise<ItemRecord | null | 'missing'> {
  if (target.item === undefined) {
    return null;
  }
  return (await new ItemsRepo(c.env.DB).findByNumber(project.slug, target.item)) ?? 'missing';
}

export const chatActionsRepoOf = (c: Context): ChatActionsRepo => new ChatActionsRepo(c.env.DB);
