import { LiveAnnouncer } from '@angular/cdk/a11y';
import { DOCUMENT } from '@angular/common';
import {
  afterNextRender,
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  ErrorHandler,
  inject,
  Injector,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { NetworkStatus } from '@console/shared/api';
import { LocalSizePipe, TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { Icon, IconButton, Meter } from '@console/shared/ui';
import { uploadFailureTextOf } from './attachment-copy';
import { guessedLookOf, lookOf, pastedNameOf, uploadNameOf, type AttachmentLook } from './attachment-file';
import { AttachmentLimits } from './attachment-limits.store';
import { AttachmentName } from './attachment-name';
import {
  AttachmentUploads,
  type UploadNews,
  type UploadRow,
  type UploadsOutcome,
} from './attachment-uploads';
import { attachmentContentUrl, AttachmentsApi } from './attachments.api';
import { PoliteQueue } from './polite-queue';
import type { VideoFrame } from './video-frames';

/** A line under the rows about the last thing the owner tried, not about one row. */
type Notice = 'too-many' | 'folder' | 'blocked';

/**
 * The files of an unsent message (#1555): put it inside the message's `<form>`, above the text field, with a
 * `<tc-attach-button>` beside Send. Files come from the button's system dialog, a paste into the form or a drop
 * anywhere over it; uploads start at once and each file is a row with its state and one action.
 *
 * While files are off for the project, are not the caller's to attach (`canAttach`), or their limits could not be read,
 * it renders nothing and listens to nothing: the form is exactly the one without files. Only rows added before the
 * message moved to such a project stay, refused, until the owner removes them: they never go or block Send unseen.
 *
 * The host sends `ids()` with the message: it waits for `settled()`, calls `markSending()` right before the request and
 * `clear()` after a success. Destroyed before a send, it deletes what it uploaded.
 */
@Component({
  selector: 'tc-attach-field',
  imports: [AttachmentName, Icon, IconButton, LocalSizePipe, Meter, TranslocoPipe],
  templateUrl: './attach-field.html',
  styleUrl: './attach-field.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-attach-field', '[class.tc-attach-field--strip]': 'strip()' },
})
export class AttachField {
  private readonly limits = inject(AttachmentLimits);
  private readonly network = inject(NetworkStatus);
  private readonly transloco = inject(TranslocoService);
  private readonly announcements = new PoliteQueue(inject(LiveAnnouncer));
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly errors = inject(ErrorHandler);
  private readonly picker = viewChild<ElementRef<HTMLInputElement>>('picker');

  readonly slug = input.required<string>();
  /** A member reads files and never attaches any. */
  readonly canAttach = input(true);
  /** The message is being sent: its files are fixed until the answer. */
  readonly locked = input(false);
  /** Tiles side by side instead of one row per file, where the form must stay low (the chat's composer). */
  readonly strip = input(false, { transform: booleanAttribute });

  private readonly uploads = new AttachmentUploads({
    api: inject(AttachmentsApi),
    online: () => this.network.online(),
    framesOf: (video, signal) => this.framesOf(video, signal),
    onNews: (news) => this.announceRow(news),
  });

  private readonly on = computed(() => (this.canAttach() ? this.limits.byProject()(this.slug()) : null));
  /** Files can be attached here; the button shows only then. */
  readonly isOn = computed(() => this.on() !== null);
  readonly ids = this.uploads.ids;
  /** The ready files themselves, in the order of `ids()`, for a host that shows the message before it is stored. */
  readonly ready = computed(() =>
    this.uploads.rows().flatMap((row) => (row.state.kind === 'ready' ? [row.state.attachment] : [])),
  );
  readonly isBusy = this.uploads.isBusy;
  readonly hasFailed = this.uploads.hasFailed;
  readonly count = computed(() => this.uploads.rows().length);

  protected readonly rows = this.uploads.rows;
  protected readonly isOver = signal(false);
  private readonly notice = signal<Notice | null>(null);
  protected readonly noticeText = computed(() => {
    const notice = this.notice();
    switch (notice) {
      case 'too-many':
        return this.t('attachments.err.tooMany', { max: this.on()?.filesPerMessageMax ?? '' });
      case 'folder':
        return this.t('attachments.err.folder');
      case 'blocked':
        return this.hasFailed() ? this.problemText() : null;
      case null:
        return null;
    }
  });
  /** What the team gets of a video, for the owner's words to make up for: frames without sound, or nothing. */
  protected readonly videoHintKey = computed(() => {
    const videos = this.rows().filter((row) => row.state.kind !== 'failed' && this.lookOf(row) === 'video');
    if (videos.length === 0) {
      return null;
    }
    const isUnseen = videos.some(
      ({ state }) => state.kind === 'ready' && state.missingFrames?.kind === 'all',
    );
    return isUnseen ? 'attachments.video.unseen' : 'attachments.video.hint';
  });
  /** Thumbnails that did not load: their row keeps the icon. */
  private readonly brokenThumbs = signal<ReadonlySet<string>>(new Set());

  /** The paperclip, for the focus of a removed last row; set by `AttachButton`. */
  private button: (() => HTMLElement | null) | null = null;

  constructor() {
    effect(() => {
      const slug = this.slug();
      const canAttach = this.canAttach();
      const isLocked = this.locked();
      if (slug !== '') {
        untracked(() => {
          if (canAttach) {
            void this.limits.load(slug);
          }
          // A message on its way keeps its files in the project it goes to; a move waits for the answer. Also where files
          // cannot go: rows already there are then refused by the server, each with its reason.
          if (!isLocked) {
            this.uploads.setProject(slug);
          }
        });
      }
    });
    effect(() => {
      if (this.network.online()) {
        untracked(() => this.uploads.resume());
      }
    });
    effect((onCleanup) => {
      const area = this.isOn() ? this.host.nativeElement.closest('form') : null;
      if (area !== null) {
        onCleanup(this.listenOn(area));
      }
    });
    inject(DestroyRef).onDestroy(() => this.discard());
  }

  /** Resolves once no upload is on its way: every file ready, one failed, or the message dropped. */
  settled(): Promise<UploadsOutcome> {
    return this.uploads.settled();
  }

  markSending(): void {
    this.uploads.markSending();
  }

  /**
   * A refused send: `true` when it was refused over files still here, which then ask to be uploaded again. Anything else
   * is the host's own failure to show, a refusal over files that have left the field meanwhile included. `carried` names
   * the files of an earlier send whose repeat was refused.
   */
  tookRefusal(problemSlug: string | null | undefined, carried?: readonly string[]): boolean {
    if (problemSlug !== 'attachment-not-found' && problemSlug !== 'attachment-not-linkable') {
      return false;
    }
    if (!this.uploads.refuseReady(carried)) {
      return false;
    }
    this.showProblem();
    return true;
  }

  /** An earlier send with these files was stored after all: they leave the form, the others stay. */
  releaseSent(ids: readonly string[]): void {
    this.uploads.releaseSent(ids);
  }

  clear(): void {
    this.uploads.clear();
    this.announcements.clear();
    this.notice.set(null);
  }

  /** The message will not be sent as it is (the draft was cleared): its files go too. */
  discard(): void {
    this.uploads.discard();
    this.announcements.clear();
    this.notice.set(null);
  }

  /** Send was pressed over a failed file: say so and put the owner on that row. */
  showProblem(): void {
    this.notice.set('blocked');
    const failed = this.rows().findIndex((row) => row.state.kind === 'failed');
    this.focusRow(failed);
    this.announcements.say(this.problemText());
  }

  private problemText(): string {
    const isRefused = this.rows().some(
      ({ state }) => state.kind === 'failed' && state.failure.kind === 'refused',
    );
    return this.t(isRefused ? 'attachments.refused' : 'attachments.blocked');
  }

  openPicker(): void {
    if (!this.locked()) {
      this.picker()?.nativeElement.click();
    }
  }

  registerButton(button: () => HTMLElement | null): void {
    this.button = button;
  }

  protected onPicked(event: Event): void {
    const field = event.target;
    if (field instanceof HTMLInputElement) {
      this.add(Array.from(field.files ?? []).map((file) => ({ file, name: file.name })));
      // The same file chosen again after a removal must fire `change` again.
      field.value = '';
    }
  }

  protected remove(row: UploadRow): void {
    if (this.locked()) {
      return;
    }
    const index = this.rows().findIndex((entry) => entry.key === row.key);
    this.uploads.remove(row.key);
    this.notice.set(null);
    if (index < this.rows().length) {
      this.focusRow(index);
    } else {
      this.button?.()?.focus();
    }
  }

  protected retry(row: UploadRow): void {
    if (!this.locked()) {
      this.notice.set(null);
      this.uploads.retry(row.key);
      // The pressed button is gone with the failure; Cancel takes its place.
      this.focusRow(this.rows().findIndex((entry) => entry.key === row.key));
    }
  }

  protected isWaitingForNetwork(row: UploadRow): boolean {
    return this.uploads.isWaitingForNetwork(row);
  }

  protected canRetry(row: UploadRow): boolean {
    const { state } = row;
    return state.kind === 'ready'
      ? state.missingFrames?.canRetry === true
      : state.kind === 'failed' && state.canRetry && !this.isWaitingForNetwork(row);
  }

  protected failureText(row: UploadRow): string {
    return row.state.kind === 'failed' ? uploadFailureTextOf(row.state.failure, this.transloco) : '';
  }

  /** `null` where nothing of a video is missing, and for every other file. */
  protected missingFramesKey({ state }: UploadRow): string | null {
    const missing = state.kind === 'ready' ? state.missingFrames : null;
    return missing === null ? null : `attachments.row.${missing.kind === 'all' ? 'noFrames' : 'someFrames'}`;
  }

  protected removeKey(row: UploadRow): string {
    return row.state.kind === 'uploading' ? 'attachments.row.cancelAria' : 'attachments.row.removeAria';
  }

  protected lookOf(row: UploadRow): AttachmentLook {
    const { state } = row;
    return state.kind === 'ready' || state.kind === 'frames'
      ? lookOf(state.attachment)
      : guessedLookOf(row.guessedType);
  }

  /** The thumbnail's address: only for a ready image, and only what the server decided is one. */
  protected thumbOf(row: UploadRow): string | null {
    if (row.state.kind !== 'ready' || this.lookOf(row) !== 'image' || this.brokenThumbs().has(row.key)) {
      return null;
    }
    return attachmentContentUrl(this.uploads.project() ?? this.slug(), row.state.attachment.id);
  }

  protected onThumbFailed(row: UploadRow): void {
    this.brokenThumbs.update((keys) => new Set(keys).add(row.key));
  }

  private add(files: readonly { readonly file: File; readonly name: string }[], hasFolder = false): void {
    const limits = this.on();
    if (limits === null || this.locked()) {
      return;
    }
    const fallback = this.t('attachments.unnamed');
    const known = this.rows().length;
    const left = this.uploads.add(
      files.map(({ file, name }) => ({ file, name: uploadNameOf(name, fallback) })),
      limits,
    );
    const added = this.rows().slice(known);
    this.revealRow(added.find((row) => row.state.kind === 'failed') ?? added.at(-1));
    this.notice.set(left > 0 ? 'too-many' : hasFolder ? 'folder' : null);
    const said = [
      ...(files.length > left ? [this.t('attachments.count', { n: this.count() })] : []),
      ...(added.some((row) => row.state.kind !== 'failed' && this.lookOf(row) === 'video')
        ? [this.t('attachments.video.hint')]
        : []),
      ...(this.noticeText() === null ? [] : [this.noticeText()]),
    ];
    if (said.length > 0) {
      this.announcements.say(said.join('. '));
    }
  }

  private announceRow({ kind, row }: UploadNews): void {
    const missingKey = this.missingFramesKey(row);
    const reason = missingKey === null ? this.failureText(row) : this.t(missingKey);
    const text =
      kind === 'ready' && missingKey === null
        ? this.t('attachments.said.ready', { name: row.name })
        : this.t('attachments.said.failed', { name: row.name, reason });
    this.announcements.say(text);
    if (kind === 'failed') {
      this.revealRow(row);
    }
  }

  /** Loaded with the first video. Without its code the video still goes, and its row says the frames are missing. */
  private async framesOf(video: Blob, signal: AbortSignal): Promise<readonly VideoFrame[]> {
    let maker: typeof import('./video-frames');
    try {
      maker = await import('./video-frames');
    } catch (error: unknown) {
      this.errors.handleError(error);
      return [];
    }
    return maker.videoFramesOf(video, signal);
  }

  private listenOn(area: HTMLElement): () => void {
    const stop = new AbortController();
    const { signal } = stop;
    const isInside = (event: Event): boolean => event.target instanceof Node && area.contains(event.target);

    area.addEventListener('paste', (event) => this.onPaste(event), { signal });
    // On the document: a file dropped beside the form would otherwise replace the page with the file.
    this.document.addEventListener(
      'dragover',
      (event) => {
        if (!carriesFiles(event)) {
          return;
        }
        const isOver = isInside(event);
        // A form in a sheet and one behind it both listen: whichever holds the pointer has the last word.
        if (event.dataTransfer !== null && (isOver || !event.defaultPrevented)) {
          event.dataTransfer.dropEffect = isOver && !this.locked() ? 'copy' : 'none';
        }
        event.preventDefault();
        this.isOver.set(isOver && !this.locked());
      },
      { signal },
    );
    this.document.addEventListener(
      'drop',
      (event) => {
        if (!carriesFiles(event)) {
          return;
        }
        event.preventDefault();
        this.isOver.set(false);
        if (isInside(event) && event.dataTransfer !== null) {
          const { files, hasFolder } = droppedFilesOf(event.dataTransfer);
          this.add(files, hasFolder);
        }
      },
      { signal },
    );
    this.document.addEventListener(
      'dragleave',
      (event) => {
        const view = this.document.defaultView;
        const hasLeftWindow =
          event.clientX <= 0 ||
          event.clientY <= 0 ||
          event.clientX >= (view?.innerWidth ?? 0) ||
          event.clientY >= (view?.innerHeight ?? 0);
        // Between two elements of the page `dragover` follows at once; only leaving the window ends the drag here.
        if (event.relatedTarget === null && hasLeftWindow) {
          this.isOver.set(false);
        }
      },
      { signal },
    );
    return () => {
      stop.abort();
      this.isOver.set(false);
    };
  }

  /** Files are attached; text in the same clipboard pastes into the field as always, so nothing is prevented here. */
  private onPaste(event: ClipboardEvent): void {
    const files = Array.from(event.clipboardData?.files ?? []);
    if (files.length > 0) {
      const label = this.t('attachments.screenshot');
      const now = new Date();
      this.add(files.map((file) => ({ file, name: pastedNameOf(file, label, now) })));
    }
  }

  /** The list scrolls by itself, so a new file or a refusal could stand outside it, unseen. Only the list moves. */
  private revealRow(row: UploadRow | undefined): void {
    if (row === undefined) {
      return;
    }
    afterNextRender(
      () => {
        const index = this.rows().findIndex((entry) => entry.key === row.key);
        const element = this.host.nativeElement.querySelectorAll('.attach__row')[index];
        const list = element?.parentElement;
        if (element === undefined || list === null || list === undefined) {
          return;
        }
        const at = element.getBoundingClientRect();
        const view = list.getBoundingClientRect();
        list.scrollLeft += overflowOf(at.left, at.right, view.left, view.right);
        list.scrollTop += overflowOf(at.top, at.bottom, view.top, view.bottom);
      },
      { injector: this.injector },
    );
  }

  private focusRow(index: number): void {
    if (index < 0) {
      return;
    }
    afterNextRender(
      () => {
        const row = this.host.nativeElement.querySelectorAll('.attach__row')[index];
        row?.querySelector<HTMLElement>('button')?.focus();
      },
      { injector: this.injector },
    );
  }

  private t(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }
}

/** How far to scroll so that `start..end` stands inside `from..to`; its start wins when it is longer than the view. */
function overflowOf(start: number, end: number, from: number, to: number): number {
  return start < from ? start - from : Math.min(Math.max(0, end - to), start - from);
}

function carriesFiles(event: DragEvent): boolean {
  return event.dataTransfer?.types.includes('Files') === true;
}

/** The files of a drop without its folders: a folder has no bytes of its own, and reads as an empty file. */
function droppedFilesOf(transfer: DataTransfer): {
  readonly files: readonly { readonly file: File; readonly name: string }[];
  readonly hasFolder: boolean;
} {
  const items = Array.from(transfer.items).filter((item) => item.kind === 'file');
  const isFolder = (item: DataTransferItem): boolean => item.webkitGetAsEntry()?.isDirectory === true;
  const files = items.flatMap((item) => {
    const file = isFolder(item) ? null : item.getAsFile();
    return file === null ? [] : [{ file, name: file.name }];
  });
  return { files, hasFolder: items.some(isFolder) };
}
