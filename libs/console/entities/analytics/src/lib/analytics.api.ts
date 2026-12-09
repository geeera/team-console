import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { httpFailureOf, type HttpFailureTable } from '@console/shared/api';
import { deviceTimezoneOf } from '@console/shared/utils';
import {
  isAnalyticsDto,
  isAnalyticsItemsDto,
  type AnalyticsDto,
  type AnalyticsItemsDto,
  type AnalyticsLoadSlotDto,
  type AnalyticsMetric,
  type AnalyticsOutcome,
  type AnalyticsRange,
} from '@shared/contracts';
import { firstValueFrom, timeout } from 'rxjs';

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

export type AnalyticsItemsResult =
  | { readonly ok: true; readonly value: AnalyticsItemsDto }
  | { readonly ok: false; readonly failure: AnalyticsFailure };

/** The rows behind one number: a metric over one bucket of the range (`null`: the whole range), a page at a time. */
export interface AnalyticsItemsRequest extends AnalyticsRequest {
  readonly metric: AnalyticsMetric;
  readonly bucket: number | null;
  /** A sprint column's done items (#1228): a sprint of `project`, never with a bucket. */
  readonly sprint: number | null;
  /** The jobs that ended one way (#1242), with `metric=outcomes`. */
  readonly outcome?: AnalyticsOutcome | null;
  /** One cell of a runner's load strip (#1242), with `metric=load`. */
  readonly slot?: AnalyticsLoadSlotDto | null;
  /** The previous page's `next`; `null` for the first page. */
  readonly after: string | null;
}

/** The Worker computes on read (cached 5 min); a 90-day account view may take a while, but not longer than this. */
export const ANALYTICS_CALL_TIMEOUT_MS = 30_000;

export const ANALYTICS_URL = '/api/v1/analytics';
export const ANALYTICS_ITEMS_URL = '/api/v1/analytics/items';

/** The query of `GET /api/v1/analytics`: no `project` for every project, no `tz` when the device names none. */
export function analyticsParamsOf(request: AnalyticsRequest, timezone: string | null): HttpParams {
  let params = new HttpParams().set('range', request.range);
  if (request.project !== null) {
    params = params.set('project', request.project);
  }
  return timezone === null ? params : params.set('tz', timezone);
}

/** The query of `GET /api/v1/analytics/items`: the page's own query plus the slice and the cursor. */
export function analyticsItemsParamsOf(request: AnalyticsItemsRequest, timezone: string | null): HttpParams {
  let params = analyticsParamsOf(request, timezone).set('metric', request.metric);
  if (request.bucket !== null) {
    params = params.set('bucket', String(request.bucket));
  }
  if (request.sprint !== null) {
    params = params.set('sprint', String(request.sprint));
  }
  if (request.outcome !== undefined && request.outcome !== null) {
    params = params.set('outcome', request.outcome);
  }
  const slot = request.slot ?? null;
  if (slot !== null) {
    params = params.set('runner', slot.runner).set('day', String(slot.day)).set('hour', String(slot.hour));
  }
  return request.after === null ? params : params.set('after', request.after);
}

const ANALYTICS_FAILURES: HttpFailureTable<AnalyticsFailure> = {
  timeout: 'timeout',
  unexpected: 'error',
  sessionExpired: 'session-expired',
  offline: 'offline',
  byStatus: { 403: 'forbidden', 404: 'not-found', 422: 'invalid' },
  otherwise: 'error',
};

export function analyticsFailureOf(error: unknown): AnalyticsFailure {
  return httpFailureOf(error, ANALYTICS_FAILURES).kind;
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

  /**
   * `GET /api/v1/analytics/items` (#783 S4): one page of the rows behind a number. Never throws; rows are shown only
   * after `isAnalyticsItemsDto` accepts them. A member's rows come without money; `cost` is refused to them (403).
   */
  async items(
    request: AnalyticsItemsRequest,
    timezone: string | null = deviceTimezoneOf(),
  ): Promise<AnalyticsItemsResult> {
    try {
      const value = await firstValueFrom(
        this.http
          .get<unknown>(ANALYTICS_ITEMS_URL, { params: analyticsItemsParamsOf(request, timezone) })
          .pipe(timeout(ANALYTICS_CALL_TIMEOUT_MS)),
      );
      return isAnalyticsItemsDto(value) ? { ok: true, value } : { ok: false, failure: 'error' };
    } catch (error: unknown) {
      return { ok: false, failure: analyticsFailureOf(error) };
    }
  }
}
