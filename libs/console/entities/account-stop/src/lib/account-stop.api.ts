import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { httpFailureOf, type HttpFailureTable } from '@console/shared/api';
import {
  isAccountMembershipListDto,
  isAccountResumeDto,
  isAccountStopDto,
  isAccountStopStatusDto,
  type AccountMembershipListDto,
  type AccountResumeDto,
  type AccountResumeInput,
  type AccountStopDto,
  type AccountStopStatusDto,
} from '@shared/contracts';
import { firstValueFrom, map, timeout, type Observable } from 'rxjs';

/**
 * Why a call did not succeed. `unknown` is every case where the Worker may still have done it: no answer, a timeout, a
 * 5xx, an unreadable body; a write that ends so is looked up with `read` before anyone is told what happened.
 */
export type AccountStopFailure =
  | 'forbidden'
  | 'session-expired'
  /** 409: the work was stopped again since the stop the page shows. */
  | 'superseded'
  /** 409: somebody lifted this stop already. */
  | 'already-resumed'
  | 'unknown';

export type AccountStopResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: AccountStopFailure };

/** A stop as the press was answered; `wasOpen` when the work had already been stopped before it. */
export interface PressedStop extends AccountStopDto {
  readonly wasOpen: boolean;
}

export const ACCOUNT_STOP_TIMEOUT_MS = 20_000;

const ACCOUNTS_URL = '/api/v1/accounts';

export function accountStopUrlOf(accountId: string): string {
  return `${ACCOUNTS_URL}/${encodeURIComponent(accountId)}/stop`;
}

export function accountResumeUrlOf(accountId: string): string {
  return `${ACCOUNTS_URL}/${encodeURIComponent(accountId)}/resume`;
}

const FAILURES: HttpFailureTable<AccountStopFailure> = {
  timeout: 'unknown',
  unexpected: 'unknown',
  sessionExpired: 'session-expired',
  offline: 'unknown',
  bySlug: { 'stop-superseded': 'superseded', 'already-resumed': 'already-resumed' },
  byStatus: { 403: 'forbidden', 404: 'forbidden' },
  otherwise: 'unknown',
};

/** `GET /accounts`, `GET|POST /accounts/:id/stop` and `POST …/resume` (#1559). Never throws; every answer is checked. */
@Injectable({ providedIn: 'root' })
export class AccountStopApi {
  private readonly http = inject(HttpClient);

  accounts(): Promise<AccountStopResult<AccountMembershipListDto>> {
    return this.call(this.http.get<unknown>(ACCOUNTS_URL), isAccountMembershipListDto);
  }

  read(accountId: string): Promise<AccountStopResult<AccountStopStatusDto>> {
    return this.call(this.http.get<unknown>(accountStopUrlOf(accountId)), isAccountStopStatusDto);
  }

  /** Safe to repeat: a second press answers the stop that is already open (200 instead of 201). */
  stop(accountId: string): Promise<AccountStopResult<PressedStop>> {
    return this.call(
      this.http
        .post<unknown>(accountStopUrlOf(accountId), {}, { observe: 'response' })
        .pipe(
          map(({ body, status }) => (isAccountStopDto(body) ? { ...body, wasOpen: status !== 201 } : null)),
        ),
      (value): value is PressedStop => value !== null,
    );
  }

  /** Lifts exactly the stop the owner saw. */
  resume(accountId: string, stopId: string): Promise<AccountStopResult<AccountResumeDto>> {
    const input: AccountResumeInput = { stopId };
    return this.call(this.http.post<unknown>(accountResumeUrlOf(accountId), input), isAccountResumeDto);
  }

  private async call<T>(
    request: Observable<unknown>,
    is: (value: unknown) => value is T,
  ): Promise<AccountStopResult<T>> {
    try {
      const value = await firstValueFrom(request.pipe(timeout(ACCOUNT_STOP_TIMEOUT_MS)));
      return is(value) ? { ok: true, value } : { ok: false, failure: 'unknown' };
    } catch (error: unknown) {
      return { ok: false, failure: httpFailureOf(error, FAILURES).kind };
    }
  }
}
