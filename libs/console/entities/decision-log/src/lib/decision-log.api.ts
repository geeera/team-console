import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { isDecisionLogListDto, type DecisionLogListDto } from '@shared/contracts';
import { firstValueFrom } from 'rxjs';

export const DECISIONS_URL = '/api/v1/decisions';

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
}
