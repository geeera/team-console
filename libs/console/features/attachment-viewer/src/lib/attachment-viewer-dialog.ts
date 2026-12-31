import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  signal,
  type WritableSignal,
} from '@angular/core';
import {
  attachmentContentUrl,
  AttachmentRemoval,
  AttachmentsApi,
  deletedTextKeyOf,
  isViewable,
  lookOf,
  posterOf,
  type ShownAttachment,
} from '@console/entities/attachment';
import { TranslocoPipe } from '@console/shared/i18n';
import {
  Button,
  DIALOG_DATA,
  DialogRef,
  Icon,
  IconButton,
  SheetFooter,
  StateBlock,
} from '@console/shared/ui';
import type { AttachmentViewerOptions } from './attachment-viewer';

export interface AttachmentViewerData extends AttachmentViewerOptions {
  /** The heading: the shown file's name, kept in step as the viewer turns. */
  readonly title: WritableSignal<string>;
}

/** Why the shown file is not on screen: the day's reads are spent, it is gone, or it just did not load. */
type Trouble = 'budget' | 'gone' | 'failed';

/** A sideways touch at least this long, and clearly more sideways than down, turns the page. */
const SWIPE_MIN_PX = 48;
/** A pointer that moved less than this between down and up is a tap. */
const TAP_MAX_PX = 8;

export function viewerTitleOf({ files, start }: AttachmentViewerOptions): WritableSignal<string> {
  return signal(files.find((file) => file.id === start)?.name ?? '');
}

/**
 * The file viewer's content (#1555): one picture or video at a time, turned by the footer's arrows, ← / → or a swipe; a
 * tap or the zoom button enlarges a picture inside the stage. A video has the browser's own controls, starts only when
 * asked to, and is not fetched before that: every request for a file spends a small daily allowance (F20), and so
 * nothing beside the shown file is loaded ahead either. The file is always read from the console's own api address.
 */
@Component({
  selector: 'tc-attachment-viewer-dialog',
  imports: [Button, Icon, IconButton, SheetFooter, StateBlock, TranslocoPipe],
  templateUrl: './attachment-viewer-dialog.html',
  styleUrl: './attachment-viewer-dialog.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-attachment-viewer' },
})
export class AttachmentViewerDialog {
  protected readonly data = inject<AttachmentViewerData>(DIALOG_DATA);
  private readonly ref = inject<DialogRef<void>>(DialogRef);
  private readonly api = inject(AttachmentsApi);
  private readonly removal = inject(AttachmentRemoval);
  private readonly document = inject(DOCUMENT);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly files = signal(this.data.files.filter(isViewable));
  protected readonly index = signal(
    Math.max(
      0,
      this.files().findIndex((file) => file.id === this.data.start),
    ),
  );
  protected readonly current = computed<ShownAttachment | null>(() => this.files()[this.index()] ?? null);
  protected readonly isFirst = computed(() => this.index() <= 0);
  protected readonly isLast = computed(() => this.index() >= this.files().length - 1);
  protected readonly isImage = computed(() => {
    const file = this.current();
    return file !== null && lookOf(file) === 'image';
  });

  protected readonly zoomed = signal(false);
  protected readonly loaded = signal(false);
  protected readonly trouble = signal<Trouble | null>(null);
  private readonly attempt = signal(0);
  protected readonly src = computed(() => {
    const file = this.current();
    if (file === null) {
      return '';
    }
    const url = attachmentContentUrl(this.data.slug, file.id);
    return this.attempt() === 0 ? url : `${url}&attempt=${String(this.attempt())}`;
  });
  /** The video's first frame, from the address its tile showed it at, so the browser's cache answers. */
  protected readonly posterUrl = computed(() => {
    const file = this.current();
    const poster = file === null ? null : posterOf(file);
    return poster === null ? null : attachmentContentUrl(this.data.slug, poster.id);
  });
  /** One entry, keyed by its address in the template. */
  protected readonly stages = computed(() => [{ src: this.src() }]);
  protected readonly downloadUrl = computed(() => {
    const file = this.current();
    return file === null ? '' : attachmentContentUrl(this.data.slug, file.id);
  });
  protected readonly troubleKey = computed(() => {
    switch (this.trouble()) {
      case 'budget':
        return 'attachments.file.budget';
      case 'gone':
        return deletedTextKeyOf(null);
      default:
        return 'attachments.file.notShown';
    }
  });

