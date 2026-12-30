import { HttpClient, HttpHeaders } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import {
  isAttachmentDto,
  isAttachmentLimitsDto,
  isAttachmentListDto,
  isAttachmentPartDto,
  isAttachmentUploadDto,
  type AttachmentDto,
  type AttachmentLimitsDto,
  type AttachmentListDto,
  type AttachmentPartDto,
  type AttachmentUploadDto,
} from '@shared/contracts';
import { firstValueFrom, fromEvent, map, race, timeout, type Observable } from 'rxjs';
import { AttachmentCallCancelled, attachmentFailureOf, type AttachmentResult } from './attachment-failure';

/** A call that carries no file bytes and gets no answer in this long is a dropped connection. */
export const ATTACHMENT_CALL_TIMEOUT_MS = 20_000;
/** One 5 MiB part: enough for a phone on a slow uplink (about 140 kbit/s). */
export const ATTACHMENT_PART_TIMEOUT_MS = 300_000;
/** Complete assembles the parts in R2 and reads the head of the file. */
export const ATTACHMENT_COMPLETE_TIMEOUT_MS = 60_000;

/** `/api/v1/projects/:slug/attachments`: slug and id are encoded, nothing else reaches the path. */
export function attachmentsUrl(slug: string): string {
  return `/api/v1/projects/${encodeURIComponent(slug)}/attachments`;
}

export function attachmentUrl(slug: string, id: string): string {
  return `${attachmentsUrl(slug)}/${encodeURIComponent(id)}`;
}

/**
 * The one address of a file's bytes, for an `<img>`, a `<video>` and a download alike, so the browser's five-minute
 * cache answers the viewer from the thumbnail's read (each read spends a small daily allowance, threat model F20).
 * `ngsw-bypass` keeps the service worker out of it: a private file is never stored there (F17).
 */
export function attachmentContentUrl(slug: string, id: string): string {
  return `${attachmentUrl(slug, id)}/content?ngsw-bypass=1`;
}

export function itemAttachmentsUrl(slug: string, item: number): string {
  return `/api/v1/projects/${encodeURIComponent(slug)}/items/${String(item)}/attachments`;
}

/** An answer whose shape is not the contract's: a failed call, never a file. */
export class UnexpectedAttachmentResponse extends Error {
  constructor(url: string) {
    super(`unexpected response shape from ${url}`);
    this.name = 'UnexpectedAttachmentResponse';
  }
}

/**
 * The HTTP surface of files (#1555, ADR 0016). Never throws: every call is an `AttachmentResult`, and every answer
 * passes its guard in `@shared/contracts` before a screen sees it. No call is ever repeated here.
 */
@Injectable({ providedIn: 'root' })
export class AttachmentsApi {
  private readonly http = inject(HttpClient);

  limits(slug: string): Promise<AttachmentResult<AttachmentLimitsDto>> {
    const url = `${attachmentsUrl(slug)}/limits`;
    return this.call(url, this.http.get<unknown>(url), isAttachmentLimitsDto);
  }

  /**
   * Reserves the file, or with `frame` a still picture of a ready video. The same `clientKey` with the same name and size
   * answers the first row, so a retry is safe.
   */
  create(
    slug: string,
    file: {
      readonly name: string;
      readonly sizeBytes: number;
      readonly clientKey: string;
      readonly frame?: { readonly videoId: string; readonly ms: number };
    },
    signal?: AbortSignal,
  ): Promise<AttachmentResult<AttachmentUploadDto>> {
    const url = attachmentsUrl(slug);
    const { name, sizeBytes, clientKey, frame } = file;
    const body = {
      name,
      sizeBytes,
      clientKey,
      ...(frame === undefined ? {} : { parentId: frame.videoId, frameMs: frame.ms }),
    };
    return this.call(url, this.http.post<unknown>(url, body), isAttachmentUploadDto, { signal });
  }

  /** Part `n` (1-based). `octets` is a slice of the file, so the browser sends it without holding the whole file. */
  part(
    slug: string,
    id: string,
    n: number,
    octets: Blob,
    signal?: AbortSignal,
  ): Promise<AttachmentResult<AttachmentPartDto>> {
    const url = `${attachmentUrl(slug, id)}/parts/${String(n)}`;
    const headers = new HttpHeaders({ 'Content-Type': 'application/octet-stream' });
    return this.call(url, this.http.put<unknown>(url, octets, { headers }), isAttachmentPartDto, {
      signal,
      timeoutMs: ATTACHMENT_PART_TIMEOUT_MS,
    });
  }

  complete(
    slug: string,
    id: string,
    parts: readonly AttachmentPartDto[],
    signal?: AbortSignal,
  ): Promise<AttachmentResult<AttachmentDto>> {
    const url = `${attachmentUrl(slug, id)}/complete`;
    const body = { parts: parts.map(({ n, etag }) => ({ n, etag })) };
    return this.call(url, this.http.post<unknown>(url, body), isAttachmentDto, {
      signal,
      timeoutMs: ATTACHMENT_COMPLETE_TIMEOUT_MS,
    });
  }

  remove(slug: string, id: string): Promise<AttachmentResult<null>> {
    const url = attachmentUrl(slug, id);
    return this.call(url, this.http.delete<unknown>(url), (value): value is null => value === null);
  }

  /** The files of a task and of its comments; deleted ones stay listed. */
  ofItem(slug: string, item: number): Promise<AttachmentResult<AttachmentListDto>> {
    const url = itemAttachmentsUrl(slug, item);
    return this.call(url, this.http.get<unknown>(url), isAttachmentListDto);
  }

  /**
   * Why a preview did not load: an `<img>` error carries no reason, so one byte is asked for. It is called only after a
   * failure, because an answered one spends a read; `HEAD` would not do, it is not counted and never says `budget`.
   */
  probe(slug: string, id: string): Promise<AttachmentResult<Blob>> {
    const url = attachmentContentUrl(slug, id);
    const headers = new HttpHeaders({ Range: 'bytes=0-0' });
    return this.call(
      url,
      this.http.get(url, { headers, responseType: 'blob' }),
      (value): value is Blob => value instanceof Blob,
    );
  }

  private async call<T>(
    url: string,
    request: Observable<unknown>,
    is: (value: unknown) => value is T,
    options: { readonly signal?: AbortSignal | undefined; readonly timeoutMs?: number } = {},
  ): Promise<AttachmentResult<T>> {
    const { signal, timeoutMs = ATTACHMENT_CALL_TIMEOUT_MS } = options;
    try {
      if (signal?.aborted === true) {
        throw new AttachmentCallCancelled();
      }
      const answer = request.pipe(timeout(timeoutMs));
      const value = await firstValueFrom(
        signal === undefined
          ? answer
          : race(
              fromEvent(signal, 'abort').pipe(
                map((): never => {
                  throw new AttachmentCallCancelled();
                }),
              ),
              answer,
            ),
      );
      if (!is(value)) {
        throw new UnexpectedAttachmentResponse(url);
      }
      return { ok: true, value };
    } catch (error: unknown) {
      return { ok: false, failure: attachmentFailureOf(error) };
    }
  }
}
