import {
  BUDGET_PAUSER,
  CHAT_JOB_MAX_MINUTES,
  CHAT_ACT_PLUGIN_UPDATE_REASONS,
  CHAT_JOB_PRIORITY,
  CHAT_QUEUE_STALL_MINUTES,
  isChatTurnFailure,
  type ChatStatusDto,
  type ChatTeamPauser,
  type ChatWakeState,
  type JobState,
  type RunnerAvailability,
} from '@shared/contracts';
import { errorFieldsOf, newUlid, type Logger } from '@worker/core';
import {
  AccountStopsRepo,
  ChatActionsRepo,
  ChatMessagesRepo,
  FAILURE_STREAK_PAUSER,
  JobsRepo,
  RunnersRepo,
  TeamStateRepo,
  currentResolvedViewOf,
  roleEnqueueLimitsOf,
  type ChatJobRef,
  type NewAuditEvent,
} from '@worker/db';

/**
 * The PM's turn (#17, ADR 0011 decisions 2–4): one live `chat` job per project, woken by an owner message, and the
 * wake status derived from rows. Message text never reaches a job: the payload carries no text and no cursor.
 */

/** One live `chat` job per project, through 0022's partial UNIQUE index (Run now of `chat` meets it too). */
export const chatDedupeKeyOf = (slug: string): string => `${slug}:chat`;

const LIVE: ReadonlySet<JobState> = new Set(['queued', 'claimed', 'running']);
const ENDED_UNFINISHED: ReadonlySet<JobState> = new Set(['failed', 'lost', 'cancelled']);

export interface ChatStatusInput {
  readonly pending: number;
  /** The oldest unanswered owner message's time; `null` when nothing waits. */
  readonly oldestPendingAt: string | null;
  readonly lastJob: ChatJobRef | null;
  readonly isRoleEnabled: boolean;
  readonly runnerAvailability: RunnerAvailability;
  readonly pausedBy: string | null;
  readonly latestMessageId: string | null;
  /** ISO 8601 UTC: a queued job's age is judged against it. */
  readonly now: string;
}

const STALL_MS = CHAT_QUEUE_STALL_MINUTES * 60_000;

/** Who paused, as the console may say it: the closed list, never a login; `null` while not paused. */
export const chatTeamPauserOf = (pausedBy: string | null): ChatTeamPauser | null =>
  pausedBy === null
    ? null
    : pausedBy === 'owner' || pausedBy === BUDGET_PAUSER || pausedBy === FAILURE_STREAK_PAUSER
      ? (pausedBy as ChatTeamPauser)
      : 'other';

function wakeOf(input: ChatStatusInput): ChatWakeState {
  const { lastJob } = input;
  if (lastJob !== null && LIVE.has(lastJob.state)) {
    if (lastJob.state !== 'queued') {
      return 'running';
    }
    // A ready runner that has not taken the job in this long will not: the owner hears it instead of a silent wait.
    const isStalled =
      input.runnerAvailability === 'ready' &&
      Date.parse(input.now) - Date.parse(lastJob.createdAt) > STALL_MS;
    return isStalled ? 'stalled' : 'queued';
  }
  if (input.pending === 0) {
    return 'idle';
  }
  if (!input.isRoleEnabled) {
    return 'role-disabled';
  }
  // A job made after the oldest waiting message was meant to answer it; ending unfinished, it failed the owner.
  const wasForThese =
    lastJob !== null && input.oldestPendingAt !== null && lastJob.createdAt >= input.oldestPendingAt;
  if (lastJob !== null && wasForThese && ENDED_UNFINISHED.has(lastJob.state)) {
    return 'failed';
  }
  // Waiting with nothing live: a job finished without answering these, or the wake itself never took.
  return 'stale';
}

/** Pure: the status of the PM's turn from the rows the caller read (ADR 0011 decision 4). */
export function chatStatusOf(input: ChatStatusInput): ChatStatusDto {
  const wake = wakeOf(input);
  const reason = input.lastJob?.reason;
  return {
    wake,
    failure: wake === 'failed' && isChatTurnFailure(reason) ? reason : null,
    pending: input.pending,
    job: input.lastJob === null ? null : { id: input.lastJob.id, state: input.lastJob.state },
    runnerAvailability: input.runnerAvailability,
    pausedBy: chatTeamPauserOf(input.pausedBy),
    latestMessageId: input.latestMessageId,
  };
}

