import {
  type ChatActionBinding,
  type ChatCommandRefusal,
  type ChatLiftedPause,
  type ChatRunKind,
  type RunnerAvailability,
} from '@shared/contracts';
import { problem, type WorkerContext } from '@worker/core';
import {
  AccountStopsRepo,
  FAILURE_STREAK_PAUSER,
  RunnersRepo,
  TeamStateRepo,
  chatActionRefusalOf,
  isChatCommandNotTaken,
  type BatchWrap,
  type ChatResumeLift,
  type ChatRunEffectProof,
  type ProjectRow,
} from '@worker/db';
import { ORCHESTRATION_REQUESTER } from '@worker/orchestration';
import type { ApiEnv } from '../env';
import type { ApiGitHub } from '../github';
import { startOrchestrationRun } from '../jobs/orchestration-start';
import { jobAuditOf } from '../routes/jobs';
import { stopRunGracefully } from '../routes/orchestration';
import { afterTeamStateWrite, pausedByOf, writeTeamState } from '../routes/team-commands';
import { isChatRunStartEnabled } from './chat-run-switch';

/**
 * The run and team commands of the PM chat (#1553 slice 3, ADR 0011 d.7, d.9–11): start a console run, stop it
 * gracefully, pause and resume the team, from the owner's own request only — a command word that is the whole message,
 * a confirming send naming a card, or a tap. Each runs through the code the console's buttons use
 * (`startOrchestrationRun`, `stopRunGracefully`, `writeTeamState`), with the owner's message and the chat's receipt in
 * the same batch, so the receipt exists exactly when the effect took. What the buttons judge in the console (no runner
 * may serve the project) is judged here too, and a budget stop is never lifted from the chat (d.10).
 */

type Context = WorkerContext<ApiEnv>;

/** The team as a run or team command reads it. */
export interface ChatRunState {
  readonly runId: string | null;
  readonly steps: number;
  readonly stoppingAt: string | null;
  readonly pausedAt: string | null;
  /** Who paused, as `team_state.paused_by` holds it: matched against, never shown. */
  readonly pausedBy: string | null;
  /** The month's budget holds the team, or a budget pause from an earlier month is still on. */
  readonly isBudgetStopped: boolean;
  readonly availability: RunnerAvailability;
  /** The account's work is stopped (#1559): no start; a resume lifts only the project's own pause. */
  readonly isAccountStopped: boolean;
}

export async function chatRunStateOf(
  db: D1Database,
  project: Pick<ProjectRow, 'slug' | 'account_id'>,
  now: Date,
): Promise<ChatRunState> {
  const teamState = new TeamStateRepo(db);
  const at = now.toISOString();
  const slug = project.slug;
  const [state, run, budgetStops, availability, accountStop] = await Promise.all([
    teamState.get(slug),
    teamState.orchestrationOf(slug),
    teamState.budgetStopsOf([slug], at),
    new RunnersRepo(db).availabilityOf(slug, at),
    new AccountStopsRepo(db).openOf(project.account_id),
  ]);
  return {
    runId: run.runId,
    steps: run.steps,
    stoppingAt: run.stoppingAt,
    pausedAt: state.pausedAt,
    pausedBy: state.pausedAt === null ? null : state.pausedBy,
    isBudgetStopped: budgetStops.length > 0,
    availability,
    isAccountStopped: accountStop !== null,
  };
}

/**
 * Why `kind` would run nothing now, or `null`. Only a project on the console's tracker takes these: the buttons of
 * any other write the GitHub run log on the owner's token, which the chat never does. A start wants a runner online
 * now (stricter than the button, which queues the step for an offline one: the owner may press Start for that).
 */
export function chatRunRefusalOf(
  kind: ChatRunKind,
  project: Pick<ProjectRow, 'tracker'>,
  state: ChatRunState,
): ChatCommandRefusal | null {
  if (kind === 'run.start' && !isChatRunStartEnabled()) {
    return 'start-off';
  }
  if (project.tracker !== 'console') {
    return 'not-console-tracker';
  }
  switch (kind) {
    case 'run.start':
      // As the button answers (#1559); the switch's own refusal above comes first.
      if (state.isAccountStopped) return 'account-stopped';
      if (state.pausedAt !== null) return 'team-paused';
      if (state.stoppingAt !== null) return 'run-stopping';
      if (state.runId !== null) return 'run-active';
      if (state.availability === 'none') return 'no-runner';
      if (state.availability === 'offline' || state.availability === 'paused') return 'runner-offline';
      return null;
    case 'run.stop':
      if (state.runId === null) return 'run-idle';
      return state.stoppingAt === null ? null : 'run-stopping';
    case 'team.pause':
      return state.pausedAt === null ? null : 'team-already-paused';
    case 'team.resume':
      if (state.pausedAt === null) return 'team-not-paused';
      return state.isBudgetStopped ? 'budget-stop' : null;
  }
}

/** What a card of `kind` binds now: the run on, or when the pause began (d.11). */
export function chatRunBindingOf(kind: ChatRunKind, state: ChatRunState): ChatActionBinding {
  return kind === 'run.start' || kind === 'run.stop' ? { run: state.runId } : { pausedAt: state.pausedAt };
}

