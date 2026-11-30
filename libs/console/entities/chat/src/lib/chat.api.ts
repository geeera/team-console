import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import {
  CHAT_PAGE_DEFAULT,
  isChatPageDto,
  isChatSendDto,
  isChatStatusDto,
  type ChatPageDto,
  type ChatSendDto,
  type ChatStatusDto,
} from '@shared/contracts';
import { firstValueFrom, timeout, type Observable } from 'rxjs';
import { CHAT_CALL_TIMEOUT_MS, chatFailureOf, type ChatResult } from './chat-failure';

/** `/api/v1/projects/:slug/chat`: the slug is the route's, encoded; nothing else reaches the path. */
export function projectChatUrl(slug: string): string {
  return `/api/v1/projects/${encodeURIComponent(slug)}/chat`;
}

export const chatStatusUrl = (slug: string): string => `${projectChatUrl(slug)}/status`;
export const chatWakeUrl = (slug: string): string => `${projectChatUrl(slug)}/wake`;

/** One of the thread's cursors (a message id, exclusive): older than `before`, or the tail after `after`. */
export type ChatCursor = { readonly before: string } | { readonly after: string };

/** An answer whose shape is not the contract's: shown as a failed call, never as a thread. */
export class UnexpectedChatResponse extends Error {
  constructor(url: string) {
    super(`unexpected response shape from ${url}`);
    this.name = 'UnexpectedChatResponse';
  }
}

/**
 * The HTTP surface of the PM chat (#17, ADR 0011) over `routes/chat.ts`: a page of the thread, the PM's turn, a send
 * with its replay key, and the wake for Retry and a stale status. Never throws: every call is a `ChatResult`, and every
 * answer passes its guard in `@shared/contracts` before a screen sees it.
 */
@Injectable({ providedIn: 'root' })
export class ChatApi {
  private readonly http = inject(HttpClient);

  /**
   * Newest first without a cursor or with `before`; oldest first with `after` (the tail). The Worker's own page size
   * (`CHAT_PAGE_DEFAULT`) applies unless `limit` says otherwise, so the first read is a bodiless GET with no query.
   */
  page(slug: string, cursor: ChatCursor | null = null, limit?: number): Promise<ChatResult<ChatPageDto>> {
    let params = new HttpParams();
    if (limit !== undefined && limit !== CHAT_PAGE_DEFAULT) {
      params = params.set('limit', String(limit));
    }
    if (cursor !== null) {
      params = 'before' in cursor ? params.set('before', cursor.before) : params.set('after', cursor.after);
    }
    const url = projectChatUrl(slug);
    return this.call(url, this.http.get<unknown>(url, { params }), isChatPageDto);
  }

  status(slug: string): Promise<ChatResult<ChatStatusDto>> {
    const url = chatStatusUrl(slug);
    return this.call(url, this.http.get<unknown>(url), isChatStatusDto);
  }

  /** The Worker trims and bounds the body; the same `clientKey` with the same text answers the first row (200). */
  send(slug: string, body: string, clientKey: string): Promise<ChatResult<ChatSendDto>> {
    const url = projectChatUrl(slug);
    return this.call(url, this.http.post<unknown>(url, { body, clientKey }), isChatSendDto);
  }

  wake(slug: string): Promise<ChatResult<ChatStatusDto>> {
    const url = chatWakeUrl(slug);
    return this.call(url, this.http.post<unknown>(url, {}), isChatStatusDto);
  }

  private async call<T>(
    url: string,
    request: Observable<unknown>,
    is: (value: unknown) => value is T,
  ): Promise<ChatResult<T>> {
    try {
      const value = await firstValueFrom(request.pipe(timeout(CHAT_CALL_TIMEOUT_MS)));
      if (!is(value)) {
        throw new UnexpectedChatResponse(url);
      }
      return { ok: true, value };
    } catch (error: unknown) {
      return { ok: false, failure: chatFailureOf(error) };
    }
  }
}
