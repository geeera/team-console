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

/** `GET …/cost?item=|run=` (#1326 S2): a task's or a run's cost, the sum of its jobs. Never throws. */
@Injectable({ providedIn: 'root' })
export class ProjectCostApi {
  private readonly http = inject(HttpClient);

  async get(slug: string, query: ProjectCostQuery): Promise<ProjectCostResult> {
    const params =
      query.kind === 'item'
        ? new HttpParams().set('item', String(query.item))
        : new HttpParams().set('run', query.run);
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