/** Whether a stored binding still describes the team: a different run or pause is a stale card. */
export function isChatRunBindingCurrent(
  kind: ChatRunKind,
  binding: ChatActionBinding,
  state: ChatRunState,
): boolean {
  return kind === 'run.start' || kind === 'run.stop'
    ? binding.run === state.runId
    : binding.pausedAt === state.pausedAt;
}

/** 409 `chat-command-refused` with the reason: the card stays as it is, nothing was written. */
/** Whose pause a resume lifts, from `team_state.paused_by`: the system's own causes by name, anyone else's as the owner's. */
export function liftedPauseOf(pausedBy: string | null): ChatLiftedPause {
  if (pausedBy === FAILURE_STREAK_PAUSER) {
    return 'failure-streak';
  }
  return pausedBy !== null && pausedBy.startsWith('system:') ? 'other' : 'owner';
}

export const chatCommandRefused = (c: Context, reason: ChatCommandRefusal): Response =>
  problem(c, {
    type: 'chat-command-refused',
    title: 'Conflict',
    status: 409,
    detail:
      reason === 'start-off'
        ? 'Starting a run from the chat is switched off on this console; nothing was written'
        : 'The team’s state does not allow this now; nothing was written',
    extensions: { reason },
  });

export type ChatRunOutcome =
  | { readonly kind: 'done' }
  /** The shared code refused (a lock, a live orchestrator job, a subscription project on Actions); nothing written. */
  | { readonly kind: 'refused'; readonly reason: ChatCommandRefusal }
  /** The batch wrote nothing: the state moved, or the message was not this request's; the caller re-reads. */
  | { readonly kind: 'not-taken' };

/**
 * Runs `kind` through the buttons' code with `wrapOf(proof)` in its batch, the proof naming this request's own effect.
 * The state is the one the caller judged with `chatRunRefusalOf`.
 */
export async function runChatRunKind(
  c: Context,
  github: ApiGitHub,
  project: ProjectRow,
  kind: ChatRunKind,
  state: ChatRunState,
  now: Date,
  wrapOf: (proof: ChatRunEffectProof, lifted?: ChatResumeLift) => BatchWrap,
): Promise<ChatRunOutcome> {
  const at = now.toISOString();
  try {
    switch (kind) {
      case 'run.start': {
        const { outcome } = await startOrchestrationRun({
          deps: { env: c.env, github, logger: c.get('logger') },
          project: { slug: project.slug, accountId: project.account_id },
          requestedBy: ORCHESTRATION_REQUESTER,
          now,
          auditOf: (when, auditKind, target, details) =>
            jobAuditOf(c, project.account_id, when, auditKind, target, details),
          via: 'owner',
          wrapOf: ({ stepId }) => wrapOf({ kind: 'run-started', stepId }),
        });
        switch (outcome) {
          case 'started':
            return { kind: 'done' };
          case 'orchestration-active':
            return { kind: 'refused', reason: 'run-active' };
          case 'job-exists':
            return { kind: 'refused', reason: 'job-exists' };
          case 'access-source-hosted':
            return { kind: 'refused', reason: 'access-source-hosted' };
          // #1734: runners are connected, but none runs a team's steps: for the owner, none that can start it.
          case 'kind-not-run':
            return { kind: 'refused', reason: 'no-runner' };
          // A pause or a stop that committed after the read: the lock's own terms refused it.
          case 'team-paused':
            return { kind: 'refused', reason: 'team-paused' };
          case 'account-stopped':
            return { kind: 'refused', reason: 'account-stopped' };
        }
        break;
      }
      case 'run.stop': {
        if (state.runId === null) {
          return { kind: 'refused', reason: 'run-idle' };
        }
        const run = { runId: state.runId, steps: state.steps };
        const stopping = await stopRunGracefully(
          c,
          { slug: project.slug, accountId: project.account_id },
          run,
          now,
          wrapOf({ kind: 'run-stopping', runId: run.runId, at }),
        );
        return stopping ? { kind: 'done' } : { kind: 'not-taken' };
      }
      case 'team.pause':
      case 'team.resume': {
        const write = kind === 'team.pause' ? 'pause' : 'resume';
        const proof: ChatRunEffectProof =
          write === 'pause' ? { kind: 'team-paused', at, by: pausedByOf(c) } : { kind: 'team-resumed', at };
        // A resume lifts exactly the pause judged, and the receipt keeps whose it was.
        const lifted: ChatResumeLift | undefined =
          write === 'resume' && state.pausedAt !== null
            ? { pause: liftedPauseOf(state.pausedBy), accountStopped: state.isAccountStopped }
            : undefined;
        const options =
          lifted === undefined || state.pausedAt === null
            ? { now: at, wrap: wrapOf(proof) }
            : {
                now: at,
                wrap: wrapOf(proof, lifted),
                expectPause: { pausedAt: state.pausedAt, pausedBy: state.pausedBy },
              };
        if (!(await writeTeamState(c, project, write, options))) {
          return { kind: 'not-taken' };
        }
        await afterTeamStateWrite(c, project, write);
        return { kind: 'done' };
      }
    }
  } catch (error: unknown) {
    // The receipt's guard refused the batch: the effect did not take, or the message is another request's.
    const refusal = chatActionRefusalOf(error);
    if (
      isChatCommandNotTaken(error) ||
      refusal === 'state' ||
      refusal === 'unauthorised' ||
      refusal === 'replaced'
    ) {
      return { kind: 'not-taken' };
    }
    throw error;
  }
  return { kind: 'not-taken' };
}
