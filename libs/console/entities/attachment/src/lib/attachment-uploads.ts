import { computed, signal } from '@angular/core';
import {
  ATTACHMENT_PART_BYTES,
  attachmentPartCountOf,
  type AttachmentDto,
  type AttachmentPartDto,
} from '@shared/contracts';
import { attachmentFailureOfKind, type AttachmentFailure, type AttachmentResult } from './attachment-failure';
import type { AttachmentLimitsOn } from './attachment-limits.store';
import type { AttachmentsApi } from './attachments.api';
import { JPEG_CLEAN_MAX_BYTES, withoutJpegMetadata } from './jpeg-metadata';

export type UploadState =
  | { readonly kind: 'queued' }
  | { readonly kind: 'uploading'; readonly percent: number }
  | { readonly kind: 'checking' }
  | { readonly kind: 'ready'; readonly attachment: AttachmentDto }
  | {
      readonly kind: 'failed';
      readonly failure: AttachmentFailure;
      /** Whether trying again can help now; a `rate` failure gets it once its wait is over. */
      readonly canRetry: boolean;
    };

/** One file of the unsent message, in the order it was added. */
export interface UploadRow {
  readonly key: string;
  readonly name: string;
  /** What the browser says the file is, for the icon until the server has decided. */
  readonly guessedType: string;
  readonly sizeBytes: number;
  readonly state: UploadState;
}

/** How a wait for the uploads ended: every row is ready, one failed, or the message was dropped meanwhile. */
export type UploadsOutcome = 'ready' | 'failed' | 'dropped';

/** What a row did that a reader who does not see it should hear once. */
export type UploadNews = { readonly kind: 'ready' | 'failed'; readonly row: UploadRow };

/** Files uploading at the same time; the parts of one file always go one after another. */
export const PARALLEL_UPLOADS = 2;
/** The wait after a 429 that named none. */
const DEFAULT_RATE_WAIT_SECONDS = 60;

const CANCELLED: AttachmentResult<never> = { ok: false, failure: attachmentFailureOfKind('cancelled') };

/** What a row's upload has reached, kept across a retry; never shown. */
interface Upload {
  readonly source: File;
  /** The octets that are sent: the file, or a JPEG without its metadata. `null` until prepared. */
  octets: Blob | null;
  clientKey: string;
  id: string | null;
  parts: AttachmentPartDto[];
  abort: AbortController;
  rateTimer: ReturnType<typeof setTimeout> | null;
}

export interface AttachmentUploadsOptions {
  readonly api: AttachmentsApi;
  /** A signal: rows that lost the network count as waiting for as long as it is false. */
  readonly online: () => boolean;
  readonly onNews: (news: UploadNews) => void;
}

/**
 * The files of one unsent message (#1555): create → parts → complete for each, a few files at a time. A dropped
 * connection keeps the row with what it finished, and a retry goes on from the last finished part under the same client
 * key, so the server never holds the file twice. While the browser is offline rows wait, and go on by themselves when it
 * is back; nothing else is ever retried without a press, a 429 or a spent daily allowance least of all.
 */
export class AttachmentUploads {
  private readonly uploads = new Map<string, Upload>();
  private readonly list = signal<readonly UploadRow[]>([]);
  private waiters: ((outcome: UploadsOutcome) => void)[] = [];
  private readonly projectSlug = signal<string | null>(null);
  /**
   * The ids a started send carried: they may be in a message, so nothing here deletes them any more. Per file and kept
   * until the message ends, because one send's refusal says nothing about an earlier one that got no answer.
   */
  private readonly maybeSent = new Set<string>();
  /** Of those, the ones no send before the latest had carried: its refusal frees exactly these. */
  private firstSentNow: readonly string[] = [];

  /** The project the files are uploaded to. */
  readonly project = this.projectSlug.asReadonly();
  readonly rows = this.list.asReadonly();
  readonly ids = computed(() =>
    this.list().flatMap((row) => (row.state.kind === 'ready' ? [row.state.attachment.id] : [])),
  );
  /** A row needs the owner before the message can go. */
  readonly hasFailed = computed(() =>
    this.list().some((row) => row.state.kind === 'failed' && !this.isWaitingForNetwork(row)),
  );
  /** Something is still on its way: Send waits for it. */
  readonly isBusy = computed(() =>
    this.list().some(
      (row) => (row.state.kind !== 'ready' && row.state.kind !== 'failed') || this.isWaitingForNetwork(row),
    ),
  );

