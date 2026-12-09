import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import {
  isOrchestrationDto,
  isOrchestrationPastRunDto,
  isOrchestrationRunDto,
  isOrchestrationRunHistoryDto,
  type OrchestrationDto,
  type OrchestrationPastRunDto,
  type OrchestrationRunDto,
  type OrchestrationRunHistoryDto,
  type StopMode,
} from '@shared/contracts';
import { firstValueFrom, timeout, type Observable } from 'rxjs';
import {
  ORCHESTRATION_CALL_TIMEOUT_MS,
  orchestrationFailureOf,
  type OrchestrationResult,
} from './orchestration-failure';

/** `/api/v1/projects/:slug/orchestration`: the slug is the route's, encoded; nothing else reaches the path. */
export function orchestrationUrl(slug: string): string {
  return `/api/v1/projects/${encodeURIComponent(slug)}/orchestration`;
}

/** An answer of the wrong shape is never shown: it reads as `error`, like a failed call. */
const MALFORMED = { ok: false, failure: { kind: 'error', slug: null } } as const;

/**
 * The console-driven run of a project (#1042 over the routes of #1039, ADR 0010): where it stands, Start, Stop and
 * Continue (#1035). Each command answers the run as it is after it; Stop sends `{mode: 'graceful'}` for the graceful
 * stop and no members otherwise. Never throws: every call is an `OrchestrationResult`, every answer is checked by
 * its contract guard first.
 */
@Injectable({ providedIn: 'root' })
export class OrchestrationApi {
  private readonly http = inject(HttpClient);

  get(slug: string): Promise<OrchestrationResult<OrchestrationDto>> {
    return this.call(this.http.get<unknown>(orchestrationUrl(slug)), isOrchestrationDto);
  }

  /** #1036: the run view's story — the run, its steps with their children, and how the last run ended. */
  getRun(slug: string): Promise<OrchestrationResult<OrchestrationRunDto>> {
    return this.call(this.http.get<unknown>(`${orchestrationUrl(slug)}/run`), isOrchestrationRunDto);
  }

  /** #1242: the project's latest runs, newest first. */
  getRuns(slug: string): Promise<OrchestrationResult<OrchestrationRunHistoryDto>> {
    return this.call(this.http.get<unknown>(`${orchestrationUrl(slug)}/runs`), isOrchestrationRunHistoryDto);
  }

  /** #1242: one run's story, read-only; 404 `run-not-found` reads as `not-found`. */
  getPastRun(slug: string, runId: string): Promise<OrchestrationResult<OrchestrationPastRunDto>> {
    const url = `${orchestrationUrl(slug)}/runs/${encodeURIComponent(runId)}`;
    return this.call(this.http.get<unknown>(url), isOrchestrationPastRunDto);
  }

  start(slug: string): Promise<OrchestrationResult<OrchestrationDto>> {
    return this.call(this.http.post<unknown>(`${orchestrationUrl(slug)}/start`, {}), isOrchestrationDto);
  }

  /** `now` is the hard cancel; `graceful` lets the running jobs finish and starts nothing new (#1035). */
  stop(slug: string, mode: StopMode = 'now'): Promise<OrchestrationResult<OrchestrationDto>> {
    const body = mode === 'graceful' ? { mode } : {};
    return this.call(this.http.post<unknown>(`${orchestrationUrl(slug)}/stop`, body), isOrchestrationDto);
  }

  /** #1035: the owner's Continue of a run that waits for them; the run as it is after the wake. */
  continue(slug: string): Promise<OrchestrationResult<OrchestrationDto>> {
    return this.call(this.http.post<unknown>(`${orchestrationUrl(slug)}/continue`, {}), isOrchestrationDto);
  }

  private async call<T>(
    request: Observable<unknown>,
    isAnswer: (value: unknown) => value is T,
  ): Promise<OrchestrationResult<T>> {
    try {
      const value = await firstValueFrom(request.pipe(timeout(ORCHESTRATION_CALL_TIMEOUT_MS)));
      return isAnswer(value) ? { ok: true, value } : MALFORMED;
    } catch (error: unknown) {
      return { ok: false, failure: orchestrationFailureOf(error) };
    }
  }
}
