import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { httpProblemOf, isAccessSessionExpired } from '@console/shared/api';
import { isTeamGraphDto, isTimezone, type TeamGraphDto } from '@shared/contracts';
import { firstValueFrom, timeout, TimeoutError } from 'rxjs';

/**
 * Why a graph read did not give a graph: `forbidden` (403) and `not-found` (404, the same for another account's
 * slug), `offline` (no answer), `timeout`, `session-expired` (Access wants a new login; the app root takes over) and
 * `error` for anything else, a malformed body included.
 */
export type TeamGraphFailure =
  'forbidden' | 'not-found' | 'offline' | 'timeout' | 'session-expired' | 'error';

export type TeamGraphResult =
  | { readonly ok: true; readonly value: TeamGraphDto }
  | { readonly ok: false; readonly failure: TeamGraphFailure };

/** A read with no answer in this long is reported as `timeout`. */
export const TEAM_GRAPH_CALL_TIMEOUT_MS = 20_000;

export function teamGraphUrlOf(slug: string): string {
  return `/api/v1/projects/${encodeURIComponent(slug)}/team/graph`;
}

/**
 * The device's IANA zone, so «today» starts at the owner's midnight. `null` when the browser names none the Worker
 * would accept: the parameter is then omitted (the Worker counts in UTC), never sent empty, which is a 400.
 */
export function deviceTimezoneOf(intl: Pick<typeof Intl, 'DateTimeFormat'> = Intl): string | null {
  try {
    const zone = intl.DateTimeFormat().resolvedOptions().timeZone;
    return isTimezone(zone) ? zone : null;
  } catch {
    return null;
  }
}

export function teamGraphFailureOf(error: unknown): TeamGraphFailure {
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
    default:
      return 'error';
  }
}

/**
 * `GET …/team/graph` (#781 S1): what every stage of the team is doing now. Never throws; an answer is shown only after
 * `isTeamGraphDto` accepts it.
 */
@Injectable({ providedIn: 'root' })
export class TeamGraphApi {
  private readonly http = inject(HttpClient);

  async get(slug: string, timezone: string | null = deviceTimezoneOf()): Promise<TeamGraphResult> {
    const options = timezone === null ? {} : { params: new HttpParams().set('tz', timezone) };
    try {
      const value = await firstValueFrom(
        this.http.get<unknown>(teamGraphUrlOf(slug), options).pipe(timeout(TEAM_GRAPH_CALL_TIMEOUT_MS)),
      );
      return isTeamGraphDto(value) ? { ok: true, value } : { ok: false, failure: 'error' };
    } catch (error: unknown) {
      return { ok: false, failure: teamGraphFailureOf(error) };
    }
  }
}
