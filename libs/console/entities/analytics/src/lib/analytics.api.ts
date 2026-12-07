import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { httpProblemOf, isAccessSessionExpired } from '@console/shared/api';
import { deviceTimezoneOf } from '@console/shared/utils';
import { isAnalyticsDto, type AnalyticsDto, type AnalyticsRange } from '@shared/contracts';
import { firstValueFrom, timeout, TimeoutError } from 'rxjs';

/**
 * Why an analytics read did not give numbers: `forbidden` (403), `not-found` (404: a missing project and another
 * account's alike), `invalid` (422: a query the Worker refused), `offline` (no answer), `timeout`,
 * `session-expired` (Access wants a new login; the app root takes over) and `error` for anything else, a body the
 * contract's guard refuses included.
 */
export type AnalyticsFailure =
  'forbidden' | 'not-found' | 'invalid' | 'offline' | 'timeout' | 'session-expired' | 'error';

export type AnalyticsResult =
  | { readonly ok: true; readonly value: AnalyticsDto }
  | { readonly ok: false; readonly failure: AnalyticsFailure };

/** What the page asks for: one project or every project the caller sees (`null`), over one range. */
export interface AnalyticsRequest {
  readonly project: string | null;
  readonly range: AnalyticsRange;
}

/** The Worker computes on read (cached 5 min); a 90-day account view may take a while, but not longer than this. */
export const ANALYTICS_CALL_TIMEOUT_MS = 30_000;

export const ANALYTICS_URL = '/api/v1/analytics';

/** The query of `GET /api/v1/analytics`: no `project` for every project, no `tz` when the device names none. */
export function analyticsParamsOf(request: AnalyticsRequest, timezone: string | null): HttpParams {
  let params = new HttpParams().set('range', request.range);
  if (request.project !== null) {
    params = params.set('project', request.project);
  }
  return timezone === null ? params : params.set('tz', timezone);
}

export function analyticsFailureOf(error: unknown): AnalyticsFailure {
  if (error instanceof TimeoutError) {
    return 'timeout';
  }
  if (!(error instanceof HttpErrorResponse)) {
    return 'error';
  }
  // Before the status-0 check: Access's redirect arrives as an opaque status 0 while the network works (#367).
  if (isAccessSessionExpired(error, error.error)) {
    return 'session-expired';
  }
  switch (httpProblemOf(error).status) {
    case 0:
      return 'offline';
    case 403:
      return 'forbidden';
    case 404:
      return 'not-found';
    case 422:
      return 'invalid';
    default:
      return 'error';
  }
}

/**
 * `GET /api/v1/analytics` (#783 S2): delivery, quality, money and capacity over one range. Never throws; an answer is
 * shown only after `isAnalyticsDto` accepts it. Money is already left out by the Worker for a member.
 */
@Injectable({ providedIn: 'root' })
export class AnalyticsApi {
  private readonly http = inject(HttpClient);

  async get(
    request: AnalyticsRequest,
    timezone: string | null = deviceTimezoneOf(),
  ): Promise<AnalyticsResult> {
    try {
      const value = await firstValueFrom(
        this.http
          .get<unknown>(ANALYTICS_URL, { params: analyticsParamsOf(request, timezone) })
          .pipe(timeout(ANALYTICS_CALL_TIMEOUT_MS)),
      );
      return isAnalyticsDto(value) ? { ok: true, value } : { ok: false, failure: 'error' };
    } catch (error: unknown) {
      return { ok: false, failure: analyticsFailureOf(error) };
    }
  }
}