/** Reads what `chatStatusOf` needs; the newest `chat` job is the live one when there is one (one per project). */
export async function readChatStatus(
  db: D1Database,
  project: { readonly slug: string; readonly account_id: string },
  now: Date,
): Promise<ChatStatusDto> {
  const slug = project.slug;
  const chat = new ChatMessagesRepo(db);
  const [
    pending,
    oldestPendingAt,
    lastJob,
    latestMessageId,
    view,
    availability,
    team,
    actionsChangedAt,
    chatAct,
    accountStop,
  ] = await Promise.all([
    chat.pendingCountOf(slug),
    chat.oldestPendingAtOf(slug),
    chat.lastChatJobOf(slug),
    chat.latestIdOf(slug),
    currentResolvedViewOf(db, slug),
    new RunnersRepo(db).availabilityOf(slug, now.toISOString()),
    new TeamStateRepo(db).get(slug),
    new ChatActionsRepo(db).latestChangeOf(slug),
    chat.chatActNoticeOf(slug),
    new AccountStopsRepo(db).openOf(project.account_id),
  ]);
  const status = chatStatusOf({
    pending,
    oldestPendingAt,
    lastJob,
    isRoleEnabled: roleEnqueueLimitsOf(view, 'pm', null).enabled,
    runnerAvailability: availability,
    pausedBy: team.pausedAt === null ? null : team.pausedBy,
    latestMessageId,
    now: now.toISOString(),
  });
  // #1553: when this moves, the console re-reads the cards that changed (`GET …/chat/actions?changedSince=`).
  return {
    ...status,
    actionsChangedAt,
    pluginUpdate: (CHAT_ACT_PLUGIN_UPDATE_REASONS as readonly (string | null)[]).includes(chatAct),
    accountStopped: accountStop !== null,
  };
}

export type ChatEnqueueOutcome =
  /** A new `chat` job is queued. */
  | { readonly kind: 'queued'; readonly jobId: string }
  /** A `chat` job is already queued or running: it (or the skill's re-read) answers the new message. */
  | { readonly kind: 'live' }
  | { readonly kind: 'role-disabled' }
  /** The project's dispatch cannot run a subscription job (#682): the owner fixes it in Settings. */
  | { readonly kind: 'dispatch-refused' };

export interface ChatEnqueueRequest {
  readonly accountId: string;
  readonly slug: string;
  readonly requestedBy: string;
  readonly now: Date;
  /** The `job.dispatched` audit row for the job id the enqueue mints. */
  readonly auditOf: (jobId: string, at: string) => NewAuditEvent;
}

/** Enqueues the project's `chat` job unless one is live; the role's own `max_minutes` binds when it is lower. */
export async function enqueueChatJob(
  db: D1Database,
  request: ChatEnqueueRequest,
): Promise<ChatEnqueueOutcome> {
  const limits = roleEnqueueLimitsOf(
    await currentResolvedViewOf(db, request.slug),
    'pm',
    CHAT_JOB_MAX_MINUTES,
  );
  if (!limits.enabled) {
    return { kind: 'role-disabled' };
  }
  const at = request.now.toISOString();
  const id = newUlid(request.now.getTime());
  const outcome = await new JobsRepo(db).enqueue(
    {
      id,
      accountId: request.accountId,
      projectSlug: request.slug,
      kind: 'chat',
      role: 'pm',
      payload: { items: [] },
      priority: CHAT_JOB_PRIORITY,
      requestedBy: request.requestedBy,
      dedupeKey: chatDedupeKeyOf(request.slug),
      needsLocal: false,
      maxMinutes: limits.maxMinutes,
      at,
    },
    request.auditOf(id, at),
  );
  switch (outcome) {
    case 'ok':
      return { kind: 'queued', jobId: id };
    case 'job-exists':
      return { kind: 'live' };
    case 'access-source-hosted':
      return { kind: 'dispatch-refused' };
  }
}

/** Who asks for a re-wake after a finish: the console itself, never an identity. */
export const CHAT_REWAKE_REQUESTER = 'system:chat';

/** The finished job as the runner's `finish` route holds it. */
export interface FinishedChatJob {
  readonly id: string;
  readonly kind: string;
  readonly accountId: string;
  readonly projectSlug: string;
  /** When the runner took the job: a message after it may have arrived after the skill's last read. */
  readonly claimedAt: string | null;
}

/**
 * The finish re-wake (ADR 0011 decision 3, layer 3): a `chat` job that finished cleanly while an owner message it could
 * not have read waits — one sent after the job was claimed — wakes the next PM turn. A failed or lost job never does
 * (the owner's Retry is the wake then), and a job that saw every waiting message and chose not to answer does not
 * either, so a PM that never replies cannot loop. The finish has committed by then: a failure is logged, never thrown.
 */
export async function wakeChatAfterFinish(
  db: D1Database,
  logger: Logger,
  job: FinishedChatJob,
  result: 'finished' | 'failed',
  now: Date,
): Promise<ChatEnqueueOutcome | null> {
  if (job.kind !== 'chat' || result !== 'finished' || job.claimedAt === null) {
    return null;
  }
  try {
    const claimedAt = job.claimedAt;
    const { messages } = await new ChatMessagesRepo(db).unansweredOf(job.projectSlug);
    if (!messages.some((message) => message.createdAt > claimedAt)) {
      return null;
    }
    const outcome = await enqueueChatJob(db, {
      accountId: job.accountId,
      slug: job.projectSlug,
      requestedBy: CHAT_REWAKE_REQUESTER,
      now,
      auditOf: (jobId, at) => ({
        accountId: job.accountId,
        at,
        actorKind: 'system',
        actor: CHAT_REWAKE_REQUESTER,
        kind: 'chat.woken',
        target: jobId,
        details: { slug: job.projectSlug, job: jobId, after: job.id, cause: 'finish' },
      }),
    });
    logger.info('chat re-woken after finish', { slug: job.projectSlug, outcome: outcome.kind });
    return outcome;
  } catch (error: unknown) {
    logger.error('chat re-wake failed', { slug: job.projectSlug, error: errorFieldsOf(error) });
    return null;
  }
}
