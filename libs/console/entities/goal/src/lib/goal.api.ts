import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { httpFailureOf, type HttpFailureTable } from '@console/shared/api';
import {
  isGoalDto,
  PERMISSION_NOT_ACCEPTED_PROBLEM,
  permissionSettingsUrlOf,
  type GoalDto,
} from '@shared/contracts';
import { firstValueFrom, timeout } from 'rxjs';

/**
 * Why a goal read gave no screen: `forbidden` (403, and 404 for a project of another account), `offline` (no answer),
 * `rate-limited` (GitHub asked to wait), the board's setup problems, and `error` for anything else — a timeout, a
 * malformed body or an expired session (the app root takes over then).
 */
export type GoalFailure =
  | 'forbidden'
  | 'offline'
  | 'rate-limited'
  | 'not-installed'
  | 'permission-not-accepted'
  | 'error';

export interface GoalReadFailure {
  readonly failure: GoalFailure;
  /** A 429's `Retry-After`, seconds; `null` when it named none. */
  readonly retryAfterSeconds: number | null;
  /** `permission-not-accepted`: the installation's settings page, when the Worker named one on github.com. */
  readonly settingsUrl: string | null;
}

export type GoalResult =
  | { readonly ok: true; readonly value: GoalDto }
  | ({ readonly ok: false } & GoalReadFailure);

/** A read with no answer in this long is reported as `error`. */
export const GOAL_CALL_TIMEOUT_MS = 20_000;

export function goalUrlOf(slug: string): string {
  return `/api/v1/projects/${encodeURIComponent(slug)}/goal`;
}

const GOAL_FAILURES: HttpFailureTable<GoalFailure> = {
  timeout: 'error',
  unexpected: 'error',
  sessionExpired: 'error',
  offline: 'offline',
  bySlug: {
    'github-rate-limit': 'rate-limited',
    [PERMISSION_NOT_ACCEPTED_PROBLEM]: 'permission-not-accepted',
    'github-app-not-installed': 'not-installed',
  },
  byStatus: { 403: 'forbidden', 404: 'forbidden', 429: 'rate-limited' },
  otherwise: 'error',
};

export function goalFailureOf(error: unknown): GoalReadFailure {
  const { kind, problem } = httpFailureOf(error, GOAL_FAILURES);
  return {
    failure: kind,
    retryAfterSeconds: kind === 'rate-limited' ? (problem?.retryAfterSeconds ?? null) : null,
    settingsUrl:
      kind === 'permission-not-accepted' && problem !== null
        ? permissionSettingsUrlOf(problem.extensions)
        : null,
  };
}

/**
 * `GET …/goal` (#1324): how far the project is from its current goal and what is in the way. Never throws; an answer
 * is shown only after `isGoalDto` accepts it.
 */
@Injectable({ providedIn: 'root' })
export class GoalApi {
  private readonly http = inject(HttpClient);

  async get(slug: string): Promise<GoalResult> {
    try {
      const value = await firstValueFrom(
        this.http.get<unknown>(goalUrlOf(slug)).pipe(timeout(GOAL_CALL_TIMEOUT_MS)),
      );
      return isGoalDto(value)
        ? { ok: true, value }
        : { ok: false, failure: 'error', retryAfterSeconds: null, settingsUrl: null };
    } catch (error: unknown) {
      return { ok: false, ...goalFailureOf(error) };
    }
  }
}
