import {
  BUDGET_PAUSER,
  CHAT_JOB_MAX_MINUTES,
  CHAT_ACT_PLUGIN_UPDATE_REASONS,
  CHAT_JOB_PRIORITY,
  CHAT_QUEUE_STALL_MINUTES,
  isChatTurnFailure,
  isJobKind,
  isRunnerLaunchRefusal,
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
  ChatNoticesRepo,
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

/**
 * Who paused, as the console may say it: the closed list, never a login; `null` while not paused. `paused_by` holds the
 * request's audit actor (a user id, or on dev and stage the service identity's name), and only an owner-grade request may
 * pause, so any pauser but a `system:` one reads as the owner.
 */
export function chatTeamPauserOf(pausedBy: string | null): ChatTeamPauser | null {
  if (pausedBy === null || pausedBy === BUDGET_PAUSER || pausedBy === FAILURE_STREAK_PAUSER) {
    return pausedBy;
  }
  return pausedBy.startsWith('system:') ? 'other' : 'owner';
}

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
  const isRefused = wake === 'failed' && isRunnerLaunchRefusal(reason);
  return {
    wake,
    failure: wake === 'failed' && isChatTurnFailure(reason) ? reason : null,
    refusedOn: isRefused ? (input.lastJob?.platform ?? null) : null,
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
    notices,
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
    new ChatNoticesRepo(db).statusOf(slug),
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
  const cause =
    team.pausedAt !== null && team.pausedBy === FAILURE_STREAK_PAUSER
      ? await new TeamStateRepo(db).streakFailureOf(slug, team.pausedAt)
      : null;
  // #1553: when this moves, the console re-reads the cards that changed (`GET …/chat/actions?changedSince=`).
  return {
    ...status,
    pauseCause:
      cause !== null && isJobKind(cause.kind)
        ? {
            kind: cause.kind,
            failure: isChatTurnFailure(cause.reason) ? cause.reason : null,
            refusedOn: isRunnerLaunchRefusal(cause.reason) ? cause.platform : null,
          }
        : null,
    actionsChangedAt,
    pluginUpdate: (CHAT_ACT_PLUGIN_UPDATE_REASONS as readonly (string | null)[]).includes(chatAct),
    accountStopped: accountStop !== null,
    // #1553 slice 5a: the team's notices move apart from the messages; the switch is read with them.
    latestNoticeId: notices?.latestNoticeId ?? null,
    latestNoticeChangedAt: notices?.latestNoticeChangedAt ?? null,
    chatNotices: notices?.mode ?? 'on',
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

interface ChatRewake {
  readonly accountId: string;
  readonly slug: string;
  /** The `chat` job whose messages the new one answers. */
  readonly after: string;
  readonly cause: 'finish' | 'account-resume';
}

async function rewakeChat(
  db: D1Database,
  logger: Logger,
  { accountId, slug, after, cause }: ChatRewake,
  now: Date,
): Promise<ChatEnqueueOutcome> {
  const outcome = await enqueueChatJob(db, {
    accountId,
    slug,
    requestedBy: CHAT_REWAKE_REQUESTER,
    now,
    auditOf: (jobId, at) => ({
      accountId,
      at,
      actorKind: 'system',
      actor: CHAT_REWAKE_REQUESTER,
      kind: 'chat.woken',
      target: jobId,
      details: { slug, job: jobId, after, cause },
    }),
  });
  logger.info('chat re-woken', { slug, cause, outcome: outcome.kind });
  return outcome;
}

/** PM turns one resume starts anew; the rest wait for the owner's Retry. */
const RESUME_CHATS_MAX = 25;

/**
 * "Stop everything" (#1559): the PM turns `stopId` cut off start anew, since the preview promised their messages an
 * answer. The resume has committed by then: a failure is logged, never thrown, and one project's never holds another's.
 */
export async function wakeChatsAfterResume(
  db: D1Database,
  logger: Logger,
  { accountId, stopId }: { readonly accountId: string; readonly stopId: string },
  now: Date,
): Promise<void> {
  try {
    const chats = await new AccountStopsRepo(db).chatsCutOffBy(accountId, stopId, RESUME_CHATS_MAX);
    if (chats.length === RESUME_CHATS_MAX) {
      logger.warn('chat re-wakes after a resume reached their limit', { stopId });
    }
    for (const { slug, jobId } of chats) {
      try {
        await rewakeChat(db, logger, { accountId, slug, after: jobId, cause: 'account-resume' }, now);
      } catch (error: unknown) {
        logger.error('chat re-wake failed', { slug, error: errorFieldsOf(error) });
      }
    }
  } catch (error: unknown) {
    logger.error('chat re-wakes after a resume failed', { stopId, error: errorFieldsOf(error) });
  }
}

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
    return await rewakeChat(
      db,
      logger,
      { accountId: job.accountId, slug: job.projectSlug, after: job.id, cause: 'finish' },
      now,
    );
  } catch (error: unknown) {
    logger.error('chat re-wake failed', { slug: job.projectSlug, error: errorFieldsOf(error) });
    return null;
  }
}
