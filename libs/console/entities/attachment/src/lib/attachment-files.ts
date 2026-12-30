import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { LocalSizePipe, TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { Icon, IconButton, Menu } from '@console/shared/ui';
import type { AttachmentDto } from '@shared/contracts';
import { deletedTextKeyOf } from './attachment-copy';
import { isViewable, KIND_LABEL_KEYS, lookOf, posterOf, type ShownAttachment } from './attachment-file';
import { AttachmentName } from './attachment-name';
import { AttachmentRemoval } from './attachment-removal';
import { attachmentContentUrl, AttachmentsApi } from './attachments.api';

/** The grid never takes more than this many rows until it is opened. */
export const GRID_ROWS = 2;

/** A pressed tile: the file to show, and where the focus belongs once the viewer over it is closed. */
export interface AttachmentOpened {
  readonly id: string;
  readonly returnFocus: () => void;
}

/** Without a layout to measure (a test's DOM). */
const DEFAULT_COLUMNS = 4;

/**
 * The files of a sent task or comment (#1555): pictures and videos as a grid of at most two rows with «Ещё N», every
 * other file as a row that downloads, a deleted one as a line that says so. Opening a picture is the host's (`opened`),
 * which owns the viewer; a delete asks first and then reports the file (`removed`).
 *
 * A picture is requested only when its tile comes near the screen, and from the same address the viewer uses, since every
 * read spends a small daily allowance (threat model F20). A video is never requested here: its tile is a play button over
 * its first frame, or a plain one when it has none or the frame did not load.
 */
@Component({
  selector: 'tc-attachment-files',
  imports: [AttachmentName, Icon, IconButton, LocalSizePipe, TranslocoPipe],
  templateUrl: './attachment-files.html',
  styleUrl: './attachment-files.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-attachment-files', '[class.tc-attachment-files--end]': "edge() === 'end'" },
})
export class AttachmentFiles {
  private readonly api = inject(AttachmentsApi);
  private readonly menu = inject(Menu);
  private readonly removal = inject(AttachmentRemoval);
  private readonly transloco = inject(TranslocoService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly slug = input.required<string>();
  readonly files = input.required<readonly ShownAttachment[]>();
  /** The account's owner; a member sees and downloads. */
  readonly canRemove = input(false);
  /** `end`: a short row of pictures keeps to the end edge, as in the owner's own chat message (not `align`: HTML has it). */
  readonly edge = input<'start' | 'end'>('start');
  /** The picture or video to show in the viewer. */
  readonly opened = output<AttachmentOpened>();
  /** The id of a file its owner has just deleted. */
  readonly removed = output<string>();

  protected readonly media = computed(() => this.files().filter(isViewable));
  protected readonly others = computed(() =>
    this.files().filter((file) => file.state === 'ready' && !isViewable(file)),
  );
  protected readonly gone = computed(() => this.files().filter((file) => file.state === 'deleted'));

  private readonly grid = viewChild<ElementRef<HTMLElement>>('grid');
  /**
   * Two until measured: in two or three columns that draws the grid at its final height from the first render, so a
   * chat that has just scrolled to its end stays there.
   */
  private readonly columns = signal(typeof ResizeObserver === 'function' ? 2 : DEFAULT_COLUMNS);
  protected readonly isFull = signal(false);
  protected readonly shown = computed(() => {
    const media = this.media();
    const room = this.columns() * GRID_ROWS;
    // The last place is «Ещё N»'s, so it always stands for at least two files.
    return this.isFull() || media.length <= room ? media : media.slice(0, Math.max(1, room - 1));
  });
  protected readonly restCount = computed(() => this.media().length - this.shown().length);

  protected readonly failed = signal<ReadonlySet<string>>(new Set());
  private readonly attempts = signal<ReadonlyMap<string, number>>(new Map());
  /** The day's reads are spent: said once under the grid, and no tile offers another try. */
  protected readonly isBudgetSpent = signal(false);

  protected readonly lookOf = lookOf;
  protected readonly deletedKeyOf = deletedTextKeyOf;

  constructor() {
    if (typeof ResizeObserver === 'function') {
      const resizes = new ResizeObserver(() => this.measure());
      effect(() => {
        const grid = this.grid()?.nativeElement;
        resizes.disconnect();
        if (grid !== undefined) {
          resizes.observe(grid);
        }
      });
      this.destroyRef.onDestroy(() => resizes.disconnect());
      afterNextRender(() => this.measure());
    }
    effect(() => {
      this.slug();
      untracked(() => {
        this.failed.set(new Set());
        this.attempts.set(new Map());
        this.isBudgetSpent.set(false);
      });
    });
  }

  protected contentUrl(file: AttachmentDto): string {
    return attachmentContentUrl(this.slug(), file.id);
  }

  protected thumbUrl(file: AttachmentDto): string {
    const attempt = this.attempts().get(file.id) ?? 0;
    return attempt === 0 ? this.contentUrl(file) : `${this.contentUrl(file)}&attempt=${String(attempt)}`;
  }

  protected kindKey(file: AttachmentDto): string {
    return KIND_LABEL_KEYS[file.kind ?? 'file'];
  }

  protected posterUrlOf(file: ShownAttachment): string | null {
    const poster = this.failed().has(file.id) ? null : posterOf(file);
    return poster === null ? null : this.contentUrl(poster);
  }

  protected onPosterFailed(file: AttachmentDto): void {
    this.failed.update((ids) => new Set(ids).add(file.id));
  }

  /** A second failure in a row asks why, once: the first may be a dropped request, and asking can cost a read. */
  protected async onThumbFailed(file: AttachmentDto): Promise<void> {
    this.failed.update((ids) => new Set(ids).add(file.id));
    if ((this.attempts().get(file.id) ?? 0) > 0 && !this.isBudgetSpent()) {
      const why = await this.api.probe(this.slug(), file.id);
      if (!why.ok && why.failure.kind === 'budget') {
        this.isBudgetSpent.set(true);
      }
    }
  }

  protected retryThumb(file: AttachmentDto): void {
    if (this.isBudgetSpent()) {
      return;
    }
    this.attempts.update((map) => new Map(map).set(file.id, (map.get(file.id) ?? 0) + 1));
    this.failed.update((ids) => new Set([...ids].filter((id) => id !== file.id)));
  }

  /** «Ещё N» goes away with the press, so the focus moves to the first picture it stood for. */
  protected showAll(): void {
    const first = this.shown().length;
    this.isFull.set(true);
    afterNextRender(
      () => this.grid()?.nativeElement.children[first]?.querySelector<HTMLElement>('button')?.focus(),
      { injector: this.injector },
    );
  }

  protected open(event: Event, file: AttachmentDto): void {
    const tile = event.currentTarget;
    this.opened.emit({
      id: file.id,
      returnFocus: () => this.focusAfterViewer(tile instanceof HTMLElement ? tile : null, file.id),
    });
  }

  /** After a render: a file deleted in the viewer has left its tile by then, and its line takes the focus instead. */
  private focusAfterViewer(tile: HTMLElement | null, id: string): void {
    if (this.destroyRef.destroyed) {
      return;
    }
    afterNextRender(() => (tile?.isConnected === true ? tile : this.goneLineOf(id))?.focus(), {
      injector: this.injector,
    });
  }

  protected async openMenu(event: Event, file: AttachmentDto): Promise<void> {
    const opener = event.currentTarget;
    if (!(opener instanceof HTMLElement)) {
      return;
    }
    const picked = await this.menu.open(
      opener,
      {
        label: this.transloco.translate('attachments.file.menu', { name: file.name }),
        groups: [
          {
            items: [{ id: 'remove', label: this.transloco.translate('attachments.file.delete'), icon: 'x' }],
          },
        ],
      },
      this.destroyRef,
    );
    if (picked === 'remove' && (await this.removal.confirm(this.slug(), file, opener))) {
      this.removed.emit(file.id);
      // The row and its menu are gone: the line that says so takes the focus.
      afterNextRender(() => this.goneLineOf(file.id)?.focus(), { injector: this.injector });
    }
  }

  private goneLineOf(id: string): HTMLElement | null {
    const lines = this.host.nativeElement.querySelectorAll<HTMLElement>('[data-file]');
    return Array.from(lines).find((line) => line.dataset['file'] === id) ?? null;
  }

  private measure(): void {
    const grid = this.grid()?.nativeElement;
    if (grid !== undefined) {
      const tracks = getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length;
      this.columns.set(Math.max(1, tracks));
    }
  }
}
