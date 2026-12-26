import { isUlid } from './account';
import type { JobKind } from './job';
import { InputError, checked, record, type InputCheck } from './tracker/inputs';

/**
 * The answer of `POST /api/v1/accounts/:id/stop` (#1559): 201 for a new stop, 200 for the one already open. It is sent
 * only after the stop is written, so any other answer means nothing was stopped.
 */
export interface AccountStopDto {
  readonly id: string;
  readonly stoppedAt: string;
  /** Jobs this request cancelled; a repeat counts only what became live since. */
  readonly cancelledJobs: number;
}

/** The body of `POST /api/v1/accounts/:id/resume`: the stop the owner saw, so a stale page never lifts a newer one. */
export interface AccountResumeInput {
  readonly stopId: string;
}

export function checkAccountResumeInput(body: unknown): InputCheck<AccountResumeInput> {
  return checked(() => {
    const { stopId } = record(body, ['stopId']);
    if (!isUlid(stopId)) {
      throw new InputError('stopId', 'stopId must be the id of the stop to lift');
    }
    return { stopId };
  });
}

/** The answer of `POST /api/v1/accounts/:id/resume` (#1559): the stop it closed. */
export interface AccountResumeDto {
  readonly id: string;
  readonly stoppedAt: string;
  readonly resumedAt: string;
}

/** The most cancelled jobs `GET /api/v1/accounts/:id/stop` lists; `jobCount` keeps the full number. */
export const ACCOUNT_STOP_JOBS_MAX = 200;

/**
 * What the console knows of a job a stop cancelled. `ended` only by its own runner's report, never by time or a
 * heartbeat; `actions` runs in GitHub Actions, outside the console's view, and has not reported either.
 */
export const ACCOUNT_STOP_JOB_STATES = ['waiting', 'actions', 'ended', 'not-started'] as const;
export type AccountStopJobState = (typeof ACCOUNT_STOP_JOB_STATES)[number];

export interface AccountStopJobDto {
  readonly id: string;
  readonly projectSlug: string;
  readonly kind: JobKind;
  readonly role: string;
  readonly items: readonly number[];
  readonly state: AccountStopJobState;
  /** The computer that held it; `null` for a job none had taken. */
  readonly runner: {
    readonly id: string;
    readonly name: string;
    readonly lastSeenAt: string | null;
  } | null;
  /** When the runner ends the job by itself at the latest, even offline; `null` for a job none had taken. */
  readonly deadlineAt: string | null;
  readonly endedAt: string | null;
  /** `null` is unknown, never zero. */
  readonly costUsd: number | null;
  /** The GitHub Actions run of an `actions` job, once known. */
  readonly actionsRunUrl: string | null;
}

/** The person who pressed; `name` is `null` for one without a display name or a sign-in door with no person. */
export interface AccountStopPersonDto {
  readonly you: boolean;
  readonly name: string | null;
}

/** What a resume starts and what it leaves as it is, project slugs in order. */
export interface AccountResumePreviewDto {
  /** Queued jobs of projects that are neither paused nor stopped by their budget. */
  readonly queuedJobs: number;
  /** Projects whose run goes on by itself. */
  readonly runs: readonly string[];
  /** Owner messages the PM answers after the resume: their turn waits in the queue or was cut off by the stop. */
  readonly pmMessages: number;
  readonly pausedProjects: readonly string[];
  readonly budgetStoppedProjects: readonly string[];
  readonly switchedOffSchedules: readonly string[];
}

/** A project whose work runs as claude.ai sessions, which the console starts but cannot stop. */
export interface AccountStopOutsideDto {
  readonly projectSlug: string;
  /** When the console last asked for a session there, also just as the stop landed; whether it started may be unknown. */
  readonly startedAt: string | null;
}

export interface AccountStopDetailsDto {
  readonly id: string;
  readonly stoppedAt: string;
  readonly stoppedBy: AccountStopPersonDto;
  readonly resumedAt: string | null;
  readonly resumedBy: AccountStopPersonDto | null;
  readonly jobCount: number;
  readonly jobs: readonly AccountStopJobDto[];
  readonly outside: readonly AccountStopOutsideDto[];
  /** `null` once the stop is lifted. */
  readonly preview: AccountResumePreviewDto | null;
}

/**
 * The answer of `GET /api/v1/accounts/:id/stop` (#1559). Every person of the account sees whether and since when its
 * work is stopped; `details`, the newest stop whether open or lifted, is for its owners (`null` for a member, or when
 * nothing was ever stopped).
 */
export interface AccountStopStatusDto {
  readonly stoppedAt: string | null;
  readonly details: AccountStopDetailsDto | null;
}
