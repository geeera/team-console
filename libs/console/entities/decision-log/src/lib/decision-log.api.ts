import { HttpClient, HttpHeaders, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import {
  isDecisionImportDto,
  isDecisionImportStatusDto,
  isDecisionLogEpicsDto,
  isDecisionLogLinkDto,
  isDecisionLogListDto,
  type DecisionImportDto,
  type DecisionImportStatusDto,
  type DecisionLogEpicsDto,
  type DecisionLogLinkDto,
  type DecisionLogListDto,
} from '@shared/contracts';
import { firstValueFrom } from 'rxjs';

export const DECISIONS_URL = '/api/v1/decisions';

/** `…/projects/:slug/decisions/import` (#1327 S4): one project's import run. */
export function decisionImportUrlOf(slug: string): string {
  return `/api/v1/projects/${encodeURIComponent(slug)}/decisions/import`;
}

/** The answer did not have the shape #1327 promises; nothing of it is used. */
export class UnexpectedDecisionLogResponse extends Error {
  constructor(url: string) {
    super(`unexpected response shape from ${url}`);
    this.name = 'UnexpectedDecisionLogResponse';
  }
}

/**
 * `GET /api/v1/decisions` (#1327). Errors propagate as `HttpErrorResponse` or `UnexpectedDecisionLogResponse`; the
 * store decides what each one means. Every answer is checked by its guard in `@shared/contracts` first.
 */
@Injectable({ providedIn: 'root' })
export class DecisionLogApi {
  private readonly http = inject(HttpClient);

  async list(params: Readonly<Record<string, string>>): Promise<DecisionLogListDto> {
    const body = await firstValueFrom(
      this.http.get<unknown>(DECISIONS_URL, { params: new HttpParams({ fromObject: params }) }),
    );
    if (!isDecisionLogListDto(body)) {
      throw new UnexpectedDecisionLogResponse(DECISIONS_URL);
    }
    return body;
  }

  /** `GET /api/v1/decisions/epics` (#1445): the epic filter's choices by project, over the caller's projects or `project` alone. */
  async epics(project: string | null = null): Promise<DecisionLogEpicsDto> {
    const url = `${DECISIONS_URL}/epics`;
    const params = project === null ? new HttpParams() : new HttpParams().set('project', project);
    const body = await firstValueFrom(this.http.get<unknown>(url, { params }));
    if (!isDecisionLogEpicsDto(body)) {
      throw new UnexpectedDecisionLogResponse(url);
    }
    return body;
  }

  /**
   * `POST /api/v1/decisions/:id/supersede` (#1327 S5): marks entry `id` «Заменено» by the later entry `supersededBy`.
   * The same `idempotencyKey` on a retry replays the first answer, so a mark is never written twice.
   */
  async supersede(id: number, supersededBy: number, idempotencyKey: string): Promise<DecisionLogLinkDto> {
    const url = `${DECISIONS_URL}/${String(id)}/supersede`;
    const body = await firstValueFrom(
      this.http.post<unknown>(
        url,
        { supersededBy },
        { headers: new HttpHeaders({ 'Idempotency-Key': idempotencyKey }) },
      ),
    );
    if (!isDecisionLogLinkDto(body)) {
      throw new UnexpectedDecisionLogResponse(url);
    }
    return body;
  }

  /** The project's latest import run (`null` before the first one) and whose comments it reads. */
  async importStatusOf(slug: string): Promise<DecisionImportStatusDto> {
    const url = decisionImportUrlOf(slug);
    const body = await firstValueFrom(this.http.get<unknown>(url));
    if (!isDecisionImportStatusDto(body)) {
      throw new UnexpectedDecisionLogResponse(url);
    }
    return body;
  }

  /** Queues a run (or resumes a stopped one from its cursor); 409 when one is live already. */
  async startImport(slug: string): Promise<DecisionImportDto> {
    return this.importWrite(decisionImportUrlOf(slug));
  }

  /** Stops the live run after its current page; what was imported stays. */
  async stopImport(slug: string): Promise<DecisionImportDto> {
    return this.importWrite(`${decisionImportUrlOf(slug)}/stop`);
  }

  private async importWrite(url: string): Promise<DecisionImportDto> {
    const body = await firstValueFrom(this.http.post<unknown>(url, {}));
    if (!isDecisionImportDto(body)) {
      throw new UnexpectedDecisionLogResponse(url);
    }
    return body;
  }
}
