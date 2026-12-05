import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { isScheduleDto, type ScheduleDto, type ScheduleInput } from '@shared/contracts';
import { firstValueFrom, timeout, type Observable } from 'rxjs';
import { SCHEDULE_CALL_TIMEOUT_MS, scheduleFailureOf, type ScheduleResult } from './schedule-failure';

const scheduleUrl = (slug: string): string => `/api/v1/projects/${encodeURIComponent(slug)}/schedule`;

/** An answer of the wrong shape is never shown: it reads as `error`, like a failed call. */
const MALFORMED = { ok: false, failure: { kind: 'error', field: null } } as const;

/** `GET|PUT …/schedule` (#1037). Never throws: every call is a `ScheduleResult`, every answer checked by its guard. */
@Injectable({ providedIn: 'root' })
export class ScheduleApi {
  private readonly http = inject(HttpClient);

  read(slug: string): Promise<ScheduleResult<ScheduleDto>> {
    return this.call(this.http.get<unknown>(scheduleUrl(slug)));
  }

  save(slug: string, input: ScheduleInput): Promise<ScheduleResult<ScheduleDto>> {
    return this.call(this.http.put<unknown>(scheduleUrl(slug), input));
  }

  private async call(request: Observable<unknown>): Promise<ScheduleResult<ScheduleDto>> {
    try {
      const value = await firstValueFrom(request.pipe(timeout(SCHEDULE_CALL_TIMEOUT_MS)));
      return isScheduleDto(value) ? { ok: true, value } : MALFORMED;
    } catch (error: unknown) {
      return { ok: false, failure: scheduleFailureOf(error) };
    }
  }
}
