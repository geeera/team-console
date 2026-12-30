import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import {
  CHAT_ACTIONS_PAGE_MAX,
  CHAT_PAGE_DEFAULT,
  isChatActionDto,
  isChatActionListDto,
  isChatPageDto,
  isChatSendDto,
  isChatStatusDto,
  type ChatActionDto,
  type ChatActionListDto,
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
export const chatActionsUrl = (slug: string): string => `${projectChatUrl(slug)}/actions`;
/** A card's tap: the id is the Worker's ULID, encoded all the same so nothing else reaches the path. */
export const chatActionUrl = (slug: string, id: string, verb: 'confirm' | 'dismiss'): string =>
  `${chatActionsUrl(slug)}/${encodeURIComponent(id)}/${verb}`;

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

  /**
   * The Worker trims and bounds the body; the same `clientKey` with the same text answers the first row (200). With
   * `confirms` the send answers that proposal card (ADR 0011 d.9): judged before anything is stored. `attachments` are
   * the ids of uploaded files (#1555), enough without a text; the Worker links them with the message or stores neither.
   */
  send(
    slug: string,
    body: string,
    clientKey: string,
    confirms?: string,
    attachments: readonly string[] = [],
  ): Promise<ChatResult<ChatSendDto>> {
    const url = projectChatUrl(slug);
    const request = {
      body,
      clientKey,
      ...(confirms === undefined ? {} : { confirms }),
      ...(attachments.length === 0 ? {} : { attachments }),
    };
    return this.call(url, this.http.post<unknown>(url, request), isChatSendDto);
  }

  /** The cards whose state changed at or after `changedSince` (the Worker's bound is inclusive), oldest change first. */
  actions(slug: string, changedSince: string | null): Promise<ChatResult<ChatActionListDto>> {
    let params = new HttpParams().set('limit', String(CHAT_ACTIONS_PAGE_MAX));
    if (changedSince !== null) {
      params = params.set('changedSince', changedSince);
    }
    const url = chatActionsUrl(slug);
    return this.call(url, this.http.get<unknown>(url, { params }), isChatActionListDto);
  }

  /**
   * A tap on a proposal card: runs it, or answers why not; a repeated tap answers the first run. `keepalive` lets the
   * call outlive the page, for a held decision that leaves as the console closes.
   */
  confirm(
    slug: string,
    id: string,
    { keepalive = false }: { readonly keepalive?: boolean } = {},
  ): Promise<ChatResult<ChatActionDto>> {
    const url = chatActionUrl(slug, id, 'confirm');
    return this.call(url, this.http.post<unknown>(url, {}, keepalive ? { keepalive } : {}), isChatActionDto);
  }

  dismiss(slug: string, id: string): Promise<ChatResult<ChatActionDto>> {
    const url = chatActionUrl(slug, id, 'dismiss');
    return this.call(url, this.http.post<unknown>(url, {}), isChatActionDto);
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
