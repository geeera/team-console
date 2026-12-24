import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { httpFailureOf, type HttpFailureTable } from '@console/shared/api';
import { isProjectCostDto, type ProjectCostDto, type ProjectCostQuery } from '@shared/contracts';
import { firstValueFrom, timeout } from 'rxjs';

/** `forbidden`: not the account owner (cost is the owner's, ADR 0013), so the row stays away; `error` anything else. */
export type ProjectCostFailure = 'forbidden' | 'error';

export type ProjectCostResult =
  | { readonly ok: true; readonly value: ProjectCostDto }
  | { readonly ok: false; readonly failure: ProjectCostFailure };

export const PROJECT_COST_CALL_TIMEOUT_MS = 20_000;

export function projectCostUrlOf(slug: string): string {
  return `/api/v1/projects/${encodeURIComponent(slug)}/cost`;
}

const COST_FAILURES: HttpFailureTable<ProjectCostFailure> = {
  timeout: 'error',
  unexpected: 'error',
  sessionExpired: 'error',
  offline: 'error',
  byStatus: { 403: 'forbidden', 404: 'forbidden' },
  otherwise: 'error',
};

function costParamsOf(query: ProjectCostQuery): HttpParams {
  switch (query.kind) {
    case 'item':
      return new HttpParams().set('item', String(query.item));
    case 'sprint':
      return new HttpParams().set('sprint', String(query.sprint));
    case 'run':
      return new HttpParams().set('run', query.run);
  }
}

/** `GET …/cost?item=|sprint=|run=` (#1326 S2, #1562): the sum of a task's, a sprint's or a run's jobs. Never throws. */
@Injectable({ providedIn: 'root' })
export class ProjectCostApi {
  private readonly http = inject(HttpClient);

  async get(slug: string, query: ProjectCostQuery): Promise<ProjectCostResult> {
    const params = costParamsOf(query);
    try {
      const value = await firstValueFrom(
        this.http
          .get<unknown>(projectCostUrlOf(slug), { params })
          .pipe(timeout(PROJECT_COST_CALL_TIMEOUT_MS)),
      );
      return isProjectCostDto(value) ? { ok: true, value } : { ok: false, failure: 'error' };
    } catch (error: unknown) {
      return { ok: false, failure: httpFailureOf(error, COST_FAILURES).kind };
    }
  }
}
