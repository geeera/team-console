import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import {
  isGateSourceDto,
  type GateDto,
  type GateSource,
  type GateSourceDto,
  type GateSourceStatusDto,
  type PullRequestDto,
  type VerdictListDto,
} from '@shared/contracts';
import { firstValueFrom, timeout, type Observable } from 'rxjs';
import { GATE_CALL_TIMEOUT_MS, gateFailureOf, type GateResult } from './gate-failure';
import { isGateDto, isGateSourceStatusDto, isPullRequestDto, isVerdictListDto } from './gate.guards';

function projectUrl(slug: string): string {
  return `/api/v1/projects/${encodeURIComponent(slug)}`;
}

function pullRequestUrl(slug: string, number: number): string {
  return `${projectUrl(slug)}/prs/${String(number)}`;
}

/** An answer of the wrong shape is never shown: it reads as `error`, like a failed call. */
const MALFORMED = { ok: false, failure: { kind: 'error', slug: null } } as const;

/**
 * The console's merge gate (#1103) and what the owner's switch needs (#1106). Never throws: every call is a
 * `GateResult`, every answer is checked by its contract guard first.
 */
@Injectable({ providedIn: 'root' })
export class GateApi {
  private readonly http = inject(HttpClient);

  /** The console's mirror of the pull request (#463): its title, head and base. */
  pullRequest(slug: string, number: number): Promise<GateResult<PullRequestDto>> {
    return this.call(this.http.get<unknown>(pullRequestUrl(slug, number)), isPullRequestDto);
  }

  gate(slug: string, number: number): Promise<GateResult<GateDto>> {
    return this.call(this.http.get<unknown>(`${pullRequestUrl(slug, number)}/gate`), isGateDto);
  }

  verdicts(slug: string, number: number): Promise<GateResult<VerdictListDto>> {
    return this.call(this.http.get<unknown>(`${pullRequestUrl(slug, number)}/verdicts`), isVerdictListDto);
  }

  status(slug: string): Promise<GateResult<GateSourceStatusDto>> {
    return this.call(this.http.get<unknown>(`${projectUrl(slug)}/gate-source`), isGateSourceStatusDto);
  }

  setSource(slug: string, gateSource: GateSource): Promise<GateResult<GateSourceDto>> {
    return this.call(
      this.http.put<unknown>(`${projectUrl(slug)}/gate-source`, { gateSource }),
      isGateSourceDto,
    );
  }

  private async call<T>(
    request: Observable<unknown>,
    isAnswer: (value: unknown) => value is T,
  ): Promise<GateResult<T>> {
    try {
      const value = await firstValueFrom(request.pipe(timeout(GATE_CALL_TIMEOUT_MS)));
      return isAnswer(value) ? { ok: true, value } : MALFORMED;
    } catch (error: unknown) {
      return { ok: false, failure: gateFailureOf(error) };
    }
  }
}