  constructor(private readonly options: AttachmentUploadsOptions) {}

  /** Offline and not finished: the row goes on by itself once the network is back (`resume`). */
  isWaitingForNetwork(row: UploadRow): boolean {
    const { state } = row;
    return (
      !this.options.online() &&
      (state.kind === 'queued' || (state.kind === 'failed' && state.failure.kind === 'connection'))
    );
  }

  /** The project the message goes to. Files belong to one project, so a switch uploads them again into the new one. */
  setProject(slug: string): void {
    const before = this.projectSlug();
    this.projectSlug.set(slug);
    if (before === null || before === slug) {
      return;
    }
    for (const row of this.list()) {
      const upload = this.uploads.get(row.key);
      if (upload === undefined) {
        continue;
      }
      this.startAgain(before, upload);
      // A spent allowance, a 429 or a file that does not fit is the account's or the file's, not the project's.
      if (
        row.state.kind !== 'failed' ||
        canRetryNow(row.state.failure) ||
        isProjectRefusal(row.state.failure)
      ) {
        this.set(row.key, { kind: 'queued' });
      }
    }
    this.pump();
  }

  /** Adds files in order; the ones past `limits` in number are left out and counted in the answer. */
  add(files: readonly { readonly file: File; readonly name: string }[], limits: AttachmentLimitsOn): number {
    const room = Math.max(0, limits.filesPerMessageMax - this.list().length);
    const added = files.slice(0, room).map(({ file, name }): UploadRow => {
      const key = crypto.randomUUID();
      this.uploads.set(key, {
        source: file,
        octets: null,
        clientKey: crypto.randomUUID(),
        id: null,
        parts: [],
        abort: new AbortController(),
        rateTimer: null,
      });
      return { key, name, guessedType: file.type, sizeBytes: file.size, state: firstStateOf(file, limits) };
    });
    this.list.update((before) => [...before, ...added]);
    for (const row of added) {
      this.tell(row);
    }
    this.pump();
    return files.length - added.length;
  }

  /** Removes a row, stops its upload and deletes what the server holds of it. */
  remove(key: string): void {
    const upload = this.uploads.get(key);
    if (upload !== undefined) {
      this.drop(upload);
      this.uploads.delete(key);
    }
    this.list.update((before) => before.filter((row) => row.key !== key));
    this.pump();
    this.settle();
  }

  /** The owner's «Повторить». */
  retry(key: string): void {
    const row = this.list().find((entry) => entry.key === key);
    const upload = this.uploads.get(key);
    if (row === undefined || upload === undefined || row.state.kind !== 'failed' || !row.state.canRetry) {
      return;
    }
    const slug = this.projectSlug();
    if (needsFreshUpload(row.state.failure) && slug !== null) {
      this.startAgain(slug, upload);
    }
    this.set(key, { kind: 'queued' });
    this.pump();
  }

  /** The network is back: waiting rows go on, and so do the ones the drop interrupted. */
  resume(): void {
    for (const row of this.list()) {
      if (row.state.kind === 'failed' && row.state.failure.kind === 'connection') {
        this.set(row.key, { kind: 'queued' });
      }
    }
    this.pump();
  }

  /** Resolves once nothing is on its way any more. */
  settled(): Promise<UploadsOutcome> {
    return new Promise((resolve) => {
      this.waiters.push(resolve);
      this.settle();
    });
  }

  /** Call before the message with these files is sent: from here on a file may belong to it, whatever the answer. */
  markSending(): void {
    this.firstSentNow = this.ids().filter((id) => !this.maybeSent.has(id));
    for (const id of this.firstSentNow) {
      this.maybeSent.add(id);
    }
  }

  /**
   * The server refused the message over its files (deleted meanwhile, or never sent for a day): each uploads anew. The
   * refused send wrote nothing, so the files only it carried may be deleted again. With `carried`, an earlier send was
   * refused instead of the latest one: only its files upload anew, and none is freed, since a later send may hold them.
   * Answers whether a file here was refused.
   */
  refuseReady(carried?: readonly string[]): boolean {
    if (carried === undefined) {
      for (const id of this.firstSentNow) {
        this.maybeSent.delete(id);
      }
      this.firstSentNow = [];
    }
    const refused = this.list().filter(
      ({ state }) =>
        state.kind === 'ready' && (carried === undefined || carried.includes(state.attachment.id)),
    );
    for (const row of refused) {
      this.set(row.key, { kind: 'failed', failure: attachmentFailureOfKind('refused'), canRetry: true });
    }
    return refused.length > 0;
  }

