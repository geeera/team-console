import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { httpFailureOf, type HttpFailureTable } from '@console/shared/api';
import { deviceTimezoneOf } from '@console/shared/utils';
import {
  isAccountLimitPolicyDto,
  isAccountLimitsDto,
  type AccountLimitPolicyDto,
  type AccountLimitsDto,
  type LimitPolicyWriteInput,
} from '@shared/contracts';
import { firstValueFrom, timeout } from 'rxjs';

/**
 * Why «Лимиты» gave no numbers: `forbidden` (403 for a member, 404 for an account the caller is not in), `offline`
 * (no answer), `rate-limited` (429, retried at `Retry-After`), `error` for anything else — a timeout, a malformed body,
 * an expired session (the app root takes over then).
 */
export type LimitsReadFailure = 'forbidden' | 'offline' | 'rate-limited' | 'error';

export type LimitsReadResult =
  | { readonly ok: true; readonly value: AccountLimitsDto }
  | { readonly ok: false; readonly failure: LimitsReadFailure; readonly retryAfterSeconds: number | null };

/** A save's refusals, each with its own words in the confirm sheet (UX §8.3). */
export type LimitPolicySaveFailure = 'stale' | 'forbidden' | 'invalid' | 'offline' | 'error';

export type LimitPolicySaveResult =
  | { readonly ok: true; readonly value: AccountLimitPolicyDto }
  | { readonly ok: false; readonly failure: LimitPolicySaveFailure };

export const LIMITS_CALL_TIMEOUT_MS = 20_000;

export function accountLimitsUrlOf(accountId: string): string {
  return `/api/v1/accounts/${encodeURIComponent(accountId)}/limits`;
}

export function limitPolicyUrlOf(accountId: string): string {
  return `/api/v1/accounts/${encodeURIComponent(accountId)}/limit-policy`;
}

const READ_FAILURES: HttpFailureTable<LimitsReadFailure> = {
  timeout: 'error',
  unexpected: 'error',
  sessionExpired: 'error',
  offline: 'offline',
  byStatus: { 403: 'forbidden', 404: 'forbidden', 429: 'rate-limited' },
  otherwise: 'error',
};

const SAVE_FAILURES: HttpFailureTable<LimitPolicySaveFailure> = {
  timeout: 'error',
  unexpected: 'error',
  sessionExpired: 'error',
  offline: 'offline',
  bySlug: { 'limit-policy-stale': 'stale', 'limit-policy-invalid': 'invalid' },
  byStatus: { 403: 'forbidden', 404: 'forbidden', 409: 'stale', 422: 'invalid' },
  otherwise: 'error',
};

/**
 * `GET /accounts/:id/limits` and `PUT /accounts/:id/limit-policy` (#1326 S2), the account owner's only. Never throws;
 * an answer is used only after its contract guard accepts it.
 */
@Injectable({ providedIn: 'root' })
export class RunnerLimitsApi {
  private readonly http = inject(HttpClient);

  async get(accountId: string, timezone: string | null = deviceTimezoneOf()): Promise<LimitsReadResult> {
    const params = timezone === null ? new HttpParams() : new HttpParams().set('tz', timezone);
    try {
      const value = await firstValueFrom(
        this.http
          .get<unknown>(accountLimitsUrlOf(accountId), { params })
          .pipe(timeout(LIMITS_CALL_TIMEOUT_MS)),
      );
      return isAccountLimitsDto(value)
        ? { ok: true, value }
        : { ok: false, failure: 'error', retryAfterSeconds: null };
    } catch (error: unknown) {
      const { kind, problem } = httpFailureOf(error, READ_FAILURES);
      return {
        ok: false,
        failure: kind,
        retryAfterSeconds: kind === 'rate-limited' ? (problem?.retryAfterSeconds ?? null) : null,
      };
    }
  }

  async savePolicy(accountId: string, input: LimitPolicyWriteInput): Promise<LimitPolicySaveResult> {
    try {
      const value = await firstValueFrom(
        this.http.put<unknown>(limitPolicyUrlOf(accountId), input).pipe(timeout(LIMITS_CALL_TIMEOUT_MS)),
      );
      return isAccountLimitPolicyDto(value) ? { ok: true, value } : { ok: false, failure: 'error' };
    } catch (error: unknown) {
      return { ok: false, failure: httpFailureOf(error, SAVE_FAILURES).kind };
    }
  }
}
