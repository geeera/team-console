import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { httpFailureOf, type HttpFailureTable } from '@console/shared/api';
import { deviceTimezoneOf } from '@console/shared/utils';
import { isTeamGraphDto, type TeamGraphDto } from '@shared/contracts';
import { firstValueFrom, timeout } from 'rxjs';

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

const TEAM_GRAPH_FAILURES: HttpFailureTable<TeamGraphFailure> = {
  timeout: 'timeout',
  unexpected: 'error',
  sessionExpired: 'session-expired',
  offline: 'offline',
  byStatus: { 403: 'forbidden', 404: 'not-found' },
  otherwise: 'error',
};

export function teamGraphFailureOf(error: unknown): TeamGraphFailure {
  return httpFailureOf(error, TEAM_GRAPH_FAILURES).kind;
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
