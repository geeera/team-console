import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { httpProblemOf } from '@console/shared/api';
import {
  DESIGN_REVISION_STATES,
  designRevisionsUrlOf,
  designRevisionUrlOf,
  isCommitSha,
  type DesignRevisionDto,
  type DesignRevisionInput,
} from '@shared/contracts';
import { firstValueFrom, timeout } from 'rxjs';
import {
  DESIGN_BOARD_CALL_TIMEOUT_MS,
  designBoardFailureOf,
  type DesignBoardFailure,
} from './design-board.api';

/**
 * Why a revision write did not land (#1171), each worded by the editor:
 * - `moved`: the design has a newer head or round than the one edited (addendum §6 L8);
 * - `open`: a revision of the issue already waits for the designer;
 * - `closed`: it was answered or withdrawn meanwhile;
 * - `secret`: a text carries a credential (`field` names it);
 * - `invalid`: a change no longer fits the round (`field` names it);
 * - a read failure otherwise.
 */
export type DesignRevisionFailure =
  | { readonly kind: 'moved' }
  | { readonly kind: 'open' }
  | { readonly kind: 'closed' }
  | { readonly kind: 'secret'; readonly field: string | null }
  | { readonly kind: 'invalid'; readonly field: string | null }
  | { readonly kind: DesignBoardFailure };

export type DesignRevisionResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: DesignRevisionFailure };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const GITHUB_PREFIX = 'https://github.com/';

const isText = (value: unknown): value is string => typeof value === 'string';
const isTextOrNull = (value: unknown): value is string | null => value === null || typeof value === 'string';

/**
 * A revision as the Worker answers it, or `null` for any other shape. The ops and comments are the Worker's own
 * checked input; the editor reads them only through `replayDesignOps`, which refuses what does not fit.
 */
export function designRevisionOf(value: unknown): DesignRevisionDto | null {
  if (!isRecord(value)) return null;
  const { id, issue, round, baseSha, ops, comments, note, words, state, outcomeCommit, outcomeText } = value;
  const { requestUrl, createdAt, closedAt } = value;
  const isValid =
    isText(id) &&
    typeof issue === 'number' &&
    isText(round) &&
    isCommitSha(baseSha) &&
    Array.isArray(ops) &&
    Array.isArray(comments) &&
    isTextOrNull(note) &&
    Array.isArray(words) &&
    words.every(isText) &&
    (DESIGN_REVISION_STATES as readonly unknown[]).includes(state) &&
    (outcomeCommit === null || isCommitSha(outcomeCommit)) &&
    isTextOrNull(outcomeText) &&
    isTextOrNull(requestUrl) &&
    isText(createdAt) &&
    isTextOrNull(closedAt);
  if (!isValid) return null;
  const revision = value as unknown as DesignRevisionDto;
  // The request link becomes an `href`: the client takes only a github.com page, whatever the server sent.
  return requestUrl === null || requestUrl.startsWith(GITHUB_PREFIX)
    ? revision
    : { ...revision, requestUrl: null };
}

function failureOf(error: unknown): DesignRevisionFailure {
  if (error instanceof HttpErrorResponse) {
    const problem = httpProblemOf(error);
    const field = isRecord(error.error) && isText(error.error['field']) ? error.error['field'] : null;
    switch (problem.slug) {
      case 'design-moved':
        return { kind: 'moved' };
      case 'design-revision-open':
        return { kind: 'open' };
      case 'design-revision-closed':
        return { kind: 'closed' };
      case 'body-secret':
        return { kind: 'secret', field };
      case 'design-revision-invalid':
        return { kind: 'invalid', field };
    }
  }
  return { kind: designBoardFailureOf(error) };
}

/** The owner's revision calls (#1171): list, send and withdraw. Never throws; a malformed answer is `unavailable`. */
@Injectable({ providedIn: 'root' })
export class DesignRevisionsApi {
  private readonly http = inject(HttpClient);

  async list(slug: string, issue: number): Promise<DesignRevisionResult<readonly DesignRevisionDto[]>> {
    return this.call(this.http.get<unknown>(designRevisionsUrlOf(slug, issue)), (body) => {
      if (!isRecord(body) || !Array.isArray(body['revisions'])) return null;
      const revisions = body['revisions'].map(designRevisionOf);
      return revisions.every((item) => item !== null) ? (revisions as DesignRevisionDto[]) : null;
    });
  }

  async send(
    slug: string,
    issue: number,
    input: DesignRevisionInput,
  ): Promise<DesignRevisionResult<DesignRevisionDto>> {
    return this.call(this.http.post<unknown>(designRevisionsUrlOf(slug, issue), input), designRevisionOf);
  }

  async withdraw(slug: string, issue: number, id: string): Promise<DesignRevisionResult<DesignRevisionDto>> {
    return this.call(
      this.http.post<unknown>(`${designRevisionUrlOf(slug, issue, id)}/withdraw`, {}),
      designRevisionOf,
    );
  }

  private async call<T>(
    request: ReturnType<HttpClient['get']>,
    parse: (body: unknown) => T | null,
  ): Promise<DesignRevisionResult<T>> {
    try {
      const value = parse(await firstValueFrom(request.pipe(timeout(DESIGN_BOARD_CALL_TIMEOUT_MS))));
      return value === null ? { ok: false, failure: { kind: 'unavailable' } } : { ok: true, value };
    } catch (error: unknown) {
      return { ok: false, failure: failureOf(error) };
    }
  }
}