  /** An earlier send with `ids` was stored after all: those files are its own now, the rest stay for the next message. */
  releaseSent(ids: readonly string[]): void {
    const sent = this.list().filter(
      ({ state }) => state.kind === 'ready' && ids.includes(state.attachment.id),
    );
    for (const row of sent) {
      this.uploads.delete(row.key);
    }
    this.list.update((before) => before.filter((row) => !sent.includes(row)));
    this.settle();
  }

  /** The message was sent: its files are its own now, the next message starts empty. */
  clear(): void {
    this.forget();
  }

  /** The message will not be sent: its files are deleted on the server, but for those a send may have delivered. */
  discard(): void {
    for (const upload of this.uploads.values()) {
      this.drop(upload);
    }
    this.forget();
  }

  private forget(): void {
    this.uploads.clear();
    this.list.set([]);
    this.maybeSent.clear();
    this.firstSentNow = [];
    this.finish('dropped');
  }

  private drop(upload: Upload): void {
    upload.abort.abort();
    if (upload.rateTimer !== null) {
      clearTimeout(upload.rateTimer);
    }
    const slug = this.projectSlug();
    if (upload.id !== null && slug !== null && !this.maybeSent.has(upload.id)) {
      this.forgetOnServer(slug, upload.id);
    }
  }

  /** Best effort by design: what this does not delete, the server's sweep removes within a day (ADR 0016). */
  private forgetOnServer(slug: string, id: string): void {
    void this.options.api.remove(slug, id);
  }

  /** A new upload of the same file: a new client key, because the old one names the old upload. */
  private startAgain(slug: string, upload: Upload): void {
    upload.abort.abort();
    if (upload.rateTimer !== null) {
      clearTimeout(upload.rateTimer);
      upload.rateTimer = null;
    }
    if (upload.id !== null && !this.maybeSent.has(upload.id)) {
      this.forgetOnServer(slug, upload.id);
    }
    upload.abort = new AbortController();
    upload.clientKey = crypto.randomUUID();
    upload.id = null;
    upload.parts = [];
  }

  private pump(): void {
    const slug = this.projectSlug();
    if (slug === null || !this.options.online()) {
      return;
    }
    let running = this.list().filter(
      ({ state }) => state.kind === 'uploading' || state.kind === 'checking',
    ).length;
    for (const row of this.list()) {
      if (running >= PARALLEL_UPLOADS) {
        return;
      }
      const upload = this.uploads.get(row.key);
      if (row.state.kind === 'queued' && upload !== undefined) {
        running += 1;
        void this.run(slug, row, upload);
      }
    }
  }

  private async run(slug: string, row: UploadRow, upload: Upload): Promise<void> {
    const { abort } = upload;
    this.set(row.key, { kind: 'uploading', percent: percentOf(upload) });
    const result = await this.send(slug, row, upload, abort.signal);
    // Removed, discarded or started again meanwhile: this run has nothing to say any more.
    if (abort.signal.aborted) {
      return;
    }
    this.set(
      row.key,
      result.ok
        ? { kind: 'ready', attachment: result.value }
        : { kind: 'failed', failure: result.failure, canRetry: canRetryNow(result.failure) },
    );
    if (!result.ok && result.failure.kind === 'rate') {
      this.allowRetryLater(row.key, upload, result.failure.retryAfterSeconds ?? DEFAULT_RATE_WAIT_SECONDS);
    }
    const now = this.list().find((entry) => entry.key === row.key);
    // Offline the row waits, which is no news; it goes on by itself.
    if (now !== undefined && (result.ok || this.options.online())) {
      this.tell(now);
    }
    this.pump();
    this.settle();
  }

  private async send(
    slug: string,
    row: UploadRow,
    upload: Upload,
    signal: AbortSignal,
  ): Promise<AttachmentResult<AttachmentDto>> {
    if (upload.octets === null) {
      const cleaned = await withoutJpegMetadata(upload.source);
      if (cleaned.kind === 'unreadable') {
        return { ok: false, failure: attachmentFailureOfKind('metadata') };
      }
      if (cleaned.kind === 'too-large') {
        return {
          ok: false,
          failure: attachmentFailureOfKind('metadata-size', { limitBytes: JPEG_CLEAN_MAX_BYTES }),
        };
      }
      upload.octets = cleaned.kind === 'cleaned' ? cleaned.file : upload.source;
    }
    const octets = upload.octets;
    if (upload.id === null) {
      const { api } = this.options;
      const file = { name: row.name, sizeBytes: octets.size, clientKey: upload.clientKey };
      const created = await api.create(slug, file, signal);
      if (!created.ok) {
        return created;
      }
      // The row may have gone as the answer arrived: what was just reserved goes with it.
      if (signal.aborted) {
        this.forgetOnServer(slug, created.value.attachment.id);
        return CANCELLED;
      }
      upload.id = created.value.attachment.id;
      // A replay of a finished upload whose last answer was lost.
      if (created.value.attachment.state === 'ready') {
        return { ok: true, value: created.value.attachment };
      }
    }
    return this.sendParts(slug, row.key, upload, upload.id, octets, signal);
  }