  private pressed: { readonly x: number; readonly y: number; readonly isTouch: boolean } | null = null;

  constructor() {
    const onKey = (event: KeyboardEvent): void => this.onKey(event);
    this.document.addEventListener('keydown', onKey);
    inject(DestroyRef).onDestroy(() => this.document.removeEventListener('keydown', onKey));
  }

  protected prev(): void {
    this.goTo(this.index() - 1);
  }

  protected next(): void {
    this.goTo(this.index() + 1);
  }

  protected toggleZoom(): void {
    this.zoomed.update((zoomed) => !zoomed);
  }

  protected retry(): void {
    this.trouble.set(null);
    this.loaded.set(false);
    this.attempt.update((attempt) => attempt + 1);
  }

  /** An element's error says nothing about its reason, so the api is asked, once per failure. */
  protected async onFailed(): Promise<void> {
    const file = this.current();
    if (file === null) {
      return;
    }
    this.trouble.set('failed');
    const why = await this.api.probe(this.data.slug, file.id);
    if (this.current()?.id === file.id && this.trouble() !== null && !why.ok) {
      this.trouble.set(
        why.failure.kind === 'budget' ? 'budget' : why.failure.kind === 'not-found' ? 'gone' : 'failed',
      );
    }
  }

  protected async remove(event: Event): Promise<void> {
    const file = this.current();
    const opener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    if (file === null || !(await this.removal.confirm(this.data.slug, file, opener))) {
      return;
    }
    this.data.onRemoved(file.id);
    this.files.update((files) => files.filter((entry) => entry.id !== file.id));
    if (this.files().length === 0) {
      this.ref.close();
      return;
    }
    this.show(Math.min(this.index(), this.files().length - 1));
  }

  protected onPointerDown(event: PointerEvent): void {
    this.pressed = { x: event.clientX, y: event.clientY, isTouch: event.pointerType === 'touch' };
  }

  protected onPointerUp(event: PointerEvent): void {
    const start = this.pressed;
    this.pressed = null;
    // A video's own controls live under the pointer: dragging its timeline must not turn the page.
    if (start === null || !this.isImage()) {
      return;
    }
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.abs(dx) < TAP_MAX_PX && Math.abs(dy) < TAP_MAX_PX) {
      if (event.target instanceof HTMLImageElement) {
        this.toggleZoom();
      }
      return;
    }
    if (!start.isTouch || this.zoomed() || Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy) * 1.5) {
      return;
    }
    if (dx < 0) {
      this.next();
    } else {
      this.prev();
    }
  }

  private goTo(index: number): void {
    const clamped = Math.max(0, Math.min(index, this.files().length - 1));
    if (clamped !== this.index()) {
      this.show(clamped);
    }
  }

  private show(index: number): void {
    this.index.set(index);
    this.zoomed.set(false);
    this.loaded.set(false);
    this.trouble.set(null);
    this.attempt.set(0);
    this.data.title.set(this.current()?.name ?? '');
  }

  private onKey(event: KeyboardEvent): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    // The delete confirmation on top, or the video's own timeline, owns the arrows then.
    const dialog = target?.closest('[role="dialog"], [role="alertdialog"]') ?? null;
    if ((dialog !== null && !dialog.contains(this.host.nativeElement)) || target?.closest('video') != null) {
      return;
    }
    event.preventDefault();
    if (event.key === 'ArrowLeft') {
      this.prev();
    } else {
      this.next();
    }
  }
}
