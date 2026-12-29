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
 * Why a call did not succeed. After `no-answer` and `unknown` the Worker may have done it: a write that ends so is looked
 * up with `read` before anyone is told what happened.
 */
export type AccountStopFailure =
  | 'forbidden'
  | 'session-expired'
  /** 409: the work was stopped again since the stop the page shows. */
  | 'superseded'
  /** 409: somebody lifted this stop already. */
  | 'already-resumed'
  /** 409: this console takes no new stop (`ACCOUNT_STOP_OFFERED`). */
  | 'switched-off'
  /** A timeout or a lost connection: the request may still be on its way, so "not done yet" is no "not done". */
  | 'no-answer'
  /** An answer that tells nothing: a 5xx, an unreadable body. */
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
  timeout: 'no-answer',
  unexpected: 'unknown',
  sessionExpired: 'session-expired',
  offline: 'no-answer',
  bySlug: {
    'stop-superseded': 'superseded',
    'already-resumed': 'already-resumed',
    'account-stop-off': 'switched-off',
  },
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