  private async sendParts(
    slug: string,
    key: string,
    upload: Upload,
    id: string,
    octets: Blob,
    signal: AbortSignal,
  ): Promise<AttachmentResult<AttachmentDto>> {
    const { api } = this.options;
    const partCount = attachmentPartCountOf(octets.size);
    for (let n = upload.parts.length + 1; n <= partCount; n += 1) {
      const part = await api.part(slug, id, n, partOf(octets, n), signal);
      if (!part.ok) {
        return part;
      }
      if (part.value.n !== n) {
        return { ok: false, failure: attachmentFailureOfKind('error') };
      }
      // Started again meanwhile: `upload.parts` is the new upload's now.
      if (signal.aborted) {
        return CANCELLED;
      }
      upload.parts = [...upload.parts, part.value];
      this.set(key, { kind: 'uploading', percent: percentOf(upload) });
    }
    this.set(key, { kind: 'checking' });
    return api.complete(slug, id, upload.parts, signal);
  }

  private allowRetryLater(key: string, upload: Upload, seconds: number): void {
    upload.rateTimer = setTimeout(() => {
      upload.rateTimer = null;
      const row = this.list().find((entry) => entry.key === key);
      if (row?.state.kind === 'failed') {
        this.set(key, { ...row.state, canRetry: true });
      }
    }, seconds * 1000);
  }

  private tell(row: UploadRow): void {
    if (row.state.kind === 'ready' || row.state.kind === 'failed') {
      this.options.onNews({ kind: row.state.kind, row });
    }
  }

  private set(key: string, state: UploadState): void {
    this.list.update((before) => before.map((row) => (row.key === key ? { ...row, state } : row)));
  }

  private settle(): void {
    if (this.waiters.length === 0 || this.isBusy()) {
      return;
    }
    this.finish(this.hasFailed() ? 'failed' : 'ready');
  }

  private finish(outcome: UploadsOutcome): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const resolve of waiters) {
      resolve(outcome);
    }
  }
}

/** The part size comes from the contract, not from the answer: the answer's guard already holds it to the same number. */
function partOf(octets: Blob, n: number): Blob {
  return octets.slice((n - 1) * ATTACHMENT_PART_BYTES, n * ATTACHMENT_PART_BYTES);
}

function percentOf(upload: Upload): number {
  const partCount = upload.octets === null ? 0 : attachmentPartCountOf(upload.octets.size);
  return partCount === 0 ? 0 : Math.round((upload.parts.length / partCount) * 100);
}

/** Refused here without a request: the server would say the same. */
function firstStateOf(file: File, limits: AttachmentLimitsOn): UploadState {
  const refused = (failure: AttachmentFailure): UploadState => ({ kind: 'failed', failure, canRetry: false });
  if (file.size === 0) {
    return refused(attachmentFailureOfKind('empty'));
  }
  return file.size > limits.fileMaxBytes
    ? refused(attachmentFailureOfKind('too-large', { limitBytes: limits.fileMaxBytes }))
    : { kind: 'queued' };
}

/** Failures the same press can get past now. `rate` waits first; the rest need another file, room or day. */
function canRetryNow(failure: AttachmentFailure): boolean {
  return failure.kind === 'connection' || failure.kind === 'error' || needsFreshUpload(failure);
}

/** Files are off in that project, or not the caller's to attach there: another project may take them. */
function isProjectRefusal(failure: AttachmentFailure): boolean {
  return failure.kind === 'off' || failure.kind === 'forbidden';
}

/** The server gave this upload up (or no longer knows it), so only a new one can finish. */
function needsFreshUpload(failure: AttachmentFailure): boolean {
  return failure.kind === 'restart' || failure.kind === 'refused' || failure.kind === 'not-found';
}
