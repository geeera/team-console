import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import {
  isAccountNoticeListDto,
  isAccountNoticesReadAllDto,
  type AccountNoticeListDto,
  type AccountNoticesReadAllDto,
} from '@shared/contracts';
import { firstValueFrom } from 'rxjs';

export const NOTICES_URL = '/api/v1/notices';
export const NOTICES_READ_ALL_URL = `${NOTICES_URL}/read-all`;

/** `POST /api/v1/notices/:id/read`: the id is the Worker's own ULID, encoded all the same; nothing else reaches the path. */
export function noticeReadUrl(id: string): string {
  return `${NOTICES_URL}/${encodeURIComponent(id)}/read`;
}

/** The answer did not have the shape #793 promises; nothing of it is used. */
export class UnexpectedNoticeResponse extends Error {
  constructor(url: string) {
    super(`unexpected response shape from ${url}`);
    this.name = 'UnexpectedNoticeResponse';
  }
}

/**
 * `/api/v1/notices` (#793 slice 4). Errors propagate as `HttpErrorResponse` or `UnexpectedNoticeResponse`; the store
 * decides what each one means for the owner. Every answer is checked by its guard in `@shared/contracts` first.
 */
@Injectable({ providedIn: 'root' })
export class NoticesApi {
  private readonly http = inject(HttpClient);

  async list(): Promise<AccountNoticeListDto> {
    const body = await firstValueFrom(this.http.get<unknown>(NOTICES_URL));
    if (!isAccountNoticeListDto(body)) {
      throw new UnexpectedNoticeResponse(NOTICES_URL);
    }
    return body;
  }

  /** Idempotent on the Worker: a notice already read answers 204 as well. */
  async markRead(id: string): Promise<void> {
    await firstValueFrom(this.http.post(noticeReadUrl(id), {}, { responseType: 'text' }));
  }

  async markAllRead(): Promise<AccountNoticesReadAllDto> {
    const body = await firstValueFrom(this.http.post<unknown>(NOTICES_READ_ALL_URL, {}));
    if (!isAccountNoticesReadAllDto(body)) {
      throw new UnexpectedNoticeResponse(NOTICES_READ_ALL_URL);
    }
    return body;
  }
}
